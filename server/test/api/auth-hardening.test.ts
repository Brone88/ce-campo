/** Sicurezza prima della produzione (Trello #155): limiti agli invii, account pre-registrati, accessi falliti, MFA admin. */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTelegramLinkRequest, claimTelegramLink, confirmTelegramLink, createWhatsAppLinkRequest, completeWhatsAppLink, insertActiveLink } from "../../src/channels/linking";
import { normalizePhone } from "../../src/channels/phone";
import { requestEmailOtp, requestPhoneOtp, verifyEmailOtp, verifyPhoneOtp } from "../../src/channels/verify/otp";
import { PHONE_GLOBAL_DAILY_MAX, PHONE_NUMBER_DAILY_MAX, sendLimits } from "../../src/channels/verify/send-limits";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { totp } from "../../src/http/totp";
import { ProviderError } from "../../src/metering/providers/errors";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { failNext } from "../fakes/providers";
import { app, closeDb, createTestSession, db, lastEmail, lastEmailCode, lastEmailLink, lastPhoneCode, makeApp, sent } from "./helpers";

const { users, authMethods, verifications: v, channelLinks, channelLinkRequests, pushSubscriptions, structures } = schema;
const uniq = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const newPhone = () => `+39334${Math.floor(1000000 + Math.random() * 8999999)}`;
const MIN = 60_000;
const HOUR = 60 * MIN;
const PASSWORD = "password-di-prova";

async function newUser(p: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await db.insert(users).values({ name: "Mario Prova", email: `${uniq()}@test.local`, ...p }).returning();
  return u!;
}
const userOf = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
type Kind = "phone_otp" | "email_otp" | "password_reset";
/** Invii gia' fatti, uno per ogni eta' in millisecondi. */
const past = (userId: string, kind: Kind, target: string, ages: number[]) =>
  db.insert(v).values(
    ages.map((age) => {
      const at = new Date(Date.now() - age);
      return { userId, kind, target, createdAt: at, lastSentAt: at, consumedAt: at, expiresAt: at };
    }),
  );
const openRows = (userId: string, kind: Kind) => db.select().from(v).where(and(eq(v.userId, userId), eq(v.kind, kind), isNull(v.consumedAt)));
const expectWait = (r: { ok: boolean; reason?: string; retryAfterSeconds?: number }, seconds: number) => {
  expect(r).toMatchObject({ ok: false, reason: "cooldown" });
  expect(Math.abs(r.retryAfterSeconds! - seconds)).toBeLessThanOrEqual(5);
};

afterEach(() => vi.restoreAllMocks());
afterAll(closeDb);

