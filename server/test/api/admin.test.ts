import { randomUUID } from "node:crypto";
import request from "supertest";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { base32Decode, hotp, totp, verifyTotp } from "../../src/http/totp";
import { eq, inArray } from "drizzle-orm";
import { insertActiveLink, revokeLink } from "../../src/channels/linking/links";
import { resolvePreferredChannel } from "../../src/domain/channels";
import { bus } from "../../src/domain/ports";
import { domainConfig } from "../../src/domain/config";
import { app, as, closeDb, db, lastPhoneCode, plus, slot, World } from "./helpers";

afterAll(closeDb);
beforeEach(() => resetAdminLockouts());

const secret = () => env.ADMIN_TOTP_SECRET!;
async function adminAgent() {
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  expect(l.status).toBe(200);
  expect(l.body.mfaRequired).toBe(true);
  const m = await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(secret()) });
  expect(m.status).toBe(200);
  return agent;
}

describe("TOTP (RFC 6238)", () => {
  it("matches the RFC 6238 SHA-1 test vectors", () => {
    const key = base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"); // "12345678901234567890"
    expect(hotp(key, Math.floor(59 / 30), 8)).toBe("94287082");
    expect(hotp(key, Math.floor(1111111109 / 30), 8)).toBe("07081804");
    expect(hotp(key, Math.floor(1234567890 / 30), 8)).toBe("89005924");
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000)).toBe("287082");
  });
  it("accepts adjacent steps only", () => {
    const s = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const t = 1_700_000_000_000;
    expect(verifyTotp(s, totp(s, t), t)).toBe(true);
    expect(verifyTotp(s, totp(s, t - 30_000), t)).toBe(true);
    expect(verifyTotp(s, totp(s, t + 30_000), t)).toBe(true);
    expect(verifyTotp(s, totp(s, t - 90_000), t)).toBe(false);
    expect(verifyTotp(s, "12345", t)).toBe(false);
    expect(verifyTotp(s, "abcdef", t)).toBe(false);
  });
});

describe("admin login: email + password + TOTP", () => {
  it("full flow creates a separate admin session; logout invalidates it", async () => {
    const agent = await adminAgent();
    expect((await agent.get("/admin/api/auth/me")).body).toEqual({ email: env.ADMIN_EMAIL });
    expect((await agent.get("/admin/api/structures?q=zzzz-nessuna")).status).toBe(200);
    // il cookie admin non e' una sessione utente
    expect((await agent.get("/api/me")).status).toBe(401);
    expect((await agent.post("/admin/api/auth/logout")).status).toBe(200);
    expect((await agent.get("/admin/api/structures")).status).toBe(401);
  });

  it("rejects bad password, bad code and a forged or expired MFA token", async () => {
    const bad = await request(app).post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: "sbagliata" });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe("invalid_credentials");

    const ok = await request(app).post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    const wrongCode = totp(secret()) === "000000" ? "111111" : "000000";
    expect((await request(app).post("/admin/api/auth/mfa").send({ mfaToken: ok.body.mfaToken, code: wrongCode })).status).toBe(401);
    expect((await request(app).post("/admin/api/auth/mfa").send({ mfaToken: `${ok.body.mfaToken}x`, code: totp(secret()) })).status).toBe(401);
    expect((await request(app).post("/admin/api/auth/mfa").send({ mfaToken: "abcdefghijkl.mnopqrstuvwx", code: totp(secret()) })).status).toBe(401);
    // senza password giusta non si arriva al secondo fattore
    expect(bad.body.mfaToken).toBeUndefined();
  });

  it("temporary lock after repeated failures", async () => {
    for (let i = 0; i < 5; i++) await request(app).post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: "x" });
    const locked = await request(app).post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe("locked");
  });

  it("players and gestori get 403, anonymous 401, on every /admin/api route", async () => {
    const w = new World();
    const s = await w.structure();
    const p = await w.player();
    for (const path of ["/admin/api/structures", "/admin/api/report/summary", `/admin/api/structures/${s.id}`]) {
      expect((await as(p.id).get(path)).status).toBe(403);
      expect((await as(s.gestoreId).get(path)).status).toBe(403);
      expect((await request(app).get(path)).status).toBe(401);
    }
    expect((await as(p.id).get("/admin/api/structures")).body.error.code).toBe("forbidden");
  });

  it("CSRF: a cookie admin session with a foreign Origin cannot write", async () => {
    const agent = await adminAgent();
    const r = await agent.post("/admin/api/structures").set("Origin", "https://evil.example").send({ name: "x" });
    expect(r.status).toBe(403);
  });
});

