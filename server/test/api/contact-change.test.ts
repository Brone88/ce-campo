/** Cambio di telefono e email (Trello #151): conferma d'identita', scollegamento dei canali legati, avvisi. */
import { readFileSync } from "node:fs";
import { hash } from "@node-rs/argon2";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import request from "supertest";
import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import * as notice from "../../src/channels/verify/change-notice";
import { schema } from "../../src/db/client";
import { EMAIL_CHANGED_SUBJECT, PHONE_CHANGED_SUBJECT } from "../../src/channels/verify/change-notice";
import { failNext } from "../fakes/providers";
import { app, closeDb, db, lastEmail, lastEmailCode, lastPhoneCode, makeApp, sent } from "./helpers";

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
const emailLink = async (userId: string) =>
  (await db.select().from(schema.channelLinks).where(and(eq(schema.channelLinks.userId, userId), eq(schema.channelLinks.provider, "email"), eq(schema.channelLinks.status, "active"))))[0]!;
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
  it("il canale Email passa al nuovo indirizzo, chiude le altre sessioni, invalida il link di recupero; avviso al vecchio indirizzo", async () => {
    const c = await setup();
    const other = await c.login();
    await request(app).post("/api/auth/password/forgot").send({ email: c.email });
    await confirm(c.agent);
    sent.emails.length = 0;
    const ch = await changeEmail(c);
    expect((await ch.verify()).status).toBe(200);
    expect((await userOf(c.id)).email).toBe(ch.email);
    expect(await links(c.id)).toEqual(["email:active", "telegram:active", "whatsapp:active:primary"]);
    expect(await emailLink(c.id)).toMatchObject({ externalUserId: ch.email, chatId: ch.email });
    expect((await c.agent.get("/api/me")).status).toBe(200);
    expect((await other.get("/api/me")).status).toBe(401);
    const reset = await db.select().from(schema.verifications).where(and(eq(schema.verifications.userId, c.id), eq(schema.verifications.kind, "password_reset")));
    expect(reset.every((r) => r.consumedAt !== null)).toBe(true);
    const n = lastEmail(c.email)!;
    expect(n.subject).toBe(EMAIL_CHANGED_SUBJECT);
    expect(n.html).not.toContain(ch.email);
    expect(n.html).toContain(`${ch.email[0]}•••@test.local`);
  });

  it("il principale resta tale: se e' l'email, segue il nuovo indirizzo", async () => {
    const c = await setup();
    await db.update(schema.channelLinks).set({ isPrimary: false }).where(and(eq(schema.channelLinks.userId, c.id), eq(schema.channelLinks.provider, "whatsapp")));
    await db.update(schema.channelLinks).set({ isPrimary: true }).where(and(eq(schema.channelLinks.userId, c.id), eq(schema.channelLinks.provider, "email")));
    const before = await emailLink(c.id);
    await confirm(c.agent);
    const ch = await changeEmail(c);
    expect((await ch.verify()).status).toBe(200);
    const after = await emailLink(c.id);
    expect(after).toMatchObject({ id: before.id, externalUserId: ch.email, isPrimary: true });
    expect(after.linkedAt).toEqual(before.linkedAt);
  });

  it("con il canale Email scollegato il cambio non lo ricollega", async () => {
    const c = await setup();
    await db.update(schema.channelLinks).set({ status: "revoked" }).where(and(eq(schema.channelLinks.userId, c.id), eq(schema.channelLinks.provider, "email")));
    await confirm(c.agent);
    const ch = await changeEmail(c);
    expect((await ch.verify()).status).toBe(200);
    expect(await links(c.id)).toEqual(["email:revoked", "telegram:active", "whatsapp:active:primary"]);
  });

  it("nuovo indirizzo gia' canale di un altro utente: 409 alla richiesta, nessun codice inviato", async () => {
    const c = await setup();
    const other = await setup();
    const ghost = `${uniq()}@test.local`;
    await db.update(schema.channelLinks).set({ externalUserId: ghost, chatId: ghost }).where(and(eq(schema.channelLinks.userId, other.id), eq(schema.channelLinks.provider, "email")));
    await confirm(c.agent);
    const r = await c.agent.post("/api/auth/email/otp/request").send({ email: ghost });
    expect([r.status, r.body.error]).toEqual([409, "email_in_use"]);
    expect(lastEmail(ghost)).toBeUndefined();
  });

  it("indirizzo diventato canale di un altro utente dopo la richiesta: 409 alla verifica, niente cambia (anche alla prima verifica)", async () => {
    for (const verified of [true, false]) {
      const c = await setup();
      const other = await setup();
      if (!verified) await db.update(schema.users).set({ emailVerifiedAt: null }).where(eq(schema.users.id, c.id));
      const before = await links(c.id);
      await confirm(c.agent);
      const ch = await changeEmail(c);
      await db.update(schema.channelLinks).set({ externalUserId: ch.email, chatId: ch.email }).where(and(eq(schema.channelLinks.userId, other.id), eq(schema.channelLinks.provider, "email")));
      const r = await ch.verify();
      expect([r.status, r.body.error]).toEqual([409, "email_in_use"]);
      const u = await userOf(c.id);
      expect(u.email).toBe(c.email);
      expect(u.emailVerifiedAt !== null).toBe(verified);
      expect(await links(c.id)).toEqual(before);
      expect((await emailLink(c.id)).externalUserId).toBe(c.email);
    }
  });

  it("prima verifica: collega il canale, non principale (anche con un indirizzo diverso)", async () => {
    for (const different of [false, true]) {
      const c = await setup();
      await db.delete(schema.channelLinks).where(and(eq(schema.channelLinks.userId, c.id), eq(schema.channelLinks.provider, "email")));
      await db.update(schema.users).set({ emailVerifiedAt: null }).where(eq(schema.users.id, c.id));
      await confirm(c.agent);
      const ch = await changeEmail(c, different ? undefined : c.email);
      expect((await ch.verify()).status).toBe(200);
      expect(await links(c.id)).toEqual(["email:active", "telegram:active", "whatsapp:active:primary"]);
      expect(await emailLink(c.id)).toMatchObject({ externalUserId: ch.email, isPrimary: false });
    }
  });

  it("prima verifica dell'indirizzo di registrazione, gia' canale di un altro utente: riesce, senza canale", async () => {
    const c = await setup();
    const other = await setup();
    await db.delete(schema.channelLinks).where(and(eq(schema.channelLinks.userId, c.id), eq(schema.channelLinks.provider, "email")));
    await db.update(schema.users).set({ emailVerifiedAt: null }).where(eq(schema.users.id, c.id));
    await db.update(schema.channelLinks).set({ externalUserId: c.email, chatId: c.email }).where(and(eq(schema.channelLinks.userId, other.id), eq(schema.channelLinks.provider, "email")));
    const ch = await changeEmail(c, c.email);
    expect((await ch.verify()).status).toBe(200);
    expect((await userOf(c.id)).emailVerifiedAt).not.toBeNull();
    expect(await links(c.id)).toEqual(["telegram:active", "whatsapp:active:primary"]);
  });

  it("riverifica dello stesso indirizzo: nessun effetto sui canali", async () => {
    const c = await setup();
    await db.update(schema.channelLinks).set({ status: "revoked" }).where(and(eq(schema.channelLinks.userId, c.id), eq(schema.channelLinks.provider, "email")));
    await confirm(c.agent);
    const ch = await changeEmail(c, c.email);
    expect((await ch.verify()).status).toBe(200);
    expect(await links(c.id)).toEqual(["email:revoked", "telegram:active", "whatsapp:active:primary"]);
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

describe("limite sulla password di conferma", () => {
  it("5 errate: 400, la sesta 429; un altro utente dallo stesso IP non e' bloccato", async () => {
    const limited = makeApp({ rateLimit: true });
    const a = await setup();
    const b = await setup();
    const login = async (c: Ctx) => {
      const agent = request.agent(limited);
      expect((await agent.post("/api/auth/login").send({ email: c.email, password: PASSWORD })).status).toBe(200);
      return agent;
    };
    const ag = await login(a);
    const bg = await login(b);
    for (let i = 0; i < 5; i++) expect((await ag.post("/api/auth/reauth/password").send({ password: "sbagliata-123" })).status).toBe(400);
    const sixth = await ag.post("/api/auth/reauth/password").send({ password: "sbagliata-123" });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toBe("rate_limited");
    expect((await bg.post("/api/auth/reauth/password").send({ password: PASSWORD })).status).toBe(200);
  });
});

describe("richieste e verifiche dell'OTP del telefono", () => {
  const openRows = (userId: string) =>
    db.select().from(schema.verifications).where(and(eq(schema.verifications.userId, userId), eq(schema.verifications.kind, "phone_otp"), isNull(schema.verifications.consumedAt)));

  it("richieste simultanee per due numeri: parte un solo SMS, l'altra attende (#155)", async () => {
    const c = await setup();
    await db.update(schema.users).set({ phoneE164: null, phoneVerifiedAt: null }).where(eq(schema.users.id, c.id));
    const a = newPhone();
    const b = newPhone();
    const out = await Promise.all([a, b].map((phone) => c.agent.post("/api/auth/phone/otp/request").send({ phone })));
    expect(out.map((r) => r.status).sort()).toEqual([200, 429]);
    expect(sent.verifications.filter((x) => x.phone === a || x.phone === b)).toHaveLength(1);
    const open = await openRows(c.id);
    expect(open).toHaveLength(1);
    const [keep, lost] = open[0]!.target === a ? [a, b] : [b, a];
    expect((await c.agent.post("/api/auth/phone/otp/verify").send({ phone: lost, code: "123456" })).status).toBe(404);
    expect((await c.agent.post("/api/auth/phone/otp/verify").send({ phone: keep, code: lastPhoneCode(keep) })).status).toBe(200);
    expect((await userOf(c.id)).phoneE164).toBe(keep);
  });

  it("codice senza conferma registrata (riga riaperta senza changeConfirmed): 403 reauth_required, numero invariato", async () => {
    const c = await setup();
    await confirm(c.agent);
    const ch = await changePhone(c);
    await db.update(schema.verifications).set({ meta: { providerRef: "x" } }).where(and(eq(schema.verifications.userId, c.id), eq(schema.verifications.kind, "phone_otp"), isNull(schema.verifications.consumedAt)));
    const r = await ch.verify();
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("reauth_required");
    expect((await userOf(c.id)).phoneE164).toBe(c.phone);
    expect(await links(c.id)).toEqual(["email:active", "telegram:active", "whatsapp:active:primary"]);
  });

  it("conferma scaduta fra richiesta e verifica: il cambio riesce (la conferma vale alla richiesta)", async () => {
    const c = await setup();
    await confirm(c.agent);
    const ch = await changePhone(c);
    await db.update(schema.sessions).set({ reauthAt: new Date(Date.now() - 30 * 60_000) }).where(eq(schema.sessions.userId, c.id));
    expect((await ch.verify()).status).toBe(200);
    expect((await userOf(c.id)).phoneE164).toBe(ch.phone);
  });

  it("gestore con struttura che verifica da /api/auth/phone/otp/verify: aggiorna il contatto di tutte le strutture", async () => {
    const g = await setup("gestore");
    const [st] = await db.insert(schema.structures).values({ name: `Campo ${uniq()}`, status: "draft", managerUserId: g.id, contactPhoneE164: g.phone }).returning();
    await confirm(g.agent);
    const ch = await changePhone(g, "/api/auth/phone");
    expect((await ch.verify()).status).toBe(200);
    const [after] = await db.select().from(schema.structures).where(eq(schema.structures.id, st!.id));
    expect(after!.contactPhoneE164).toBe(ch.phone);
  });

  it("un errore nell'avviso dopo la verifica non la fa fallire", async () => {
    const c = await setup();
    await confirm(c.agent);
    const ch = await changePhone(c);
    const spy = vi.spyOn(notice, "notifyContactChange").mockRejectedValue(new Error("giu'"));
    try {
      expect((await ch.verify()).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect((await userOf(c.id)).phoneE164).toBe(ch.phone);
  });

  it("l'operazione dell'avviso ha il ruolo vero del gestore", async () => {
    const g = await setup("gestore");
    await confirm(g.agent);
    const ch = await changePhone(g, "/api/gestore/phone");
    expect((await ch.verify()).status).toBe(200);
    const ops = await db.select().from(schema.operations).where(eq(schema.operations.userId, g.id));
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.every((o) => o.actorRole === "gestore")).toBe(true);
  });
});

describe("conferma d'identita' con Google", () => {
  const CLIENT_ID = "test-client-id";
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const realFetch = globalThis.fetch;
  const webUrl = (path: string) => `${env.WEB_BASE_URL.replace(/\/$/, "")}${path}`;
  beforeEach(() => {
    env.GOOGLE_OAUTH_CLIENT_ID = CLIENT_ID;
    env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";
  });
  afterEach(() => {
    env.GOOGLE_OAUTH_CLIENT_ID = undefined;
    env.GOOGLE_OAUTH_CLIENT_SECRET = undefined;
    vi.restoreAllMocks();
  });

  /** start?reauth=1 + callback con un id_token che porta `claims`. */
  async function reauthVia(c: Ctx, claims: Record<string, unknown>) {
    const start = await c.agent.get("/api/auth/google/start?reauth=1");
    expect(start.status).toBe(302);
    const state = new URL(start.headers.location!).searchParams.get("state")!;
    const payload = { iss: "https://accounts.google.com", aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, nonce: createHash("sha256").update(state).digest("hex").slice(0, 32), ...claims };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
      String(input).startsWith("https://oauth2.googleapis.com/token")
        ? new Response(JSON.stringify({ id_token: `${b64({ alg: "none" })}.${b64(payload)}.sig` }), { status: 200 })
        : realFetch(input, init),
    );
    return { state, res: await c.agent.get(`/api/auth/google/callback?code=x&state=${state}`) };
  }
  const reauthAt = async (id: string) => (await db.select().from(schema.sessions).where(eq(schema.sessions.userId, id)))[0]!.reauthAt;
  /** Solo gli utenti del test: il DB è condiviso con gli altri file. */
  const counts = async (ids: string[]) => ({
    methods: (await db.select().from(schema.authMethods).where(inArray(schema.authMethods.userId, ids))).length,
    sessions: (await db.select().from(schema.sessions).where(inArray(schema.sessions.userId, ids))).length,
  });

  it("stesso sub: conferma registrata e ?conferma=ok (gestore: pagina sicurezza)", async () => {
    const c = await setup();
    const sub = `g${uniq()}`;
    await db.insert(schema.authMethods).values({ userId: c.id, type: "google", googleSub: sub });
    expect(await reauthAt(c.id)).toBeNull();
    const { res } = await reauthVia(c, { sub });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(webUrl("/account/verifiche?conferma=ok"));
    expect(await reauthAt(c.id)).not.toBeNull();

    const g = await setup("gestore");
    const gsub = `g${uniq()}`;
    await db.insert(schema.authMethods).values({ userId: g.id, type: "google", googleSub: gsub });
    expect((await reauthVia(g, { sub: gsub })).res.headers.location).toBe(webUrl("/gestore/account/sicurezza?conferma=ok"));
  });

  it("sub di un altro utente o sconosciuto: ?conferma=altro-account, niente di nuovo", async () => {
    const c = await setup();
    const o = await setup();
    const osub = `g${uniq()}`;
    await db.insert(schema.authMethods).values({ userId: o.id, type: "google", googleSub: osub });
    const before = await counts([c.id, o.id]);
    const unknownSub = `g${uniq()}`;
    const email = `${uniq()}@gmail.com`;
    for (const sub of [osub, unknownSub]) {
      const { res } = await reauthVia(c, { sub, email, email_verified: true });
      expect(res.headers.location).toBe(webUrl("/account/verifiche?conferma=altro-account"));
    }
    expect(await reauthAt(c.id)).toBeNull();
    expect(await counts([c.id, o.id])).toEqual(before);
    expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);
    expect(await db.select().from(schema.authMethods).where(eq(schema.authMethods.googleSub, unknownSub))).toHaveLength(0);
  });

  it("claims non validi o token rifiutato: ?conferma=errore", async () => {
    const c = await setup();
    const { res } = await reauthVia(c, { sub: `g${uniq()}`, aud: "altro" });
    expect(res.headers.location).toBe(webUrl("/account/verifiche?conferma=errore"));
    expect(await reauthAt(c.id)).toBeNull();
  });

  it("consenso negato (access_denied, state corretto): errore sulla pagina di sicurezza; state diverso: /accedi?error=google_state", async () => {
    const c = await setup();
    const start = await c.agent.get("/api/auth/google/start?reauth=1");
    const state = new URL(start.headers.location!).searchParams.get("state")!;
    const denied = await c.agent.get(`/api/auth/google/callback?error=access_denied&state=${state}`);
    expect(denied.headers.location).toBe(webUrl("/account/verifiche?conferma=errore"));
    await c.agent.get("/api/auth/google/start?reauth=1");
    const bad = await c.agent.get("/api/auth/google/callback?error=access_denied&state=altro");
    expect(bad.headers.location).toBe(webUrl("/accedi?error=google_state"));
  });

  it("start senza sessione: /accedi; callback senza sessione: /accedi", async () => {
    const anon = request.agent(app);
    const start = await anon.get("/api/auth/google/start?reauth=1");
    expect(start.status).toBe(302);
    expect(start.headers.location).toBe(webUrl("/accedi"));
    const c = await setup();
    const { state } = await reauthVia(c, { sub: "x" });
    // callback con cookie di stato reauth ma senza sessione
    const c2 = await setup();
    const s2 = await c2.agent.get("/api/auth/google/start?reauth=1");
    const st2 = new URL(s2.headers.location!).searchParams.get("state")!;
    const cookie = String(s2.headers["set-cookie"]).split(";")[0]!;
    const res = await request(app).get(`/api/auth/google/callback?error=access_denied&state=${st2}`).set("Cookie", cookie);
    expect(res.headers.location).toBe(webUrl("/accedi"));
    expect(state).toBeTruthy();
  });
});

describe("collegamento a mano del canale email", () => {
  for (const role of ["player", "gestore"] as const) {
    it(`${role}: senza altri canali collega l'email ma non la rende principale`, async () => {
      const c = await setup(role);
      await db.delete(schema.channelLinks).where(eq(schema.channelLinks.userId, c.id));
      expect((await c.agent.post("/api/me/channels/email/link")).status).toBe(201);
      expect(await links(c.id)).toEqual(["email:active"]);
      // ripetuto: nessun doppione
      expect((await c.agent.post("/api/me/channels/email/link")).status).toBe(201);
      expect(await links(c.id)).toEqual(["email:active"]);
    });
  }

  it("indirizzo gia' canale attivo di un altro utente: 409 email_in_use, anche scegliendolo come principale", async () => {
    const c = await setup();
    const other = await setup();
    await db.delete(schema.channelLinks).where(eq(schema.channelLinks.userId, c.id));
    await db.update(schema.channelLinks).set({ externalUserId: c.email, chatId: c.email }).where(and(eq(schema.channelLinks.userId, other.id), eq(schema.channelLinks.provider, "email")));
    const link = await c.agent.post("/api/me/channels/email/link");
    expect([link.status, link.body.error]).toEqual([409, "email_in_use"]);
    const primary = await c.agent.put("/api/me/channels/primary").send({ provider: "email" });
    expect([primary.status, primary.body.error]).toEqual([409, "email_in_use"]);
    expect(await links(c.id)).toEqual([]);
  });
});

describe("migrazione 0044: canale email per chi ha l'email verificata", () => {
  const sqlText = readFileSync(new URL("../../src/db/migrations/0044_email_channel_backfill.sql", import.meta.url), "utf8");
  class Rollback extends Error {}

  it("collega i verificati senza link, salta scollegati, gia' collegati, non verificati e indirizzi occupati", async () => {
    const mk = async (verified: boolean) => {
      const email = `${uniq()}@test.local`;
      const [u] = await db.insert(schema.users).values({ role: "player", name: "M", email, emailVerifiedAt: verified ? new Date() : null }).returning();
      return { id: u!.id, email };
    };
    const incluso = await mk(true);
    const nonVerificato = await mk(false);
    const giaCollegato = await mk(true);
    const scollegato = await mk(true);
    const occupato = await mk(true);
    const vecchioIndirizzo = await mk(true); // link revocato con un altro indirizzo: va collegato
    const altro = await mk(true);
    await db.insert(schema.channelLinks).values([
      { userId: giaCollegato.id, provider: "email", externalUserId: giaCollegato.email, chatId: giaCollegato.email, isPrimary: true },
      { userId: scollegato.id, provider: "email", status: "revoked", externalUserId: scollegato.email, chatId: scollegato.email },
      { userId: altro.id, provider: "email", externalUserId: occupato.email, chatId: occupato.email },
      { userId: vecchioIndirizzo.id, provider: "email", status: "revoked", externalUserId: `${uniq()}@test.local`, chatId: "x" },
    ]);
    const ids = [incluso, nonVerificato, giaCollegato, scollegato, occupato, vecchioIndirizzo].map((x) => x.id);
    let rows: (typeof schema.channelLinks.$inferSelect)[] = [];
    await db
      .transaction(async (tx) => {
        for (const stmt of sqlText.split("--> statement-breakpoint")) await tx.execute(sql.raw(stmt));
        rows = await tx.select().from(schema.channelLinks).where(and(inArray(schema.channelLinks.userId, ids), eq(schema.channelLinks.provider, "email"), eq(schema.channelLinks.status, "active")));
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    const by = (id: string) => rows.filter((r) => r.userId === id);
    expect(by(incluso.id)).toMatchObject([{ externalUserId: incluso.email, chatId: incluso.email, isPrimary: false }]);
    expect(by(vecchioIndirizzo.id)).toHaveLength(1);
    expect(by(giaCollegato.id)).toHaveLength(1);
    expect(by(giaCollegato.id)[0]!.isPrimary).toBe(true);
    expect(by(nonVerificato.id)).toHaveLength(0);
    expect(by(scollegato.id)).toHaveLength(0);
    expect(by(occupato.id)).toHaveLength(0);
  });
});