describe("OTP telefono: limiti agli SMS", () => {
  it("venti richieste simultanee per numeri diversi: un solo SMS", async () => {
    const u = await newUser();
    const out = await Promise.all(Array.from({ length: 20 }, () => requestPhoneOtp(u.id, newPhone())));
    expect(out.filter((r) => r.ok)).toHaveLength(1);
    expect(sent.verifications).toHaveLength(1);
    for (const r of out) if (!r.ok) expectWait(r, 60);
  });

  it("5 invii l'ora e 10 al giorno per utente, con l'attesa giusta; un altro utente non ne risente", async () => {
    const a = await newUser();
    await past(a.id, "phone_otp", newPhone(), [50, 40, 30, 20, 10].map((m) => m * MIN));
    expectWait(await requestPhoneOtp(a.id, newPhone()), 10 * 60);
    const b = await newUser();
    await past(b.id, "phone_otp", newPhone(), [20, 18, 16, 14, 12, 10, 8, 6, 4, 2].map((h) => h * HOUR));
    expectWait(await requestPhoneOtp(b.id, newPhone()), 4 * 3600);
    expect(sent.verifications).toHaveLength(0);

    const c = await newUser();
    await past(c.id, "phone_otp", newPhone(), [50, 40, 30, 20].map((m) => m * MIN));
    const phone = newPhone();
    expect((await requestPhoneOtp(c.id, phone)).ok).toBe(true);
    expect((await verifyPhoneOtp(c.id, phone, lastPhoneCode(phone)!)).ok).toBe(true);
  });

  it("tetto globale: oltre 300 in 24 ore nessun SMS, errore nel log; gli invii rifiutati dal provider non contano", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(PHONE_GLOBAL_DAILY_MAX).toBe(300);
    const u = await newUser();
    const filler = await newUser();
    const before = sendLimits.phoneGlobalDailyMax;
    try {
      // il tetto vale solo per questo processo: gli altri file di test inviano intanto sullo stesso database
      sendLimits.phoneGlobalDailyMax = 3;
      await past(filler.id, "phone_otp", newPhone(), [2 * HOUR, 2 * HOUR, 2 * HOUR]);
      const r = await requestPhoneOtp(u.id, newPhone());
      expect(r).toMatchObject({ ok: false, reason: "cooldown" });
      expect((r as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
      expect(sent.verifications).toHaveLength(0);
      expect(error.mock.calls.flat().join(" ")).toContain("tetto globale");

      sendLimits.phoneGlobalDailyMax = 5_000;
      await past(filler.id, "phone_otp", newPhone(), Array.from({ length: 5_000 }, () => 2 * HOUR));
      await db.update(v).set({ meta: { failed: true, unsent: true } }).where(eq(v.userId, filler.id));
      expect((await requestPhoneOtp(u.id, newPhone())).ok).toBe(true);
    } finally {
      sendLimits.phoneGlobalDailyMax = before;
      await db.delete(v).where(eq(v.userId, filler.id));
    }
  });

  it("10 SMS in 24 ore verso lo stesso numero, anche da account diversi; gli altri numeri restano liberi", async () => {
    const before = sendLimits.phoneNumberDailyMax;
    sendLimits.phoneNumberDailyMax = PHONE_NUMBER_DAILY_MAX;
    try {
      const phone = newPhone();
      for (let i = 0; i < 10; i++) await past((await newUser()).id, "phone_otp", phone, [(i + 1) * HOUR]);
      const u = await newUser();
      expectWait(await requestPhoneOtp(u.id, phone), 14 * 3600);
      expect(sent.verifications).toHaveLength(0);
      expect((await requestPhoneOtp(u.id, newPhone())).ok).toBe(true);
    } finally {
      sendLimits.phoneNumberDailyMax = before;
    }
  });

  it("un account manda al massimo 4 SMS in 24 ore allo stesso numero: il titolare puo' ancora verificarlo", async () => {
    const phone = newPhone();
    const attacker = await newUser();
    await past(attacker.id, "phone_otp", phone, [8, 6, 4, 2].map((h) => h * HOUR));
    expectWait(await requestPhoneOtp(attacker.id, phone), 16 * 3600);
    expect((await requestPhoneOtp((await newUser()).id, phone)).ok).toBe(true);
  });

  it("solo prefissi ammessi: gli altri sono invalid_target prima dell'invio; normalizePhone non cambia", async () => {
    const u = await newUser();
    for (const phone of ["+447700900123", "+881612345678", "00447700900123"]) expect(await requestPhoneOtp(u.id, phone)).toEqual({ ok: false, reason: "invalid_target" });
    expect(sent.verifications).toHaveLength(0);
    expect(await db.select().from(v).where(eq(v.userId, u.id))).toHaveLength(0);
    expect(normalizePhone("+447700900123")).toBe("+447700900123");
  });

  it("invio fallito: nessun codice nuovo, il precedente resta valido, si puo' riprovare subito ma il tentativo conta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const u = await newUser();
    const first = newPhone();
    expect((await requestPhoneOtp(u.id, first)).ok).toBe(true);
    await db.update(v).set({ lastSentAt: new Date(Date.now() - 2 * MIN) }).where(eq(v.userId, u.id));
    for (let i = 0; i < 4; i++) {
      failNext.verify = new ProviderError("giu'", "telnyx_verify", true);
      expect(await requestPhoneOtp(u.id, newPhone())).toMatchObject({ ok: false, reason: "send_failed" });
    }
    expect((await openRows(u.id, "phone_otp")).map((r) => r.target)).toEqual([first]);
    expect(await requestPhoneOtp(u.id, newPhone())).toMatchObject({ ok: false, reason: "cooldown" });
    expect((await verifyPhoneOtp(u.id, first, lastPhoneCode(first)!)).ok).toBe(true);
  });
});

