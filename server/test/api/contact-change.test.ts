/** Cambio di telefono e email (Trello #151): conferma d'identita', scollegamento dei canali legati, avvisi. */
import { hash } from "@node-rs/argon2";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { EMAIL_CHANGED_SUBJECT, PHONE_CHANGED_SUBJECT } from "../../src/channels/verify/change-notice";
import { failNext } from "../fakes/providers";
import { app, closeDb, db, lastEmail, lastEmailCode, lastPhoneCode, sent } from "./helpers";

afterAll(closeDb);

const uniq = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const newPhone = () => `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
const PASSWORD = "password-di-prova";

/** Utente con sessione vera (agent), email e telefono verificati, link WhatsApp + Telegram + Email. */
async function setup(role: "player" | "gestore" = "player") {
  const email = `${uniq()}@test.local`;
  const phone = newPhone();
  const [u] = await db
    .insert(schema.users)
    .values({ role, name: "Mario Prova", firstName: "Mario", lastName: "Prova", email, emailVerifiedAt: new Date(), phoneE164: phone, phoneVerifiedAt: new Date() })
    .returning();
  await db.insert(schema.authMethods).values({ userId: u!.id, type: "password", passwordHash: await hash(PASSWORD) });
  // date di collegamento distinte: il principale passa al piu' vecchio rimasto
  const linkedAt = (min: number) => new Date(Date.now() - min * 60_000);
  await db.insert(schema.channelLinks).values([
    { userId: u!.id, provider: "whatsapp", externalUserId: phone, chatId: phone, isPrimary: true, linkedAt: linkedAt(3) },
    { userId: u!.id, provider: "telegram", externalUserId: `tg${uniq()}`, chatId: "1", isPrimary: false, linkedAt: linkedAt(2) },
    { userId: u!.id, provider: "email", externalUserId: email, chatId: email, isPrimary: false, linkedAt: linkedAt(1) },
  ]);
  const login = async () => {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ email, password: PASSWORD })).status).toBe(200);
    return agent;
  };
  return { id: u!.id, email, phone, agent: await login(), login };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const confirm = async (c: Ctx["agent"]) => expect((await c.post("/api/auth/reauth/password").send({ password: PASSWORD })).status).toBe(200);
const links = async (userId: string) =>
  (await db.select().from(schema.channelLinks).where(eq(schema.channelLinks.userId, userId))).map((l) => `${l.provider}:${l.status}${l.isPrimary ? ":primary" : ""}`).sort();
const userOf = async (id: string) => (await db.select().from(schema.users).where(eq(schema.users.id, id)))[0]!;

async function changePhone(c: Ctx, base = "/api/auth/phone", phone = newPhone()) {
  expect((await c.agent.post(`${base}/otp/request`).send({ phone })).status).toBe(200);
  return { phone, verify: () => c.agent.post(`${base}/otp/verify`).send({ phone, code: lastPhoneCode(phone) }) };
}
async function changeEmail(c: Ctx, email = `${uniq()}@test.local`) {
  expect((await c.agent.post("/api/auth/email/otp/request").send({ email })).status).toBe(200);
  return { email, verify: () => c.agent.post("/api/auth/email/otp/verify").send({ email, code: lastEmailCode(email) }) };
}

describe("conferma d'identita'", () => {
  it("senza conferma: 403 reauth_required per email, telefono e telefono del gestore", async () => {
    const p = await setup();
    const g = await setup("gestore");
    const e = await p.agent.post("/api/auth/email/otp/request").send({ email: `${uniq()}@test.local` });
    expect(e.status).toBe(403);
    expect(e.body.error).toBe("reauth_required");
    expect((await p.agent.post("/api/auth/phone/otp/request").send({ phone: newPhone() })).body.error).toBe("reauth_required");
    expect((await g.agent.post("/api/gestore/phone/otp/request").send({ phone: newPhone() })).body.error).toBe("reauth_required");
  });

  it("conferma scaduta o fatta in un'altra sessione: 403", async () => {
    const c = await setup();
    await confirm(c.agent);
    await db.update(schema.sessions).set({ reauthAt: new Date(Date.now() - 11 * 60_000) }).where(eq(schema.sessions.userId, c.id));
    expect((await c.agent.post("/api/auth/phone/otp/request").send({ phone: newPhone() })).status).toBe(403);
    const other = await c.login();
    await confirm(other);
    await db.update(schema.sessions).set({ reauthAt: null }).where(eq(schema.sessions.userId, c.id));
    await confirm(other);
    expect((await c.agent.post("/api/auth/phone/otp/request").send({ phone: newPhone() })).status).toBe(403);
    expect((await other.post("/api/auth/phone/otp/request").send({ phone: newPhone() })).status).toBe(200);
  });

  it("password sbagliata: 400 invalid_password", async () => {
    const c = await setup();
    const r = await c.agent.post("/api/auth/reauth/password").send({ password: "sbagliata-123" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_password");
  });

  it("utente solo Google: conferma con codice; con la password il codice e' 409", async () => {
    const c = await setup();
    expect((await c.agent.post("/api/auth/reauth/otp/request").send({})).status).toBe(409);
    await db.delete(schema.authMethods).where(eq(schema.authMethods.userId, c.id));
    await db.insert(schema.authMethods).values({ userId: c.id, type: "google", googleSub: `g${uniq()}` });
    expect((await c.agent.post("/api/auth/reauth/password").send({ password: PASSWORD })).status).toBe(409);
    expect((await c.agent.post("/api/auth/reauth/otp/request").send({})).status).toBe(200);
    const code = lastEmailCode(c.email)!;
    expect((await c.agent.post("/api/auth/reauth/otp/verify").send({ code: code === "000000" ? "111111" : "000000" })).status).toBe(400);
    expect((await c.agent.post("/api/auth/reauth/otp/verify").send({ code })).status).toBe(200);
    expect((await c.agent.post("/api/auth/phone/otp/request").send({ phone: newPhone() })).status).toBe(200);
    expect((await userOf(c.id)).email).toBe(c.email);
  });

  it("il codice di conferma non vale per /email/otp/verify e viceversa", async () => {
    const c = await setup();
    await db.delete(schema.authMethods).where(eq(schema.authMethods.userId, c.id));
    await db.insert(schema.authMethods).values({ userId: c.id, type: "google", googleSub: `g${uniq()}` });
    await c.agent.post("/api/auth/reauth/otp/request").send({});
    const reauthCode = lastEmailCode(c.email)!;
    // stesso indirizzo: il codice di conferma non verifica l'email
    expect((await c.agent.post("/api/auth/email/otp/verify").send({ email: c.email, code: reauthCode })).status).toBe(404);
    // e una richiesta di verifica email non invalida ne' condivide il cooldown con quella di conferma
    expect((await c.agent.post("/api/auth/email/otp/request").send({})).status).toBe(200);
    const emailCode = lastEmailCode(c.email)!;
    expect((await c.agent.post("/api/auth/reauth/otp/verify").send({ code: emailCode })).status).toBe(400);
    expect((await c.agent.post("/api/auth/reauth/otp/verify").send({ code: reauthCode })).status).toBe(200);
  });
});

describe("cambio telefono", () => {
  it("scollega solo WhatsApp e il primario passa al canale rimasto; avviso all'email, senza il nuovo numero", async () => {
    const c = await setup();
    await confirm(c.agent);
    sent.emails.length = 0;
    const ch = await changePhone(c);
    expect((await ch.verify()).status).toBe(200);
    expect((await userOf(c.id)).phoneE164).toBe(ch.phone);
    expect(await links(c.id)).toEqual(["email:active", "telegram:active:primary", "whatsapp:revoked"]);
    const n = lastEmail(c.email)!;
    expect(n.subject).toBe(PHONE_CHANGED_SUBJECT);
    expect(n.html).not.toContain(ch.phone);
    expect(n.html).toContain(`termina con ${ch.phone.slice(-3)}`);
    expect(n.html).toContain("WhatsApp è stato scollegato");
    const [a] = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.type, "account.phone_changed"), eq(schema.eventsAudit.entityId, c.id)));
    expect(JSON.stringify(a!.payload)).not.toContain(ch.phone);
  });

  it("gestore: aggiorna il telefono di contatto e l'email non diventa primaria da sola", async () => {
    const g = await setup("gestore");
    await db.update(schema.channelLinks).set({ isPrimary: false }).where(and(eq(schema.channelLinks.userId, g.id), eq(schema.channelLinks.provider, "telegram")));
    await db.delete(schema.channelLinks).where(and(eq(schema.channelLinks.userId, g.id), eq(schema.channelLinks.provider, "telegram")));
    const [st] = await db.insert(schema.structures).values({ name: `Campo ${uniq()}`, status: "draft", managerUserId: g.id, contactPhoneE164: g.phone }).returning();
    await confirm(g.agent);
    const ch = await changePhone(g, "/api/gestore/phone");
    expect((await ch.verify()).status).toBe(200);
    expect((await userOf(g.id)).phoneE164).toBe(ch.phone);
    expect(await links(g.id)).toEqual(["email:active", "whatsapp:revoked"]);
    const [after] = await db.select().from(schema.structures).where(eq(schema.structures.id, st!.id));
    expect(after!.contactPhoneE164).toBe(ch.phone);
  });

  it("codice sbagliato: niente cambia; prima verifica: niente conferma, niente scollegamento", async () => {
    const c = await setup();
    await confirm(c.agent);
    const phone = newPhone();
    await c.agent.post("/api/auth/phone/otp/request").send({ phone });
    const bad = await c.agent.post("/api/auth/phone/otp/verify").send({ phone, code: "00000000" });
    expect(bad.status).toBe(400);
    expect((await userOf(c.id)).phoneE164).toBe(c.phone);
    expect(await links(c.id)).toEqual(["email:active", "telegram:active", "whatsapp:active:primary"]);

    const f = await setup();
    await db.update(schema.users).set({ phoneE164: null, phoneVerifiedAt: null }).where(eq(schema.users.id, f.id));
    sent.emails.length = 0;
    const ch = await changePhone(f);
    expect((await ch.verify()).status).toBe(200);
    expect(await links(f.id)).toEqual(["email:active", "telegram:active", "whatsapp:active:primary"]);
    expect(sent.emails.filter((e) => e.to === f.email)).toHaveLength(0);
  });

  it("numero verificato da un altro account fra invio e verifica: 409 e niente cambia", async () => {
    const c = await setup();
    await confirm(c.agent);
    const ch = await changePhone(c);
    const o = await setup();
    await db.update(schema.users).set({ phoneE164: ch.phone, phoneVerifiedAt: new Date() }).where(eq(schema.users.id, o.id));
    const r = await ch.verify();
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("phone_in_use");
    expect((await userOf(c.id)).phoneE164).toBe(c.phone);
    expect(await links(c.id)).toEqual(["email:active", "telegram:active", "whatsapp:active:primary"]);
  });
});

describe("cambio email", () => {
  it("scollega solo Email, chiude le altre sessioni, invalida il link di recupero; avviso al vecchio indirizzo", async () => {
    const c = await setup();
    const other = await c.login();
    await request(app).post("/api/auth/password/forgot").send({ email: c.email });
    await confirm(c.agent);
    sent.emails.length = 0;
    const ch = await changeEmail(c);
    expect((await ch.verify()).status).toBe(200);
    expect((await userOf(c.id)).email).toBe(ch.email);
    expect(await links(c.id)).toEqual(["email:revoked", "telegram:active", "whatsapp:active:primary"]);
    expect((await c.agent.get("/api/me")).status).toBe(200);
    expect((await other.get("/api/me")).status).toBe(401);
    const reset = await db.select().from(schema.verifications).where(and(eq(schema.verifications.userId, c.id), eq(schema.verifications.kind, "password_reset")));
    expect(reset.every((r) => r.consumedAt !== null)).toBe(true);
    const n = lastEmail(c.email)!;
    expect(n.subject).toBe(EMAIL_CHANGED_SUBJECT);
    expect(n.html).not.toContain(ch.email);
    expect(n.html).toContain(`${ch.email[0]}•••@test.local`);
    expect(n.html).toContain("Il canale Email è stato scollegato");
  });

  it("un avviso che non parte non fa fallire il cambio", async () => {
    const c = await setup();
    await confirm(c.agent);
    const ch = await changeEmail(c);
    failNext.email = new Error("resend giu'");
    expect((await ch.verify()).status).toBe(200);
    expect((await userOf(c.id)).email).toBe(ch.email);
  });

  it("codice sbagliato: niente cambia", async () => {
    const c = await setup();
    await confirm(c.agent);
    const email = `${uniq()}@test.local`;
    await c.agent.post("/api/auth/email/otp/request").send({ email });
    const code = lastEmailCode(email)!;
    expect((await c.agent.post("/api/auth/email/otp/verify").send({ email, code: code === "000000" ? "111111" : "000000" })).status).toBe(400);
    expect((await userOf(c.id)).email).toBe(c.email);
    expect(await links(c.id)).toEqual(["email:active", "telegram:active", "whatsapp:active:primary"]);
  });
});
