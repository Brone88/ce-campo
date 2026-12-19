import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { setDomainConfig } from "../../src/domain/config";
import { cancelPendingDeletion, sweepDueAccountDeletions } from "../../src/domain/account";
import { sent } from "../fakes/providers";
import { search } from "../domain/helpers";
import { app, as, closeDb, db, lastPhoneCode, plus, slot, World } from "./helpers";

afterAll(closeDb);

const { searchOptions, availabilityChecks, users, sessions, bookings, searches, conversations, chatMessages, channelLinks, verifications, structures, eventsAudit } = schema;

const uniq = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const body = (email: string) => ({ firstName: "Mario", lastName: "Prova", email, password: "password-di-prova", terms: true });
const setGrace = (days: number) => setDomainConfig({ accountDeletionGraceDays: days });
beforeEach(() => setGrace(0));
afterEach(() => setGrace(30));

const SUBJECT = "Account eliminato";
const TEXT = "Il tuo account CeCampo è stato eliminato. Le prenotazioni già confermate restano valide.";

describe("DELETE /api/me: grazia 0 (cancellazione immediata)", () => {
  it("cancella l'utente, invalida la sessione e libera email, telefono e identita'", async () => {
    const email = `${uniq()}@test.local`;
    const phone = `+39320${Math.floor(1000000 + Math.random() * 8999999)}`;
    const identityHash = `hash-${uniq()}`;
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send(body(email));
    expect(reg.status).toBe(201);
    const userId: string = reg.body.user.id;

    // telefono verificato con l'OTP vero, email verificata e identita' impostata
    expect((await agent.post("/api/auth/phone/otp/request").send({ phone })).status).toBe(200);
    expect((await agent.post("/api/auth/phone/otp/verify").send({ phone, code: lastPhoneCode(phone)! })).status).toBe(200);
    await db.update(users).set({ emailVerifiedAt: new Date(), identityHash, identityVerifiedAt: new Date(), identityMethod: "SPID" }).where(eq(users.id, userId));
    await db.insert(channelLinks).values({ userId, provider: "email", externalUserId: `e-${randomUUID()}` });
    expect((await db.select().from(verifications).where(eq(verifications.userId, userId))).length).toBeGreaterThan(0);

    const del = await agent.delete("/api/me");
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    expect(del.headers["set-cookie"]?.[0]).toMatch(/cc_session=;/);

    expect(await db.select().from(users).where(eq(users.id, userId))).toHaveLength(0);
    expect(await db.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(0);
    expect(await db.select().from(channelLinks).where(eq(channelLinks.userId, userId))).toHaveLength(0);
    expect(await db.select().from(verifications).where(eq(verifications.userId, userId))).toHaveLength(0);
    expect((await agent.get("/api/me")).status).toBe(401);

    // audit: nessuna FK, la riga resta
    const audit = await db.select().from(eventsAudit).where(eq(eventsAudit.entityId, userId));
    expect(audit.map((a) => a.type)).toContain("account.deleted");

    // email di conferma (l'indirizzo era verificato)
    const mail = sent.emails.filter((m) => m.to === email);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).toBe(SUBJECT);
    expect(mail[0]!.html).toContain(TEXT);

    // stessa email, stesso telefono e stessa identita' si possono riusare
    const again = request.agent(app);
    expect((await again.post("/api/auth/register").send(body(email))).status).toBe(201);
    expect((await again.post("/api/auth/phone/otp/request").send({ phone })).status).toBe(200);
    expect((await again.post("/api/auth/phone/otp/verify").send({ phone, code: lastPhoneCode(phone)! })).status).toBe(200);
    const newId: string = (await again.get("/api/me")).body.user.id;
    expect(newId).not.toBe(userId);
    await db.update(users).set({ identityHash, identityVerifiedAt: new Date(), identityMethod: "SPID" }).where(eq(users.id, newId));
    expect((await db.select().from(users).where(eq(users.identityHash, identityHash)))[0]!.id).toBe(newId);
  });

  it("senza email verificata non parte nessuna email", async () => {
    const email = `${uniq()}@test.local`;
    const agent = request.agent(app);
    await agent.post("/api/auth/register").send(body(email));
    expect((await agent.delete("/api/me")).status).toBe(200);
    expect(sent.emails.filter((m) => m.to === email)).toHaveLength(0);
  });

  it("richiede la sessione", async () => {
    expect((await request(app).delete("/api/me")).status).toBe(401);
  });

  it("giocatore: la prenotazione confermata resta senza utente; ricerche e chat spariscono", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const startAt = new Date(Date.now() + 5 * 86400_000);
    const [search] = await db.insert(searches).values({ userId: p.id, snapshot: {}, effectiveFirstChoiceStructureId: f.structureId, mode: "manual", startAt, endAt: plus(startAt, 90) }).returning();
    const [b] = await db
      .insert(bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6)}`, searchId: search!.id, userId: p.id, structureId: s.id, fieldId: f.id, startAt, endAt: plus(startAt, 90), status: "BOOKED", priceCents: 8000 })
      .returning();
    const openaiId = `conv_${randomUUID()}`;
    // la memoria unica (D76) e una vecchia conversazione per chat, ancora da cancellare
    const legacyId = `conv_${randomUUID()}`;
    await db.insert(schema.agentMemories).values({ userId: p.id, role: "player", openaiConversationId: openaiId });
    const [conv] = await db.insert(conversations).values({ channel: "pwa", externalKey: `k-${randomUUID()}`, userId: p.id, legacyOpenaiConversationId: legacyId }).returning();
    await db.insert(chatMessages).values({ conversationId: conv!.id, role: "user", text: "ciao" });

    expect((await as(p.id).delete("/api/me")).status).toBe(200);

    expect(await db.select().from(users).where(eq(users.id, p.id))).toHaveLength(0);
    const [kept] = await db.select().from(bookings).where(eq(bookings.id, b!.id));
    expect(kept).toMatchObject({ status: "BOOKED", userId: null, searchId: null });
    expect(await db.select().from(searches).where(eq(searches.id, search!.id))).toHaveLength(0);
    expect(await db.select().from(conversations).where(eq(conversations.id, conv!.id))).toHaveLength(0);
    expect(await db.select().from(chatMessages).where(eq(chatMessages.conversationId, conv!.id))).toHaveLength(0);
    expect(sent.deletedConversations).toContain(openaiId);
    expect(sent.deletedConversations).toContain(legacyId);
    expect(await db.select().from(schema.agentMemories).where(eq(schema.agentMemories.userId, p.id))).toHaveLength(0);
    expect(sent.emails.filter((m) => m.to === p.email).map((m) => m.subject)).toEqual([SUBJECT]);
    await w.cleanup();
  });

  it("ricerca aperta con opzioni e controlli: viene interrotta e l'utente cancellato senza errori", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const sr = await search(p.id, slot(3));
    expect(sr.status).toBe("SEARCHING");
    expect((await db.select().from(searchOptions).where(eq(searchOptions.searchId, sr.id))).length).toBeGreaterThan(0);

    expect((await as(p.id).delete("/api/me")).status).toBe(200);

    expect(await db.select().from(users).where(eq(users.id, p.id))).toHaveLength(0);
    expect(await db.select().from(searches).where(eq(searches.id, sr.id))).toHaveLength(0);
    expect(await db.select().from(searchOptions).where(eq(searchOptions.searchId, sr.id))).toHaveLength(0);
    // il controllo rimasto orfano e' stato annullato dall'Interrompi
    const checks = await db.select().from(availabilityChecks).where(eq(availabilityChecks.structureId, f.structureId));
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every((c) => c.status === "CANCELLED")).toBe(true);
    await w.cleanup();
  });

  it("gestore unico: la struttura passa a suspended, senza gestore; le prenotazioni restano", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const startAt = new Date(Date.now() + 5 * 86400_000);
    const [b] = await db
      .insert(bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6)}`, userId: p.id, structureId: s.id, fieldId: f.id, startAt, endAt: plus(startAt, 90), status: "BOOKED", priceCents: 8000 })
      .returning();

    expect((await as(s.gestoreId).delete("/api/me")).status).toBe(200);

    expect(await db.select().from(users).where(eq(users.id, s.gestoreId))).toHaveLength(0);
    const [st] = await db.select().from(structures).where(eq(structures.id, s.id));
    expect(st).toMatchObject({ status: "suspended", managerUserId: null });
    const [kept] = await db.select().from(bookings).where(eq(bookings.id, b!.id));
    expect(kept).toMatchObject({ status: "BOOKED", userId: p.id });
    await w.cleanup();
  });

  it("gestore con un altro owner: la struttura non viene sospesa", async () => {
    const w = new World();
    const s = await w.structure();
    const other = await w.player();
    await db.insert(schema.structureMembers).values({ structureId: s.id, userId: other.id, role: "owner" });

    expect((await as(s.gestoreId).delete("/api/me")).status).toBe(200);

    const [st] = await db.select().from(structures).where(eq(structures.id, s.id));
    expect(st!.status).toBe("active");
    await w.cleanup();
  });
});