describe("codici email e recupero password: limiti", () => {
  it("email: 10 l'ora e 20 al giorno per utente anche cambiando indirizzo; simultanee verso lo stesso indirizzo: una sola", async () => {
    const a = await newUser();
    await past(a.id, "email_otp", "x@test.local", Array.from({ length: 10 }, (_, i) => (50 - i) * MIN));
    expectWait(await requestEmailOtp(a.id, `${uniq()}@test.local`), 10 * 60);
    const b = await newUser();
    await past(b.id, "email_otp", "x@test.local", Array.from({ length: 20 }, (_, i) => (21 - i) * HOUR));
    expectWait(await requestEmailOtp(b.id, b.email), 3 * 3600);
    expect(sent.emails).toHaveLength(0);

    const c = await newUser();
    const out = await Promise.all(Array.from({ length: 8 }, () => requestEmailOtp(c.id, c.email)));
    expect(out.filter((r) => r.ok)).toHaveLength(1);
    expect(sent.emails).toHaveLength(1);
    expect((await verifyEmailOtp(c.id, c.email, lastEmailCode(c.email)!)).ok).toBe(true);
  });

  it("email a un indirizzo non verificato: 5 al giorno per account, 10 da account diversi; il titolare verificato non e' fermato", async () => {
    const target = `${uniq()}@test.local`;
    const a = await newUser();
    await past(a.id, "email_otp", target, [10, 8, 6, 4, 2].map((h) => h * HOUR));
    expectWait(await requestEmailOtp(a.id, target), 14 * 3600);
    const b = await newUser();
    expect((await requestEmailOtp(b.id, target)).ok).toBe(true);
    await past((await newUser()).id, "email_otp", target, [9, 7, 5, 3].map((h) => h * HOUR));
    expectWait(await requestEmailOtp((await newUser()).id, target), 14 * 3600);

    const owner = await newUser({ emailVerifiedAt: new Date() });
    await past(owner.id, "email_otp", owner.email, [10, 9, 8, 7, 6, 5].map((h) => h * HOUR));
    expect((await requestEmailOtp(owner.id, owner.email)).ok).toBe(true);
  });

  it("tetto globale delle email verso indirizzi non verificati: blocca quelle, non l'email verificata del titolare", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = sendLimits.emailGlobalDailyMax;
    try {
      const u = await newUser();
      await past((await newUser()).id, "email_otp", `${uniq()}@test.local`, [HOUR]);
      sendLimits.emailGlobalDailyMax = 1;
      expect(await requestEmailOtp(u.id, u.email)).toMatchObject({ ok: false, reason: "cooldown" });
      expect(err.mock.calls.flat().join(" ")).toContain("tetto globale");
      const owner = await newUser({ emailVerifiedAt: new Date() });
      expect((await requestEmailOtp(owner.id, owner.email)).ok).toBe(true);
    } finally {
      sendLimits.emailGlobalDailyMax = before;
    }
  });

  it("password/forgot: una email ogni 60 s e 5 l'ora, sempre {ok:true}; il link gia' inviato resta valido", async () => {
    const u = await newUser();
    const forgot = () => request(app).post("/api/auth/password/forgot").send({ email: u.email });
    const out = await Promise.all(Array.from({ length: 6 }, forgot));
    for (const r of out) expect([r.status, r.body]).toEqual([200, { ok: true }]);
    expect(sent.emails).toHaveLength(1);
    const token = new URL(lastEmailLink(u.email)!).searchParams.get("token")!;
    expect((await request(app).post("/api/auth/password/reset").send({ token, password: PASSWORD })).status).toBe(200);

    const w = await newUser();
    await past(w.id, "password_reset", w.email, [50, 40, 30, 20, 10].map((m) => m * MIN));
    const r = await request(app).post("/api/auth/password/forgot").send({ email: w.email });
    expect([r.status, r.body]).toEqual([200, { ok: true }]);
    expect(lastEmail(w.email)).toBeUndefined();
  });
});