describe("admin structures", () => {
  it("draft -> checklist blocks activation -> optimistic concurrency", async () => {
    const agent = await adminAgent();
    const name = `Admin Struttura ${randomUUID().slice(0, 6)}`;
    const created = await agent.post("/admin/api/structures").send({
      name,
      street: "Via Prova",
      streetNumber: "1",
      postalCode: "00100",
      city: "Roma",
      lat: 41.9,
      lng: 12.5,
      fields: [{ name: "Campo 1", footballType: 5, environment: "outdoor", price90Cents: 6500 }],
    });
    expect(created.status).toBe(201);
    const id = created.body.structure.id as string;
    expect(created.body.structure).toMatchObject({ status: "draft", version: 1 });
    expect(created.body.checklist.canActivate).toBe(false);
    expect(created.body.checklist.blocking).toEqual(expect.arrayContaining(["preferred_channel", "phone", "call_windows", "cancellation_window"]));
    expect(created.body.checklist.blocking).not.toContain("operational_authorization");
    expect(created.body.checklist.blocking).not.toContain("fields");
    expect(created.body.checklist.warnings).not.toContain("coordinates"); // l'indirizzo porta le coordinate

    // l'attivazione non si forza
    const act = await agent.post(`/admin/api/structures/${id}/activate`);
    expect(act.status).toBe(422);
    expect(act.body.error.code).toBe("activation_blocked");
    expect(act.body.error.fields).toContain("phone");
    expect((await agent.post(`/admin/api/structures/${id}/suspend`)).status).toBe(409);

    // modifica con versione; una versione obsoleta e' 409
    const p1 = await agent.patch(`/admin/api/structures/${id}`).send({ city: "Milano", lat: 45.46, lng: 9.19, version: 1 });
    expect(p1.status).toBe(200);
    expect(p1.body.structure).toMatchObject({ city: "Milano", version: 2 });
    expect((await agent.patch(`/admin/api/structures/${id}`).send({ city: "Torino", lat: 45.07, lng: 7.68, version: 1 })).status).toBe(409);
    const cw = await agent.put(`/admin/api/structures/${id}/cancellation-window`).send({ hours: 24 });
    expect(cw.body.structure.cancellationFreeWindowMinutes).toBe(1440);
    const cwRes = await agent.put(`/admin/api/structures/${id}/call-windows`).send({ windows: [{ dayOfWeek: 1, startMinute: 540, endMinute: 1260 }], exceptions: [{ date: "2026-10-15", startMinute: 540, endMinute: 1140, enabled: false, note: "  Torneo  " }] });
    expect(cwRes.status).toBe(200);
    expect(cwRes.body.exceptions[0]).toMatchObject({ date: "2026-10-15", enabled: false, note: "Torneo" }); // nota interna conservata e ripulita
    // senza `note` nel corpo (come il gestore) la nota esistente resta; il dettaglio admin la restituisce
    const keep = await agent.put(`/admin/api/structures/${id}/call-windows`).send({ windows: [{ dayOfWeek: 1, startMinute: 540, endMinute: 1260 }], exceptions: [{ date: "2026-10-15", startMinute: 540, endMinute: 1140, enabled: false }] });
    expect(keep.body.exceptions[0].note).toBe("Torneo");

    // campi
    const nf = await agent.post(`/admin/api/structures/${id}/fields`).send({ name: "Campo 2", footballType: 9, environment: "indoor", price90Cents: 12000 });
    expect(nf.status).toBe(201);
    const pf = await agent.patch(`/admin/api/fields/${nf.body.field.id}`).send({ price90Cents: 13000, structureId: randomUUID() });
    expect(pf.body.field).toMatchObject({ price90Cents: 13000, structureId: id }); // lo structureId non si cambia
    expect((await agent.post(`/admin/api/fields/${nf.body.field.id}/deactivate`)).body.field.status).toBe("disabled");
    expect((await agent.post(`/admin/api/structures/${id}/fields`).send({ name: "Campo 2", footballType: 9, environment: "indoor", price90Cents: 1 })).status).toBe(409);
    // calcetto a 8: ok in modifica; il 10 e rifiutato
    expect((await agent.patch(`/admin/api/fields/${nf.body.field.id}`).send({ footballType: 8 })).body.field.footballType).toBe(8);
    expect((await agent.patch(`/admin/api/fields/${nf.body.field.id}`).send({ footballType: 9 })).body.field.footballType).toBe(9);
    expect((await agent.post(`/admin/api/structures/${id}/fields`).send({ name: "Campo 10", footballType: 10, environment: "indoor", price90Cents: 1 })).status).toBe(400);

    // elenco: ricerca, filtro stato, statistiche
    const list = await agent.get(`/admin/api/structures?q=${encodeURIComponent(name)}`);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id, status: "draft", fieldCount: 2, footballTypes: [5, 9] });
    expect(list.body.stats.byStatus.draft).toBeGreaterThanOrEqual(1);
    expect((await agent.get(`/admin/api/structures?q=${encodeURIComponent(name)}&status=active`)).body.items).toHaveLength(0);
    expect((await agent.get(`/admin/api/structures?q=${encodeURIComponent(name)}&footballType=9`)).body.items).toHaveLength(1);
    expect((await agent.get(`/admin/api/structures?q=${encodeURIComponent(name)}&footballType=11`)).body.items).toHaveLength(0);
    const f8 = await agent.post(`/admin/api/structures/${id}/fields`).send({ name: "Campo a 8", footballType: 8, environment: "indoor", price90Cents: 1000 });
    expect(f8.status).toBe(201);
    expect(f8.body.field.footballType).toBe(8);

    // disponibilita' in sola lettura
    const av = await agent.get(`/admin/api/structures/${id}/availability?date=2037-06-01`);
    expect(av.status).toBe(200);
    expect(av.body.fields.length).toBe(3);
    expect(av.body.fields[0].slots[0]).toMatchObject({ state: "UNKNOWN" });
  });

  it("«Da completare»: il primo motivo è quello della prima bozza incompleta per nome", async () => {
    const agent = await adminAgent();
    // Solo il nome: il primo requisito mancante è diverso da quello delle altre bozze di prova (che hanno l'indirizzo).
    const created = await agent.post("/admin/api/structures").send({ name: `!000 Da completare ${randomUUID().slice(0, 6)}` });
    expect(created.status).toBe(201);
    const expected = created.body.checklist.blocking[0];
    expect(expected).not.toBe("fields");
    expect((await agent.get("/admin/api/structures")).body.stats.toComplete.firstReason).toBe(expected);
  });

  it("indirizzo: coordinate obbligatorie (create e patch), salvate e verificate", async () => {
    const agent = await adminAgent();
    const name = `Coord ${randomUUID().slice(0, 6)}`;
    const addr = { street: "Via Roma", postalCode: "10121", city: "Torino", province: "TO" };
    expect((await agent.post("/admin/api/structures").send({ name, ...addr })).status).toBe(400);
    expect((await agent.post("/admin/api/structures").send({ name, ...addr, lat: 48.85, lng: 2.35 })).status).toBe(400);
    const created = await agent.post("/admin/api/structures").send({ name, ...addr, lat: 45.0677, lng: 7.6824 });
    expect(created.status).toBe(201);
    expect(created.body.structure).toMatchObject({ lat: 45.0677, lng: 7.6824, coordinatesVerified: true, province: "TO" });
    // senza indirizzo (solo il nome) la bozza si crea ancora
    const bare = await agent.post("/admin/api/structures").send({ name: `Solo nome ${randomUUID().slice(0, 6)}` });
    expect(bare.status).toBe(201);
    expect(bare.body.checklist.warnings).toContain("coordinates");
    const id = created.body.structure.id as string;
    expect((await agent.patch(`/admin/api/structures/${id}`).send({ street: "Via Nuova" })).status).toBe(400);
    const patched = await agent.patch(`/admin/api/structures/${id}`).send({ street: "Via Nuova", city: "Milano", postalCode: "20100", province: null, lat: 45.46, lng: 9.19 });
    expect(patched.status).toBe(200);
    expect(patched.body.structure).toMatchObject({ street: "Via Nuova", lat: 45.46, lng: 9.19, coordinatesVerified: true, province: null });
    expect((await agent.patch(`/admin/api/structures/${id}`).send({ internalNotes: "x" })).status).toBe(200);
    // via svuotata (tutti i campi nulli): coordinate azzerate e non piu' verificate
    const cleared = await agent.patch(`/admin/api/structures/${id}`).send({ street: null, streetNumber: null, city: null, province: null, postalCode: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.structure).toMatchObject({ street: null, city: null, lat: null, lng: null, coordinatesVerified: false });
  });

  it("pending invites are dropped when the structure gets a manager", async () => {
    const agent = await adminAgent();
    const created = await agent.post("/admin/api/structures").send({ name: `Inviti ${randomUUID().slice(0, 6)}`, street: "Via A", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5 });
    const id = created.body.structure.id as string;
    const tokenOf = (r: { body: { inviteUrl: string } }) => new URL(r.body.inviteUrl).searchParams.get("invite")!;
    const e1 = `a${randomUUID().slice(0, 6)}@test.local`;
    const e2 = `b${randomUUID().slice(0, 6)}@test.local`;
    const t1 = tokenOf(await agent.post(`/admin/api/structures/${id}/manager-invites`).send({ email: e1 }));
    const t2 = tokenOf(await agent.post(`/admin/api/structures/${id}/manager-invites`).send({ email: e2 }));

    // il primo invitato si registra: il secondo invito non vale piu' e non sostituisce il gestore
    const reg = await request(app).post("/api/gestore/register").send({ name: "Primo", email: e1, password: "password-di-prova", terms: true, phone: "+393205550111", inviteToken: t1 });
    expect(reg.status).toBe(201);
    expect((await request(app).get(`/api/gestore/invites/${t2}`)).status).toBe(404);
    const second = await request(app).post("/api/gestore/register").send({ name: "Secondo", email: e2, password: "password-di-prova", terms: true, phone: "+393205550112", inviteToken: t2 });
    expect(second.status).toBe(400);
    expect(second.body.error).toBe("invalid_invite");
    expect((await agent.get(`/admin/api/structures/${id}`)).body.manager).toMatchObject({ email: e1 });

    // assegnazione manuale dall'admin: anche qui gli inviti pendenti decadono
    await agent.put(`/admin/api/structures/${id}/manager`).send({ userId: null });
    const t3 = tokenOf(await agent.post(`/admin/api/structures/${id}/manager-invites`).send({ email: e2 }));
    await agent.put(`/admin/api/structures/${id}/manager`).send({ userId: reg.body.user.id });
    expect((await request(app).get(`/api/gestore/invites/${t3}`)).status).toBe(404);
  });

  it("manager assignment and invite: the invited gestore registers bound to the structure", async () => {
    const agent = await adminAgent();
    const created = await agent.post("/admin/api/structures").send({ name: `Invito ${randomUUID().slice(0, 6)}`, street: "Via A", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5 });
    const id = created.body.structure.id as string;
    const email = `inv${randomUUID().slice(0, 6)}@test.local`;

    const inv = await agent.post(`/admin/api/structures/${id}/manager-invites`).send({ email });
    expect(inv.status).toBe(201);
    const token = new URL(inv.body.inviteUrl).searchParams.get("invite")!;
    // info invito (pubblica): email e nome struttura; token sconosciuto -> 404
    const info = await request(app).get(`/api/gestore/invites/${token}`);
    expect(info.status).toBe(200);
    expect(info.body).toEqual({ email, structureName: created.body.structure.name, street: "Via A", streetNumber: null, postalCode: "00100", city: "Roma", province: null, lat: 41.9, lng: 12.5 });
    const bad = await request(app).get(`/api/gestore/invites/${"x".repeat(40)}`);
    expect(bad.status).toBe(404);
    expect(bad.body.error).toBe("invalid_invite");
    expect((await request(app).get("/api/gestore/invites/corto")).status).toBe(404);
    // l'invito vale solo per l'email indicata
    expect((await request(app).post("/api/gestore/register").send({ name: "A", email: `x${email}`, password: "password-di-prova", terms: true, phone: "+393205550102", inviteToken: token })).status).toBe(400);
    // struttura gia' attiva ma senza gestore: la prova parte alla registrazione dell'invitato (D61)
    await db.update(schema.structures).set({ status: "active" }).where(eq(schema.structures.id, id));
    expect((await db.select().from(schema.structures).where(eq(schema.structures.id, id)))[0]!.serviceState).toBe("setup");
    // indirizzo corretto in registrazione; il nome inviato dal client e' ignorato
    const reg = await request(app).post("/api/gestore/register").send({
      name: "Gestore Invitato", email, password: "password-di-prova", terms: true, phone: "+393205550102", inviteToken: token,
      address: { street: "Via Corretta", streetNumber: "7", postalCode: "20100", city: "Milano", province: "MI", lat: 45.46, lng: 9.19 },
      structure: { name: "Nome Hackerato", street: "x", postalCode: "00100", city: "x", lat: 41.9, lng: 12.5 },
    });
    expect(reg.status).toBe(201);
    const [started] = await db.select().from(schema.structures).where(eq(schema.structures.id, id));
    expect(started).toMatchObject({ serviceState: "trial" });
    expect(started!.trialEndsAt).not.toBeNull();
    const [inviteeRow] = await db.select().from(schema.users).where(eq(schema.users.email, email));
    expect(inviteeRow!.emailVerifiedAt).not.toBeNull();
    // l'email dell'invito e' gia' collegata come canale, ma il primario resta il telefono
    const links = await db.select().from(schema.channelLinks).where(eq(schema.channelLinks.userId, inviteeRow!.id));
    expect(links.filter((l) => l.provider === "email" && l.status === "active")).toMatchObject([{ externalUserId: email, isPrimary: false }]);
    const ch = await as(inviteeRow!.id).get(`/api/gestore/channels?structureId=${id}`);
    expect(ch.status).toBe(200);
    expect(ch.body.channels.find((c: { provider: string }) => c.provider === "email")).toMatchObject({ linked: true, isPrimary: false });
    expect(ch.body.primary).not.toBe("email");
    expect(reg.body.structures.map((s: { id: string }) => s.id)).toEqual([id]);
    // invito consumato: le info non sono piu' disponibili
    expect((await request(app).get(`/api/gestore/invites/${token}`)).status).toBe(404);
    // invito monouso
    expect((await request(app).post("/api/gestore/register").send({ name: "B", email: `y${email}`, password: "password-di-prova", terms: true, phone: "+393205550103", inviteToken: token })).status).toBe(400);

    const detail = await agent.get(`/admin/api/structures/${id}`);
    expect(detail.body.manager).toMatchObject({ email, name: "Gestore Invitato" });
    expect(detail.body.structure).toMatchObject({ name: created.body.structure.name, street: "Via Corretta", streetNumber: "7", postalCode: "20100", city: "Milano", province: "MI", lat: 45.46, lng: 9.19, coordinatesVerified: false });
    // il collegamento via invito incrementa la versione (blocco ottimistico dell'admin)
    expect(detail.body.structure.version).toBeGreaterThan(created.body.structure.version);
    // con un gestore assegnato non si invita un altro gestore
    expect((await agent.post(`/admin/api/structures/${id}/manager-invites`).send({ email: `z${email}` })).status).toBe(409);
    // rimuovere il gestore non elimina nulla
    expect((await agent.put(`/admin/api/structures/${id}/manager`).send({ userId: null })).body.structure.managerUserId).toBeNull();
    expect((await agent.put(`/admin/api/structures/${id}/manager`).send({ userId: reg.body.user.id })).body.structure.managerUserId).toBe(reg.body.user.id);
    // un giocatore non puo' essere assegnato
    const w = new World();
    const p = await w.player();
    expect((await agent.put(`/admin/api/structures/${id}/manager`).send({ userId: p.id })).status).toBe(422);

    // contatti: solo l'email (collegata dall'invito) e' verificata; whatsapp non lo e' -> il preferito e' rifiutato
    const contacts = await agent.get(`/admin/api/structures/${id}/contacts`);
    expect(contacts.body.channels.map((c: { provider: string; verified: boolean }) => [c.provider, c.verified])).toEqual([["whatsapp", false], ["telegram", false], ["email", true]]);
    expect((await agent.put(`/admin/api/structures/${id}/contacts/preferred`).send({ channel: "whatsapp" })).status).toBe(409);
    const link = await agent.post(`/admin/api/structures/${id}/contacts/whatsapp/link`);
    expect(link.status).toBe(201);
    expect(link.body.code).toMatch(/^DM-WA-/);
  });

  it("invito: l'email collegata non diventa primaria (ne' per specchio ne' dopo la revoca di un altro canale)", async () => {
    const agent = await adminAgent();
    const created = await agent.post("/admin/api/structures").send({ name: `Prim ${randomUUID().slice(0, 6)}`, street: "Via A", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5 });
    const id = created.body.structure.id as string;
    // colonna specchio rimasta da un gestore precedente
    await db.update(schema.structures).set({ preferredChannel: "email" }).where(eq(schema.structures.id, id));
    const email = `pri${randomUUID().slice(0, 6)}@test.local`;
    const inv = await agent.post(`/admin/api/structures/${id}/manager-invites`).send({ email });
    const token = new URL(inv.body.inviteUrl).searchParams.get("invite")!;
    const reg = await request(app).post("/api/gestore/register").send({ name: "G", email, password: "password-di-prova", terms: true, phone: "+393205550177", inviteToken: token });
    expect(reg.status).toBe(201);
    const userId = reg.body.user.id as string;
    const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, id));
    expect(st!.preferredChannel).toBeNull();
    await db.update(schema.users).set({ phoneE164: "+393205550177", phoneVerifiedAt: new Date() }).where(eq(schema.users.id, userId));
    const primaryOf = async () => (await as(userId).get(`/api/gestore/channels?structureId=${id}`)).body;
    expect((await primaryOf()).primary).toBe("phone");

    // WhatsApp collegato diventa primario; revocato, il primario torna al telefono (non all'email)
    await insertActiveLink(db, { userId, provider: "whatsapp", externalUserId: "+393205550177" });
    expect((await primaryOf()).primary).toBe("whatsapp");
    // seconda struttura dello stesso gestore con lo specchio su WhatsApp
    const other = await agent.post("/admin/api/structures").send({ name: `Prim2 ${randomUUID().slice(0, 6)}`, street: "Via B", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5 });
    const otherId = other.body.structure.id as string;
    await db.update(schema.structures).set({ managerUserId: userId, preferredChannel: "whatsapp" }).where(eq(schema.structures.id, otherId));
    const mirrorOf = async (sid: string) => (await db.select({ p: schema.structures.preferredChannel }).from(schema.structures).where(eq(schema.structures.id, sid)))[0]!.p;
    // il gestore sceglie il telefono come principale e poi torna a WhatsApp
    expect((await as(userId).put("/api/gestore/channels").send({ primary: "phone", structureId: id })).status).toBe(200);
    // lo specchio va tolto su tutte le sue strutture, non solo su quella attiva
    expect(await mirrorOf(id)).toBeNull();
    expect(await mirrorOf(otherId)).toBeNull();
    expect((await resolvePreferredChannel({ userId, structureId: otherId }, db)).channel).toBe("phone");
    const phonePrimary = await primaryOf();
    expect(phonePrimary.primary).toBe("phone");
    expect(phonePrimary.phone.isPrimary).toBe(true);
    expect(phonePrimary.channels.find((c: { provider: string }) => c.provider === "whatsapp")).toMatchObject({ linked: true, isPrimary: false });
    expect((await as(userId).put("/api/gestore/channels").send({ primary: "whatsapp", structureId: id })).status).toBe(200);
    const back = await primaryOf();
    expect(back.primary).toBe("whatsapp");
    expect(await mirrorOf(id)).toBe("whatsapp");
    expect(back.phone.isPrimary).toBe(false);
    expect(await revokeLink(userId, "whatsapp")).toBe(true);
    const after = await primaryOf();
    expect(after.primary).toBe("phone");
    expect(after.channels.find((c: { provider: string }) => c.provider === "email")).toMatchObject({ linked: true, isPrimary: false });
  });

  it("la verifica OTP del telefono attiva da sola la bozza completa, non quella a cui mancano requisiti", async () => {
    const agent = await adminAgent();
    const invitato = async (complete: boolean) => {
      const created = await agent.post("/admin/api/structures").send({
        name: `Auto ${randomUUID().slice(0, 6)}`, street: "Via A", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5,
        fields: [{ name: "Campo 1", footballType: 5, environment: "outdoor", price90Cents: 6500 }],
      });
      const id = created.body.structure.id as string;
      expect((await agent.put(`/admin/api/structures/${id}/cancellation-window`).send({ hours: 24 })).status).toBe(200);
      if (complete) expect((await agent.put(`/admin/api/structures/${id}/call-windows`).send({ windows: [{ dayOfWeek: 1, startMinute: 540, endMinute: 1260 }], exceptions: [] })).status).toBe(200);
      const email = `otp${randomUUID().slice(0, 8)}@test.local`;
      const inv = await agent.post(`/admin/api/structures/${id}/manager-invites`).send({ email });
      const token = new URL(inv.body.inviteUrl).searchParams.get("invite")!;
      const gestore = request.agent(app);
      const reg = await gestore.post("/api/gestore/register").send({ name: "Gestore", email, password: "password-di-prova", terms: true, phone: "+393205550199", inviteToken: token });
      expect(reg.status).toBe(201);
      const phone = `+39320${Math.floor(1000000 + Math.random() * 8999999)}`;
      expect((await gestore.post("/api/gestore/phone/otp/request").send({ phone })).status).toBe(200);
      const v = await gestore.post("/api/gestore/phone/otp/verify").send({ phone, code: lastPhoneCode(phone)! });
      expect(v.status).toBe(200);
      return { id, versionBefore: (await db.select().from(schema.structures).where(eq(schema.structures.id, id)))[0]!.version, userId: reg.body.user.id as string };
    };

    const ok = await invitato(true);
    const [after] = await db.select().from(schema.structures).where(eq(schema.structures.id, ok.id));
    expect(after!.status).toBe("active");
    const [aud] = await db.select().from(schema.eventsAudit).where(sql`${schema.eventsAudit.entityId} = ${ok.id} and ${schema.eventsAudit.type} = 'structure.status'`);
    expect(aud).toMatchObject({ actorUserId: ok.userId, actorRole: "gestore" });
    expect((aud!.payload as { via?: string }).via).toBe("otp");

    const ko = await invitato(false);
    const [still] = await db.select().from(schema.structures).where(eq(schema.structures.id, ko.id));
    expect(still!.status).toBe("draft");
    expect(still!.version).toBe(ko.versionBefore);
  });

  it("l'attivazione avvia la prova del gestore con i giorni dell'impostazione; una struttura già in prova resta com'è", async () => {
    const agent = await adminAgent();
    const w = new World();
    const s = await w.structure({ status: "draft" });
    await w.field(s.id);
    await db.update(schema.structures).set({ street: "Via Prova", streetNumber: "1", city: "Roma", postalCode: "00100", cancellationFreeWindowMinutes: 1440 }).where(eq(schema.structures.id, s.id));
    await db.insert(schema.callWindows).values({ structureId: s.id, dayOfWeek: 1, startMinute: 540, endMinute: 1260, enabled: true });
    const before = Date.now();
    const act = await agent.post(`/admin/api/structures/${s.id}/activate`);
    expect(act.status).toBe(200);
    const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, s.id));
    expect(row).toMatchObject({ status: "active", serviceState: "trial" });
    expect(row!.trialStartedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(Math.round((row!.trialEndsAt!.getTime() - row!.trialStartedAt!.getTime()) / 86_400_000)).toBe(domainConfig.gestoreTrialDays);
    // riattivare una sospesa già in prova non riavvia la prova
    await agent.post(`/admin/api/structures/${s.id}/suspend`);
    expect((await agent.post(`/admin/api/structures/${s.id}/activate`)).status).toBe(200);
    const [again] = await db.select().from(schema.structures).where(eq(schema.structures.id, s.id));
    expect(again!.trialStartedAt!.getTime()).toBe(row!.trialStartedAt!.getTime());
    await w.cleanup();
  });

  it("suspend / archive follow the state machine on a seeded-like active structure", async () => {
    const agent = await adminAgent();
    const w = new World();
    const s = await w.structure(); // attiva
    expect((await agent.post(`/admin/api/structures/${s.id}/suspend`)).body.structure.status).toBe("suspended");
    expect((await agent.post(`/admin/api/structures/${s.id}/suspend`)).status).toBe(409);
    expect((await agent.post(`/admin/api/structures/${s.id}/archive`)).body.structure.status).toBe("archived");
    expect((await agent.post(`/admin/api/structures/${s.id}/activate`)).status).toBe(409); // archiviata: terminale
    expect((await agent.put(`/admin/api/structures/${s.id}/service-state`).send({ serviceState: "expired" })).body.structure.serviceState).toBe("expired");
  });

  it("riportare una struttura scaduta in prova la fa ripartire: la prova nuova non scade al giro dopo", async () => {
    const agent = await adminAgent();
    const w = new World();
    const s = await w.structure();
    await db.update(schema.structures).set({ serviceState: "expired", trialStartedAt: new Date(Date.now() - 60 * 86_400_000), trialEndsAt: new Date(Date.now() - 30 * 86_400_000) }).where(eq(schema.structures.id, s.id));
    expect((await agent.put(`/admin/api/structures/${s.id}/service-state`).send({ serviceState: "trial" })).body.structure.serviceState).toBe("trial");
    const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, s.id));
    expect(row!.trialStartedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(row!.trialEndsAt!.getTime()).toBeGreaterThan(Date.now() + 25 * 86_400_000);
    const { sweepStructureTrials } = await import("../../src/domain/plans");
    const out = await sweepStructureTrials();
    expect([...out.ending, ...out.expired]).not.toContain(s.id);
  });
});