describe("DELETE /api/me: grazia > 0 (richiesta)", () => {
  beforeEach(() => setGrace(30));

  it("fissa deletion_due_at, chiude le sessioni; il login annulla la richiesta", async () => {
    const email = `${uniq()}@test.local`;
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send(body(email));
    const userId: string = reg.body.user.id;
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userId));

    const before = Date.now();
    expect((await agent.delete("/api/me")).status).toBe(200);
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    expect(u!.deletionDueAt!.getTime()).toBeGreaterThan(before + 29 * 86400_000);
    expect(u!.deletionDueAt!.getTime()).toBeLessThan(before + 31 * 86400_000);
    expect(await db.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(0);
    expect((await agent.get("/api/me")).status).toBe(401);
    expect(sent.emails.filter((m) => m.to === email)).toHaveLength(0); // l'email parte a cancellazione avvenuta

    const login = await request(app).post("/api/auth/login").send({ email, password: "password-di-prova" });
    expect(login.status).toBe(200);
    expect(login.body.deletionCancelled).toBe(true);
    expect((await db.select().from(users).where(eq(users.id, userId)))[0]!.deletionDueAt).toBeNull();

    const second = await request(app).post("/api/auth/login").send({ email, password: "password-di-prova" });
    expect(second.status).toBe(200);
    expect(second.body).not.toHaveProperty("deletionCancelled");
  });

  it("ricerca aperta: all'invio della richiesta viene interrotta", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const sr = await search(p.id, slot(4));

    expect((await as(p.id).delete("/api/me")).status).toBe(200);

    const [row] = await db.select().from(searches).where(eq(searches.id, sr.id));
    expect(row!.status).toBe("CANCELLED");
    const opts = await db.select().from(searchOptions).where(eq(searchOptions.searchId, sr.id));
    expect(opts.every((o) => o.state === "unavailable")).toBe(true);
    const checks = await db.select().from(availabilityChecks).where(eq(availabilityChecks.structureId, f.structureId));
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every((c) => c.status === "CANCELLED")).toBe(true);
    expect((await db.select().from(users).where(eq(users.id, p.id)))[0]!.deletionDueAt).not.toBeNull();
    await w.cleanup();
  });

  it("cancelPendingDeletion dice se c'era una richiesta", async () => {
    const w = new World();
    const p = await w.player();
    expect(await cancelPendingDeletion(p.id)).toBe(false);
    await db.update(users).set({ deletionDueAt: new Date(Date.now() + 86400_000) }).where(eq(users.id, p.id));
    expect(await cancelPendingDeletion(p.id)).toBe(true);
    expect(await cancelPendingDeletion(p.id)).toBe(false);
  });

  it("lo sweep cancella solo le richieste scadute", async () => {
    const w = new World();
    const due = await w.player();
    const notYet = await w.player();
    const none = await w.player();
    await db.update(users).set({ deletionDueAt: new Date(Date.now() - 60_000) }).where(eq(users.id, due.id));
    await db.update(users).set({ deletionDueAt: new Date(Date.now() + 86400_000) }).where(eq(users.id, notYet.id));

    expect(await sweepDueAccountDeletions()).toBeGreaterThanOrEqual(1);

    expect(await db.select().from(users).where(eq(users.id, due.id))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, notYet.id))).toHaveLength(1);
    expect(await db.select().from(users).where(eq(users.id, none.id))).toHaveLength(1);
    const mail = sent.emails.filter((m) => m.to === due.email);
    expect(mail.map((m) => m.subject)).toEqual([SUBJECT]);
  });
});