/** Account con email altrui: chi lo ha registrato ha collegato tutto il suo. */
async function hijacked(p: Partial<typeof users.$inferInsert> = {}) {
  const u = await newUser({ phoneE164: newPhone(), phoneVerifiedAt: new Date(), identityVerifiedAt: new Date(), identityMethod: "SPID", identityHash: randomUUID(), ...p });
  await insertActiveLink(db, { userId: u.id, provider: "whatsapp", externalUserId: u.phoneE164! });
  const tg = uniq();
  const { url } = await createTelegramLinkRequest(u.id);
  expect((await claimTelegramLink(new URL(url).searchParams.get("start")!, tg, "x")).ok).toBe(true);
  const { code } = await createWhatsAppLinkRequest(u.id);
  await db.insert(pushSubscriptions).values({ userId: u.id, endpoint: `https://push.test/${uniq()}`, p256dh: "x", auth: "x" });
  await createTestSession(u.id);
  return { u, code };
}
const activeLinks = async (userId: string) => (await db.select().from(channelLinks).where(and(eq(channelLinks.userId, userId), eq(channelLinks.status, "active")))).map((l) => l.provider).sort();
const pushOf = (userId: string) => db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
async function resetPassword(email: string) {
  await request(app).post("/api/auth/password/forgot").send({ email });
  const token = new URL(lastEmailLink(email)!).searchParams.get("token")!;
  expect((await request(app).post("/api/auth/password/reset").send({ token, password: PASSWORD })).status).toBe(200);
  // il prossimo invio non aspetta i 60 s
  await db.update(v).set({ lastSentAt: null }).where(eq(v.target, email));
}
async function expectDetached(userId: string) {
  expect(await pushOf(userId)).toHaveLength(0);
  expect(await userOf(userId)).toMatchObject({ phoneE164: null, phoneVerifiedAt: null, identityVerifiedAt: null, identityMethod: null, identityHash: null });
  const open = await db.select().from(channelLinkRequests).where(and(eq(channelLinkRequests.userId, userId), inArray(channelLinkRequests.status, ["pending", "claimed"])));
  expect(open).toHaveLength(0);
}