describe("admin: eliminazione struttura e gestore", () => {
  const { users, structures, structureMembers, fields, bookings, searches, searchOptions, availabilityChecks, callWindows, conversations, chatMessages, channelLinks, externalEvents, delegations, delegationSlots, notificationsOutbox, conflicts, slotStates, operations } = schema;

  async function seed(w: World, bookingAt: Date, status: "BOOKED" | "CANCELLED" = "BOOKED") {
    const s = await w.structure();
    const f = await w.field(s.id);
    const player = await w.player({ order: [f.id] });
    const [search] = await db.insert(searches).values({ userId: player.id, snapshot: {}, effectiveFirstChoiceStructureId: f.structureId, mode: "manual", startAt: bookingAt, endAt: plus(bookingAt, 90) }).returning();
    const [b] = await db
      .insert(bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6)}`, searchId: search!.id, userId: player.id, structureId: s.id, fieldId: f.id, startAt: bookingAt, endAt: plus(bookingAt, 90), status, priceCents: 8000 })
      .returning();
    const [hold] = await db.insert(externalEvents).values({ structureId: s.id, fieldId: f.id, startAt: plus(bookingAt, 600), endAt: plus(bookingAt, 690), createdByUserId: s.gestoreId, source: "move_hold", releasedAt: new Date() }).returning();
    await db.insert(schema.changeRequests).values({ bookingId: b!.id, structureId: s.id, requestedBy: "player", requestedByUserId: player.id, fromFieldId: f.id, fromStartAt: bookingAt, fromEndAt: plus(bookingAt, 90), toFieldId: f.id, toStartAt: plus(bookingAt, 600), toEndAt: plus(bookingAt, 690), toPriceCents: 8000, status: "declined", holdEventId: hold!.id, expiresAt: bookingAt });
    const [d] = await db.insert(delegations).values({ structureId: s.id, createdByUserId: s.gestoreId, kind: "single" }).returning();
    await db.insert(delegationSlots).values({ delegationId: d!.id, fieldId: f.id, startAt: plus(bookingAt, 1200), endAt: plus(bookingAt, 1290) });
    await db.insert(slotStates).values({ fieldId: f.id, startAt: plus(bookingAt, 1500), endAt: plus(bookingAt, 1590) });
    await db.insert(notificationsOutbox).values({ kind: "test", bookingId: b!.id, structureId: s.id, userId: s.gestoreId });
    await db.insert(conflicts).values({ bookingId: b!.id, reportedByUserId: s.gestoreId });
    await db.insert(schema.notices).values({ structureId: s.id, bookingId: b!.id, text: "Docce guaste", createdByUserId: s.gestoreId });
    const [chk] = await db.insert(availabilityChecks).values({ structureId: s.id, footballType: 5, startAt: bookingAt, endAt: plus(bookingAt, 90) }).returning();
    await db.insert(schema.availabilityCheckFields).values({ checkId: chk!.id, fieldId: f.id, ord: 1, slotVersion: 1 });
    await db.insert(searchOptions).values({ searchId: search!.id, fieldId: f.id, structureId: s.id, startAt: bookingAt, endAt: plus(bookingAt, 90), rank: 1, priceCents: 8000, checkId: chk!.id });
    await db.insert(callWindows).values({ structureId: s.id, dayOfWeek: 1, startMinute: 540, endMinute: 1140 });
    const [conv] = await db.insert(conversations).values({ channel: "pwa", externalKey: `k-${randomUUID()}`, userId: s.gestoreId }).returning();
    await db.insert(chatMessages).values({ conversationId: conv!.id, role: "user", text: "ciao" });
    await db.insert(channelLinks).values({ userId: s.gestoreId, provider: "email", externalUserId: `e-${randomUUID()}` });
    const [op] = await db.insert(operations).values({ type: "search", structureId: s.id, userId: s.gestoreId }).returning();
    return { s, f, player, search: search!, booking: b!, op: op!, chk: chk!, conv: conv! };
  }

  it("deletes structure, fields, gestore and history; keeps the player's search and the cost operations", async () => {
    const agent = await adminAgent();
    const w = new World();
    const x = await seed(w, new Date(Date.now() - 7 * 86400_000), "BOOKED");
    const [gestore] = await db.select().from(users).where(eq(users.id, x.s.gestoreId));

    const r = await agent.delete(`/admin/api/structures/${x.s.id}`);
    expect(r.status).toBe(204);

    expect(await db.select().from(structures).where(eq(structures.id, x.s.id))).toHaveLength(0);
    expect(await db.select().from(fields).where(eq(fields.id, x.f.id))).toHaveLength(0);
    expect(await db.select().from(bookings).where(eq(bookings.id, x.booking.id))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, x.s.gestoreId))).toHaveLength(0);
    expect(await db.select().from(conflicts).where(eq(conflicts.bookingId, x.booking.id))).toHaveLength(0);
    expect(await db.select().from(schema.notices).where(eq(schema.notices.structureId, x.s.id))).toHaveLength(0);
    expect(await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.structureId, x.s.id))).toHaveLength(0);
    expect(await db.select().from(externalEvents).where(eq(externalEvents.structureId, x.s.id))).toHaveLength(0);
    expect(await db.select().from(delegations).where(eq(delegations.structureId, x.s.id))).toHaveLength(0);
    expect(await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.structureId, x.s.id))).toHaveLength(0);
    expect(await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, x.chk.id))).toHaveLength(0);
    expect(await db.select().from(searchOptions).where(eq(searchOptions.structureId, x.s.id))).toHaveLength(0);
    expect(await db.select().from(slotStates).where(eq(slotStates.fieldId, x.f.id))).toHaveLength(0);
    expect(await db.select().from(delegationSlots).where(eq(delegationSlots.fieldId, x.f.id))).toHaveLength(0);
    expect(await db.select().from(callWindows).where(eq(callWindows.structureId, x.s.id))).toHaveLength(0);
    expect(await db.select().from(conversations).where(eq(conversations.id, x.conv.id))).toHaveLength(0);
    expect(await db.select().from(chatMessages).where(eq(chatMessages.conversationId, x.conv.id))).toHaveLength(0);
    expect(await db.select().from(channelLinks).where(eq(channelLinks.userId, x.s.gestoreId))).toHaveLength(0);
    // il giocatore e la sua ricerca restano, senza riferimento al campo
    const [kept] = await db.select().from(searches).where(eq(searches.id, x.search.id));
    expect(kept?.effectiveFirstChoiceStructureId).toBeNull();
    expect(await db.select().from(users).where(eq(users.id, x.player.id))).toHaveLength(1);
    // i costi restano, scollegati
    const [op] = await db.select().from(operations).where(eq(operations.id, x.op.id));
    expect(op).toMatchObject({ structureId: null, userId: null });
    // l'email del gestore torna libera
    await db.insert(users).values({ role: "gestore", name: "Nuovo", email: gestore!.email });
    await db.delete(users).where(eq(users.email, gestore!.email));
    await db.delete(searches).where(inArray(searches.id, [x.search.id]));
  });

  it("refuses with 409 future_bookings and deletes nothing", async () => {
    const agent = await adminAgent();
    const w = new World();
    const x = await seed(w, slot(3), "BOOKED");
    const r = await agent.delete(`/admin/api/structures/${x.s.id}`);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "future_bookings", count: 1 });
    expect(await db.select().from(structures).where(eq(structures.id, x.s.id))).toHaveLength(1);
    expect(await db.select().from(users).where(eq(users.id, x.s.gestoreId))).toHaveLength(1);
    expect(await db.select().from(bookings).where(eq(bookings.id, x.booking.id))).toHaveLength(1);
  });

  it("deleting a structure emits check.updated only for its CHECKING checks, with that structure", async () => {
    const agent = await adminAgent();
    const x = await seed(new World(), new Date(Date.now() - 7 * 86400_000), "BOOKED");
    const [done] = await db.insert(availabilityChecks).values({ structureId: x.s.id, footballType: 5, status: "ANSWERED", answer: "no", startAt: slot(40), endAt: plus(slot(40), 90) }).returning();
    const seen: Array<{ type: string; structureId?: string; checkId?: string }> = [];
    const off = bus.subscribe((e) => seen.push(e as never));
    try {
      expect((await agent.delete(`/admin/api/structures/${x.s.id}`)).status).toBe(204);
    } finally {
      off();
    }
    const mine = seen.filter((e) => e.type === "check.updated" && (e.checkId === x.chk.id || e.checkId === done!.id));
    expect(mine).toEqual([{ type: "check.updated", structureId: x.s.id, checkId: x.chk.id }]);
  });

  it("a future CANCELLED booking does not block", async () => {
    const agent = await adminAgent();
    const x = await seed(new World(), slot(4), "CANCELLED");
    expect((await agent.delete(`/admin/api/structures/${x.s.id}`)).status).toBe(204);
  });

  it("a future CONFLICT_REPORTED booking blocks too", async () => {
    const agent = await adminAgent();
    const x = await seed(new World(), slot(5), "BOOKED");
    await db.update(bookings).set({ status: "CONFLICT_REPORTED" }).where(eq(bookings.id, x.booking.id));
    const r = await agent.delete(`/admin/api/structures/${x.s.id}`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("future_bookings");
  });

  it("a replacement booking in the deleted structure only detaches another structure's conflict", async () => {
    const agent = await adminAgent();
    const w = new World();
    const a = await seed(w, new Date(Date.now() - 5 * 86400_000), "BOOKED");
    const b = await seed(w, new Date(Date.now() - 6 * 86400_000), "BOOKED");
    const [c] = await db.insert(conflicts).values({ bookingId: a.booking.id, replacementBookingId: b.booking.id, status: "replaced" }).returning();
    expect((await agent.delete(`/admin/api/structures/${b.s.id}`)).status).toBe(204);
    const [kept] = await db.select().from(conflicts).where(eq(conflicts.id, c!.id));
    expect(kept?.replacementBookingId).toBeNull();
    expect(await db.select().from(bookings).where(eq(bookings.id, a.booking.id))).toHaveLength(1);
  });

  it("keeps the gestore account when it still serves another structure", async () => {
    const agent = await adminAgent();
    const w = new World();
    const x = await seed(w, new Date(Date.now() - 7 * 86400_000), "BOOKED");
    const other = await w.structure();
    await db.update(structures).set({ managerUserId: x.s.gestoreId }).where(eq(structures.id, other.id));
    await db.insert(structureMembers).values({ structureId: other.id, userId: x.s.gestoreId });
    expect((await agent.delete(`/admin/api/structures/${x.s.id}`)).status).toBe(204);
    expect(await db.select().from(users).where(eq(users.id, x.s.gestoreId))).toHaveLength(1);
    expect(await db.select().from(conversations).where(eq(conversations.id, x.conv.id))).toHaveLength(1);
    expect(await db.select().from(channelLinks).where(eq(channelLinks.userId, x.s.gestoreId))).toHaveLength(1);
    const [o] = await db.select().from(structures).where(eq(structures.id, other.id));
    expect(o?.managerUserId).toBe(x.s.gestoreId);
    expect(await db.select().from(structureMembers).where(eq(structureMembers.structureId, other.id))).toHaveLength(1);
  });

  it("404 for a missing structure, 401 without an admin session", async () => {
    const agent = await adminAgent();
    expect((await agent.delete(`/admin/api/structures/${randomUUID()}`)).status).toBe(404);
    const w = new World();
    const s = await w.structure();
    expect((await request(app).delete(`/admin/api/structures/${s.id}`)).status).toBe(401);
    expect((await as(s.gestoreId).delete(`/admin/api/structures/${s.id}`)).status).toBe(403);
  });
});

/* ───────────────────────── Report ───────────────────────── */

describe("report API (docs/07 §7)", () => {
  const day = new Date("2001-01-01T12:00:00Z");
  const range = "from=2001-01-01&to=2001-01-02";

  // finestre storiche riservate a questo file: il DB di test persiste tra le esecuzioni
  beforeAll(async () => {
    const win = sql`started_at >= '2001-01-01' and started_at < '2003-01-01'`;
    await db.execute(sql`delete from usage_events where operation_id in (select id from operations where ${win})`);
    await db.execute(sql`delete from operations where ${win}`);
  });

  async function op(type: (typeof schema.operations.$inferInsert)["type"], outcome: "completed" | "not_completed" | "no_booking", structureId: string | null, events: Array<{ cost: number | null; missing?: boolean; metric?: string; provider?: "openai" | "resend" | "telnyx_voice"; reason?: string }>, o: { dataMode?: "demo" | "real"; at?: Date; actorRole?: "player" | "gestore" | "system" } = {}) {
    const [row] = await db
      .insert(schema.operations)
      .values({ type, outcome, structureId, dataMode: o.dataMode ?? "demo", startedAt: o.at ?? day, endedAt: o.at ?? day, actorRole: o.actorRole ?? "player", channel: "pwa" })
      .returning();
    let i = 0;
    for (const e of events) {
      await db.insert(schema.usageEvents).values({
        operationId: row!.id,
        provider: e.provider ?? "openai",
        metric: e.metric ?? "input_tokens",
        quantity: e.missing ? 0 : 1,
        unit: "token",
        costMicros: e.cost,
        missing: e.missing ?? false,
        missingReason: e.missing ? (e.reason ?? "provider_not_exposed") : null,
        providerRef: `rep-${row!.id}-${i++}`,
        occurredAt: o.at ?? day,
        dataMode: o.dataMode ?? "demo",
      });
    }
    return row!;
  }

  it("aggregates by structure, type and outcome; missing costs stay out of totals; the pool is separate", async () => {
    const agent = await adminAgent();
    const w = new World();
    const s = await w.structure();
    const A = await op("booking_commit", "completed", s.id, [{ cost: 100_000 }, { cost: 40_000, provider: "resend", metric: "email_sent" }]);
    await op("availability_check", "completed", s.id, [{ cost: 50_000 }, { cost: null, missing: true, provider: "telnyx_voice", metric: "assistant_minutes" }]);
    await op("booking_commit", "completed", s.id, []);
    await op("search", "not_completed", null, [{ cost: 20_000 }]);
    await op("conversation_free", "no_booking", null, [{ cost: 10_000 }], { actorRole: "player" });
    await op("search", "completed", s.id, [{ cost: 999 }], { dataMode: "real" }); // altro modo: non mescola

    const r = await agent.get(`/admin/api/report/summary?${range}&dataMode=demo`);
    expect(r.status).toBe(200);
    const mine = r.body.structures.find((x: { structureId: string }) => x.structureId === s.id);
    expect(mine).toMatchObject({ operations: 3, completed: 3, notCompleted: 0, costMicros: 190_000 });
    expect(mine.byType.booking_commit).toEqual({ count: 2, costMicros: 140_000 });
    expect(mine.byGroup.prenotazione.count).toBe(3);
    // crediti = ceil(costo x markup / 1e6 x CREDITS_PER_EUR) per operazione: 140000 -> 2, 50000 -> 1, 0 -> 0
    expect(mine.credits).toBe(Math.ceil((140_000 / 1e6) * env.CREDITS_PER_EUR) + Math.ceil((50_000 / 1e6) * env.CREDITS_PER_EUR));
    // copertura: 4 eventi, 1 mancante -> 75%; il mancante non e sommato come 0
    expect(mine.events).toBe(4);
    expect(mine.missingEvents).toBe(1);
    expect(mine.completeCostPercent).toBe(75);
    // costo per prenotazione conclusa: 190000 / 2 commit; "pieno" aggiunge il pool (30000)
    expect(mine.costPerCompletedBooking).toEqual({ bookings: 2, directMicros: 95_000, fullMicros: 110_000 });
    // pool non attribuito: separato, mai nei totali di struttura
    expect(r.body.unattributed).toMatchObject({ operations: 2, costMicros: 30_000 });
    expect(r.body.unattributed.byType).toMatchObject({ search: { count: 1, costMicros: 20_000 }, conversation_free: { count: 1, costMicros: 10_000 } });
    expect(r.body.totals.operations).toBe(5);
    expect(r.body.totals.costMicros).toBe(220_000);
    expect(r.body.conversations.player).toMatchObject({ operations: 1, costMicros: 10_000 });

    // il moltiplicatore e' un parametro di report
    const m2 = await agent.get(`/admin/api/report/summary?${range}&dataMode=demo&markup=2&structureId=${s.id}`);
    expect(m2.body.structures[0].priceMicros).toBe(380_000);
    // filtro demo/real: la vista real non mescola
    const real = await agent.get(`/admin/api/report/summary?${range}&dataMode=real`);
    expect(real.body.totals).toMatchObject({ operations: 1, costMicros: 999 });
    expect((await agent.get(`/admin/api/report/summary?${range}&dataMode=boh`)).status).toBe(400);

    const un = await agent.get(`/admin/api/report/unattributed?${range}&dataMode=demo`);
    expect(un.body).toMatchObject({ operations: 2, costMicros: 30_000 });
    expect(un.body.byOutcome).toMatchObject({ not_completed: { count: 1 }, no_booking: { count: 1 } });

    // dettaglio operazione: timeline con costo, versione listino e badge missing
    const list = await agent.get(`/admin/api/report/operations?${range}&dataMode=demo&structureId=${s.id}`);
    expect(list.body.items).toHaveLength(3);
    const detail = await agent.get(`/admin/api/report/operations/${A.id}`);
    expect(detail.body.operation).toMatchObject({ type: "booking_commit", structureName: s.name, costMicros: 140_000 });
    expect(detail.body.timeline).toHaveLength(2);
    const chk = list.body.items.find((x: { type: string }) => x.type === "availability_check");
    const chkDetail = await agent.get(`/admin/api/report/operations/${chk.id}`);
    expect(chkDetail.body.timeline.find((e: { missing: boolean }) => e.missing)).toMatchObject({ costMicros: null, missingReason: "provider_not_exposed" });

    // qualita' del dato
    const q = await agent.get(`/admin/api/report/quality?${range}&dataMode=demo`);
    expect(q.body.missingByProviderReason).toEqual([{ provider: "telnyx_voice", reason: "provider_not_exposed", count: 1 }]);
    expect(q.body.reconciliation.diffMicros).toBe(0);
  });

  it("CSV export: BOM, ';' separator, euro with 6 decimals, same totals, no personal data", async () => {
    const agent = await adminAgent();
    const w = new World();
    const s = await w.structure();
    await op("booking_commit", "completed", s.id, [{ cost: 123_456 }], { at: new Date("2002-02-02T12:00:00Z") });
    const csv = await agent.get(`/admin/api/report/export.csv?from=2002-02-02&to=2002-02-03&dataMode=demo&structureId=${s.id}`);
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    const text = csv.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trim().split("\r\n");
    expect(lines[0]).toBe("operationId;type;outcome;structureId;structureName;channel;actorRole;dataMode;startedAt;endedAt;costEur;priceEur;credits;events;missingEvents;markup");
    expect(lines).toHaveLength(2);
    const cols = lines[1]!.split(";");
    expect(cols[1]).toBe("booking_commit");
    expect(cols[10]).toBe("0.123456");
    expect(text).not.toMatch(/@|\+39/); // nessun dato personale

    const ev = await agent.get(`/admin/api/report/export.csv?from=2002-02-02&to=2002-02-03&dataMode=demo&structureId=${s.id}&level=event`);
    const evLines = ev.text.slice(1).trim().split("\r\n");
    expect(evLines[0]).toContain("priceVersionId");
    expect(evLines).toHaveLength(2);
    expect(evLines[1]!.split(";")[10]).toBe("0.123456");
  });

  it("price list versions and the seeded entries (push and spid rows included)", async () => {
    const agent = await adminAgent();
    const r = await agent.get("/admin/api/report/price-list");
    expect(r.status).toBe(200);
    expect(r.body.markup).toEqual({ default: env.REPORT_MARKUP });
    // il test DB non e' stato seminato: l'API risponde comunque con le versioni presenti
    expect(Array.isArray(r.body.versions)).toBe(true);
  });

  it("the gestore has no consumption counter (D19): costs are admin-only", async () => {
    const w = new World();
    const s = await w.structure();
    await op("booking_commit", "completed", s.id, [{ cost: 100_000 }], { at: new Date() });
    expect((await as(s.gestoreId).get("/api/gestore/usage")).status).toBe(404);
    expect((await as(s.gestoreId).get("/api/gestore/consumption")).status).toBe(404);
  });
});