describe("account registrato con l'email di un altro", () => {
  it("il reset scollega canali, push, telefono e identita'; un reset successivo non tocca i canali del titolare", async () => {
    const { u, code } = await hijacked();
    await resetPassword(u.email);
    await expectDetached(u.id);
    expect(await activeLinks(u.id)).toEqual([]);
    expect((await userOf(u.id)).emailVerifiedAt).toBeNull(); // il reset continua a non verificare l'email
    // le richieste lasciate aperte non si completano piu'
    expect(await confirmTelegramLink(u.id)).toEqual({ ok: false, reason: "no_claim" });
    expect((await completeWhatsAppLink(code, newPhone())).ok).toBe(false);

    const phone = newPhone();
    await db.update(users).set({ phoneE164: phone, phoneVerifiedAt: new Date() }).where(eq(users.id, u.id));
    await insertActiveLink(db, { userId: u.id, provider: "telegram", externalUserId: uniq() });
    await resetPassword(u.email);
    expect(await activeLinks(u.id)).toEqual(["telegram"]);
    expect((await userOf(u.id)).phoneE164).toBe(phone);
  });

  it("il reset azzera ciò che il Joker ricorda: memoria, messaggi e stato delle chat spariscono (D76); con l'email verificata resta tutto", async () => {
    const seed = async (userId: string) => {
      const [c] = await db.insert(schema.conversations).values({ channel: "pwa", externalKey: `k-${uniq()}`, userId, role: "player", scope: { agent: { proposals: {}, pending: {}, notes: ["dato del precedente"], chatNotes: [] } } }).returning();
      await db.insert(schema.chatMessages).values({ conversationId: c!.id, role: "user", text: "il mio numero è 333" });
      await db.insert(schema.agentMemories).values({ userId, role: "player", openaiConversationId: `conv_${uniq()}` });
      return c!;
    };
    const mem = async (userId: string) => (await db.select().from(schema.agentMemories).where(eq(schema.agentMemories.userId, userId)))[0]!;
    const msgs = async (convId: string) => (await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId))).length;
    const { u } = await hijacked();
    const c = await seed(u.id);
    await resetPassword(u.email);
    // la pulizia in coda parte subito dopo il commit, senza far aspettare la risposta
    await vi.waitFor(async () => expect(await mem(u.id)).toMatchObject({ openaiConversationId: null, resetDue: false }));
    expect(await msgs(c.id)).toBe(0);
    expect((await db.select().from(schema.conversations).where(eq(schema.conversations.id, c.id)))[0]!.scope).toBeNull();
    const { u: owner } = await hijacked({ emailVerifiedAt: new Date() });
    const oc = await seed(owner.id);
    await resetPassword(owner.email);
    expect((await mem(owner.id)).resetDue).toBe(false);
    expect(await msgs(oc.id)).toBe(1);
  });

  it("Google non attestato messo da chi ha registrato l'account: il reset lo toglie; con l'email verificata resta", async () => {
    const google = (userId: string) => db.select().from(authMethods).where(and(eq(authMethods.userId, userId), eq(authMethods.type, "google")));
    const { u } = await hijacked();
    await db.insert(authMethods).values({ userId: u.id, type: "google", googleSub: uniq(), label: "Google" });
    await resetPassword(u.email);
    expect(await google(u.id)).toHaveLength(0);
    const { u: owner } = await hijacked({ emailVerifiedAt: new Date() });
    await db.insert(authMethods).values({ userId: owner.id, type: "google", googleSub: uniq(), label: "Google" });
    await resetPassword(owner.email);
    expect(await google(owner.id)).toHaveLength(1);
  });

  it("email gia' verificata: il reset non scollega nulla", async () => {
    const { u } = await hijacked({ emailVerifiedAt: new Date() });
    await resetPassword(u.email);
    expect(await activeLinks(u.id)).toEqual(["whatsapp"]);
    expect(await pushOf(u.id)).toHaveLength(1);
    expect((await userOf(u.id)).phoneE164).toBe(u.phoneE164);
  });

  it("gestore: la struttura resta sua, attiva e con il telefono di contatto", async () => {
    const { u } = await hijacked({ role: "gestore" });
    const [st] = await db.insert(structures).values({ name: `S ${uniq()}`, street: "Via Prova", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5, status: "active", managerUserId: u.id, contactPhoneE164: u.phoneE164 }).returning();
    try {
      await resetPassword(u.email);
      await expectDetached(u.id);
      const [after] = await db.select().from(structures).where(eq(structures.id, st!.id));
      expect(after).toMatchObject({ status: "active", managerUserId: u.id, contactPhoneE164: u.phoneE164 });
    } finally {
      await db.delete(structures).where(eq(structures.id, st!.id));
    }
  });

  it("primo accesso Google: stessa pulizia, resta solo il canale email del titolare", async () => {
    const { u } = await hijacked({ email: `${uniq()}@gmail.com` });
    env.GOOGLE_OAUTH_CLIENT_ID = "test-client-id";
    env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";
    const realFetch = globalThis.fetch;
    try {
      const agent = request.agent(app);
      const start = await agent.get("/api/auth/google/start");
      const state = new URL(start.headers.location!).searchParams.get("state")!;
      const claims = { iss: "https://accounts.google.com", aud: "test-client-id", exp: Math.floor(Date.now() / 1000) + 600, nonce: createHash("sha256").update(state).digest("hex").slice(0, 32), sub: uniq(), email: u.email, email_verified: true };
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
        String(input).startsWith("https://oauth2.googleapis.com/token")
          ? new Response(JSON.stringify({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x` }), { status: 200 })
          : realFetch(input, init),
      );
      await agent.get(`/api/auth/google/callback?code=x&state=${state}`);
      expect((await agent.get("/api/me")).body.user.id).toBe(u.id);
      expect(await db.select().from(authMethods).where(and(eq(authMethods.userId, u.id), eq(authMethods.type, "google")))).toHaveLength(1);
    } finally {
      env.GOOGLE_OAUTH_CLIENT_ID = undefined;
      env.GOOGLE_OAUTH_CLIENT_SECRET = undefined;
    }
    await expectDetached(u.id);
    expect(await activeLinks(u.id)).toEqual(["email"]);
    expect((await userOf(u.id)).emailVerifiedAt).not.toBeNull();
  });
});

describe("login: errori per email", () => {
  it("10 errori bloccano quell'email, non le altre; i successi non contano; il recupero password sblocca", async () => {
    const limited = makeApp({ rateLimit: true });
    const login = (email: string, password: string) => request(limited).post("/api/auth/login").send({ email, password });
    const reg = async () => {
      const email = `${uniq()}@test.local`;
      const r = await request(app).post("/api/auth/register").send({ firstName: "Mario", lastName: "Prova", email, password: PASSWORD, terms: true });
      expect(r.status).toBe(201);
      return email;
    };
    const [a, b] = [await reg(), await reg()];
    expect((await login(a, PASSWORD)).status).toBe(200);
    expect((await login(a, PASSWORD)).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await login(i % 2 ? a.toUpperCase() : ` ${a}`, "sbagliata-123")).status).toBe(401);
    const blocked = await login(a, PASSWORD);
    expect([blocked.status, blocked.body]).toEqual([429, { error: "rate_limited" }]);
    expect((await login(b, PASSWORD)).status).toBe(200);

    await request(limited).post("/api/auth/password/forgot").send({ email: a });
    const token = new URL(lastEmailLink(a)!).searchParams.get("token")!;
    expect((await request(limited).post("/api/auth/password/reset").send({ token, password: "nuova-password-1" })).status).toBe(200);
    expect((await login(a, "nuova-password-1")).status).toBe(200);
  });
});

describe("admin: secondo fattore", () => {
  beforeEach(() => resetAdminLockouts());
  const trusting = makeApp({});
  trusting.set("trust proxy", true);
  let ip = 0;
  const login = async () => (await request(trusting).post("/admin/api/auth/login").set("X-Forwarded-For", `10.9.0.${++ip}`).send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })).body.mfaToken as string;
  const mfa = (mfaToken: string, code: string) => request(trusting).post("/admin/api/auth/mfa").set("X-Forwarded-For", `10.9.1.${++ip}`).send({ mfaToken, code });
  const good = () => totp(env.ADMIN_TOTP_SECRET!);
  const wrong = () => {
    const near = [-30_000, 0, 30_000, 60_000].map((d) => totp(env.ADMIN_TOTP_SECRET!, Date.now() + d));
    return ["000000", "111111", "222222", "333333", "444444"].find((c) => !near.includes(c))!;
  };

  it("10 codici errati da IP diversi, anche insieme: poi anche il codice giusto e' rifiutato, fino a fine finestra", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const token = await login();
    const out = await Promise.all(Array.from({ length: 15 }, () => mfa(token, wrong())));
    expect(out.filter((r) => r.status === 401)).toHaveLength(10);
    expect(out.filter((r) => r.status === 429)).toHaveLength(5);
    const locked = await mfa(token, good());
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe("locked");
    const { idempotencyKeys: k } = schema;
    const [row] = (await db.select().from(k).where(eq(k.scope, "admin_mfa"))).filter((r) => (r.response as { fails?: number[] }).fails?.length === 10);
    await db.update(k).set({ response: { fails: (row!.response as { fails: number[] }).fails.map((t) => t - 16 * MIN) } }).where(eq(k.key, row!.key));
    expect((await mfa(token, good())).status).toBe(200);
  });

  it("un codice accettato non vale due volte, nemmeno in parallelo", async () => {
    const token = await login();
    const code = good();
    const out = await Promise.all([mfa(token, code), mfa(token, code), mfa(token, code)]);
    expect(out.map((r) => r.status).sort()).toEqual([200, 401, 401]);
    const again = await mfa(await login(), code);
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe("invalid_code");
    // il passo successivo funziona
    expect((await mfa(await login(), totp(env.ADMIN_TOTP_SECRET!, Date.now() + 30_000))).status).toBe(200);
  });
});
