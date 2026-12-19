import { and, eq } from "drizzle-orm";
import request from "supertest";
import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { setMaintenance } from "../../src/domain/maintenance";
import { failNext } from "../fakes/providers";
import { ProviderError } from "../../src/metering/providers/errors";
import { app, closeDb, db, lastEmail, lastEmailCode, lastEmailLink, lastPhoneCode } from "./helpers";

const uniq = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
afterAll(closeDb);

const emailLinks = async (userId: string) =>
  db.select().from(schema.channelLinks).where(and(eq(schema.channelLinks.userId, userId), eq(schema.channelLinks.provider, "email"), eq(schema.channelLinks.status, "active")));

const body = (email: string) => ({ firstName: "Mario", lastName: "Prova", email, password: "password-di-prova", terms: true });

describe("auth: register / login / me / logout", () => {
  it("register without a last name (or with the old single name) is a 400", async () => {
    const email = `${uniq()}@test.local`;
    const { lastName: _l, ...noLast } = body(email);
    expect((await request(app).post("/api/auth/register").send(noLast)).status).toBe(400);
    const { firstName: _f, lastName: _l2, ...rest } = body(email);
    expect((await request(app).post("/api/auth/register").send({ ...rest, name: "Mario Prova" })).status).toBe(400);
  });

  it("register creates a player with a session cookie; /api/me reports the verification flags", async () => {
    const email = `${uniq()}@test.local`;
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send(body(email));
    expect(reg.status).toBe(201);
    expect(reg.headers["set-cookie"]?.[0]).toMatch(/cc_session=.*HttpOnly/i);
    expect(reg.headers["set-cookie"]?.[0]).toMatch(/SameSite=Lax/i);
    expect(reg.body.user).toMatchObject({ email, role: "player", name: "Mario Prova", firstName: "Mario", lastName: "Prova" });
    const [stored] = await db.select().from(schema.users).where(eq(schema.users.email, email));
    expect(stored).toMatchObject({ name: "Mario Prova", firstName: "Mario", lastName: "Prova" });

    const me = await agent.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      verification: { email: false, phone: false, identity: false },
      canBook: false,
      missing: ["email", "phone", "identity"],
      primaryChannel: "pwa",
      structures: [],
      tutorialHidden: false,
    });
    // Tutorial (Trello #64): la spunta si salva e si toglie
    expect((await agent.put("/api/me/tutorial").send({ hidden: true })).body).toEqual({ ok: true });
    expect((await agent.get("/api/me")).body.tutorialHidden).toBe(true);
    expect((await agent.put("/api/me/tutorial").send({ hidden: false })).status).toBe(200);
    expect((await agent.get("/api/me")).body.tutorialHidden).toBe(false);
    expect((await agent.put("/api/me/tutorial").send({ hidden: "si" })).status).toBe(400);
    // il cookie e opaco: in DB c'e solo l'hash
    const token = /cc_session=([^;]+)/.exec(reg.headers["set-cookie"]![0]!)![1]!;
    const rows = await db.select().from(schema.sessions).where(eq(schema.sessions.userId, reg.body.user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).not.toBe(token);
  });

  it("rejects missing consent, duplicate emails, weak passwords", async () => {
    const email = `${uniq()}@test.local`;
    expect((await request(app).post("/api/auth/register").send({ ...body(email), terms: false })).status).toBe(400);
    expect((await request(app).post("/api/auth/register").send({ ...body(email), password: "short" })).status).toBe(400);
    expect((await request(app).post("/api/auth/register").send(body(email))).status).toBe(201);
    expect((await request(app).post("/api/auth/register").send(body(email))).status).toBe(409);
  });

  it("login: generic error for unknown email and wrong password; logout ends the session", async () => {
    const email = `${uniq()}@test.local`;
    await request(app).post("/api/auth/register").send(body(email));
    const bad = await request(app).post("/api/auth/login").send({ email, password: "sbagliata-123" });
    const unknown = await request(app).post("/api/auth/login").send({ email: `x${email}`, password: "sbagliata-123" });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(bad.body).toEqual(unknown.body);

    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ email: email.toUpperCase(), password: "password-di-prova" })).status).toBe(200);
    expect((await agent.get("/api/me")).status).toBe(200);
    expect((await agent.post("/api/auth/logout")).status).toBe(200);
    expect((await agent.get("/api/me")).status).toBe(401);
  });

  it("anonymous requests get 401", async () => {
    expect((await request(app).get("/api/me")).status).toBe(401);
    expect((await request(app).get("/api/catalog")).status).toBe(401);
    expect((await request(app).get("/api/events")).status).toBe(401);
    expect((await request(app).get("/api/gestore/calendar")).status).toBe(401);
  });

  it("CSRF: a cookie session with a foreign Origin cannot mutate; the web origin can", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/register").send(body(`${uniq()}@test.local`));
    const evil = await agent.put("/api/me/prefs").set("Origin", "https://evil.example").send({});
    expect(evil.status).toBe(403);
    expect(evil.body.error).toBe("csrf_origin_not_allowed");
    expect((await agent.put("/api/me/prefs").set("Sec-Fetch-Site", "cross-site").send({})).status).toBe(403);
    const prefs = { orderedStructureIds: [], excludedStructureIds: [], automaticBookingDefault: false, footballType: null, radiusKm: 10, environment: null, maxPriceCents: null, home: null };
    expect((await agent.put("/api/me/prefs").set("Origin", "http://localhost:5173").send(prefs)).status).toBe(200);
    // le GET non sono soggette
    expect((await agent.get("/api/me").set("Origin", "https://evil.example")).status).toBe(200);
  });
});

describe("auth: OTP verification", () => {
  it("email OTP: the emailed code verifies the email; wrong code does not", async () => {
    const agent = request.agent(app);
    const email = `${uniq()}@test.local`;
    await agent.post("/api/auth/register").send(body(email));

    const req1 = await agent.post("/api/auth/email/otp/request").send({});
    expect(req1.status).toBe(200);
    expect(req1.body.simulated).toBeUndefined();
    const code = lastEmailCode(email)!;

    // 60 s di attesa tra due invii
    expect((await agent.post("/api/auth/email/otp/request").send({})).status).toBe(429);
    expect((await agent.post("/api/auth/email/otp/verify").send({ code: code === "000000" ? "111111" : "000000" })).status).toBe(400);
    expect((await agent.post("/api/auth/email/otp/verify").send({ code })).status).toBe(200);
    expect((await agent.get("/api/me")).body.verification.email).toBe(true);
    // monouso
    expect((await agent.post("/api/auth/email/otp/verify").send({ code })).status).toBe(404);
  });

  it("phone OTP: verified phone reaches /api/me; the same number is refused on another account", async () => {
    const phone = `+39320${Math.floor(1000000 + Math.random() * 8999999)}`;
    const a = request.agent(app);
    const ra = await a.post("/api/auth/register").send(body(`${uniq()}@test.local`));
    expect((await a.post("/api/auth/phone/otp/request").send({ phone })).status).toBe(200);
    const code = lastPhoneCode(phone)!;
    expect((await a.post("/api/auth/phone/otp/verify").send({ phone, code })).status).toBe(200);
    expect((await a.get("/api/me")).body).toMatchObject({ verification: { phone: true }, user: { phone } });

    const b = request.agent(app);
    await b.post("/api/auth/register").send(body(`${uniq()}@test.local`));
    expect((await b.post("/api/auth/phone/otp/request").send({ phone })).status).toBe(409);
    expect((await b.post("/api/auth/phone/otp/request").send({ phone: "abc" })).status).toBe(400);
  });
});

describe("auth: phone OTP provider failures", () => {
  it("a technical provider error answers 502 send_failed and does not consume an attempt; a wrong code still does", async () => {
    const phone = `+39321${Math.floor(1000000 + Math.random() * 8999999)}`;
    const a = request.agent(app);
    await a.post("/api/auth/register").send(body(`${uniq()}@test.local`));
    expect((await a.post("/api/auth/phone/otp/request").send({ phone })).status).toBe(200);
    const code = lastPhoneCode(phone)!;
    const wrong = code === "000000" ? "111111" : "000000";
    const attempts = async () => (await db.select({ n: schema.verifications.attempts }).from(schema.verifications).where(eq(schema.verifications.target, phone)))[0]!.n;

    failNext.verify_check = new ProviderError("down", "telnyx_verify", true);
    const down = await a.post("/api/auth/phone/otp/verify").send({ phone, code });
    expect(down.status).toBe(502);
    expect(down.body).toEqual({ error: "send_failed" });
    expect(await attempts()).toBe(0);

    expect((await a.post("/api/auth/phone/otp/verify").send({ phone, code: wrong })).status).toBe(400);
    expect(await attempts()).toBe(1);
    expect((await a.post("/api/auth/phone/otp/verify").send({ phone, code })).status).toBe(200);
  });
});

describe("auth: password recovery by link", () => {
  it("forgot answers 404 for an unknown email; the link token resets the password once and closes the sessions", async () => {
    const email = `${uniq()}@test.local`;
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send(body(email));

    const unknown = await request(app).post("/api/auth/password/forgot").send({ email: `nope-${email}` });
    const known = await request(app).post("/api/auth/password/forgot").send({ email });
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ error: "email_not_found" });
    expect(lastEmail(`nope-${email}`)).toBeFalsy();
    expect(known.status).toBe(200);
    expect(known.body).toEqual({ ok: true });

    expect(lastEmail(email)).toBeTruthy();
    const link = lastEmailLink(email)!;
    expect(link).toMatch(/\/recupera\?token=/);
    const token = new URL(link).searchParams.get("token")!;
    // in DB solo l'hash, scadenza 60 minuti
    const [row] = await db.select().from(schema.verifications).where(eq(schema.verifications.userId, reg.body.user.id));
    expect(row!.codeHash).not.toBe(token);
    expect(row!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60 * 60_000);

    expect((await request(app).post("/api/auth/password/reset").send({ token: "x".repeat(43), password: "nuova-password-1" })).status).toBe(400);
    expect((await request(app).post("/api/auth/password/reset").send({ token, password: "nuova-password-1" })).status).toBe(200);
    expect((await request(app).post("/api/auth/password/reset").send({ token, password: "altra-password-2" })).status).toBe(400);

    expect((await agent.get("/api/me")).status).toBe(401); // sessioni chiuse
    expect((await request(app).post("/api/auth/login").send({ email, password: "password-di-prova" })).status).toBe(401);
    expect((await request(app).post("/api/auth/login").send({ email, password: "nuova-password-1" })).status).toBe(200);
  });
});

describe("auth: optional providers", () => {
  it("Google is a 404 feature_disabled without GOOGLE_OAUTH_CLIENT_ID", async () => {
    const r = await request(app).get("/api/auth/google/start");
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("feature_disabled");
    expect((await request(app).get("/api/auth/google/callback")).status).toBe(404);
  });
});

describe("auth: Google callback", () => {
  const CLIENT_ID = "test-client-id";
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const realFetch = globalThis.fetch; // catturato una volta: dentro un test fetch puo' essere gia' lo spy

  beforeEach(() => {
    env.GOOGLE_OAUTH_CLIENT_ID = CLIENT_ID;
    env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";
  });
  afterEach(() => {
    env.GOOGLE_OAUTH_CLIENT_ID = undefined;
    env.GOOGLE_OAUTH_CLIENT_SECRET = undefined;
    vi.restoreAllMocks();
  });

  /** Percorre start + callback con un id_token (non firmato) che porta `claims`; restituisce agent e risposta. */
  async function googleLogin(claims: Record<string, unknown>) {
    const agent = request.agent(app);
    const start = await agent.get("/api/auth/google/start");
    expect(start.status).toBe(302);
    const state = new URL(start.headers.location!).searchParams.get("state")!;
    const payload = {
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce: createHash("sha256").update(state).digest("hex").slice(0, 32),
      ...claims,
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
      String(input).startsWith("https://oauth2.googleapis.com/token")
        ? new Response(JSON.stringify({ id_token: `${b64({ alg: "none" })}.${b64(payload)}.sig` }), { status: 200 })
        : realFetch(input, init),
    );
    const res = await agent.get(`/api/auth/google/callback?code=x&state=${state}`);
    return { agent, res };
  }
  const webUrl = (path: string) => `${env.WEB_BASE_URL.replace(/\/$/, "")}${path}`;

  it("new Gmail user: account created, session open", async () => {
    const email = `${uniq()}@gmail.com`;
    const { agent, res } = await googleLogin({ sub: uniq(), email, email_verified: true, name: "Gia Google" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(webUrl("/"));
    const me = await agent.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(await emailLinks(me.body.user.id)).toMatchObject([{ externalUserId: email, chatId: email, isPrimary: false }]);
  });

  it("new Google user with an unattested address: no email channel", async () => {
    const email = `${uniq()}@outlook.test`;
    const { agent } = await googleLogin({ sub: uniq(), email, email_verified: true });
    expect(await emailLinks((await agent.get("/api/me")).body.user.id)).toHaveLength(0);
  });

  it("new Google user during player maintenance (#130): no account, redirect to /registrati", async () => {
    const email = `${uniq()}@gmail.com`;
    setMaintenance({ player: true, gestore: false });
    try {
      const { agent, res } = await googleLogin({ sub: uniq(), email, email_verified: true });
      expect(res.headers.location).toBe(webUrl("/registrati"));
      expect((await agent.get("/api/me")).status).toBe(401);
      expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);
    } finally {
      setMaintenance({ player: false, gestore: false });
    }
  });

  it("existing user with a verified Gmail address: Google is linked, password and a second Google login keep working", async () => {
    const email = `${uniq()}@gmail.com`;
    const sub = uniq();
    const reg = await request(app).post("/api/auth/register").send(body(email));
    const userId = reg.body.user.id as string;
    await db.update(schema.users).set({ emailVerifiedAt: new Date() }).where(eq(schema.users.id, userId));

    const first = await googleLogin({ sub, email, email_verified: true });
    expect(first.res.status).toBe(302);
    expect(first.res.headers.location).toBe(webUrl("/"));
    expect((await first.agent.get("/api/me")).body.user.id).toBe(userId);
    // l'email era gia' verificata: Google non tocca i canali
    expect(await emailLinks(userId)).toHaveLength(0);
    const methods = await db.select().from(schema.authMethods).where(eq(schema.authMethods.userId, userId));
    expect(methods.map((m) => m.type).sort()).toEqual(["google", "password"]);
    expect(methods.find((m) => m.type === "google")).toMatchObject({ googleSub: sub, label: "Google" });
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
    expect(u!.emailVerifiedAt).not.toBeNull();

    expect((await request(app).post("/api/auth/login").send({ email, password: "password-di-prova" })).status).toBe(200);

    const second = await googleLogin({ sub, email, email_verified: true });
    expect(second.res.headers.location).toBe(webUrl("/"));
    expect((await second.agent.get("/api/me")).body.user.id).toBe(userId);
    expect(await db.select().from(schema.authMethods).where(eq(schema.authMethods.userId, userId))).toHaveLength(2);
  });

  it("existing user with an UNVERIFIED email: Google is linked, the password and its sessions are dropped", async () => {
    const email = `${uniq()}@gmail.com`;
    const squatter = request.agent(app);
    const reg = await squatter.post("/api/auth/register").send(body(email));
    const userId = reg.body.user.id as string;
    expect((await squatter.get("/api/me")).status).toBe(200);

    const { agent, res } = await googleLogin({ sub: uniq(), email, email_verified: true });
    expect(res.headers.location).toBe(webUrl("/"));
    expect((await agent.get("/api/me")).body.user.id).toBe(userId);
    expect(await emailLinks(userId)).toMatchObject([{ externalUserId: email, isPrimary: false }]);
    expect((await squatter.get("/api/me")).status).toBe(401);
    const methods = await db.select().from(schema.authMethods).where(eq(schema.authMethods.userId, userId));
    expect(methods.map((m) => m.type)).toEqual(["google"]);
    expect((await request(app).post("/api/auth/login").send({ email, password: "password-di-prova" })).status).toBe(401);
  });

  it("Workspace address with hd is trusted and linked; Gmail with email_verified false is refused", async () => {
    const ws = `${uniq()}@azienda.test`;
    const wsReg = await request(app).post("/api/auth/register").send(body(ws));
    await db.update(schema.users).set({ emailVerifiedAt: new Date() }).where(eq(schema.users.id, wsReg.body.user.id));
    const linked = await googleLogin({ sub: uniq(), email: ws, email_verified: true, hd: "azienda.test" });
    expect(linked.res.headers.location).toBe(webUrl("/"));

    const gm = `${uniq()}@gmail.com`;
    await request(app).post("/api/auth/register").send(body(gm));
    const refused = await googleLogin({ sub: uniq(), email: gm, email_verified: false });
    expect(refused.res.headers.location).toBe(webUrl("/accedi?error=google_email_exists"));
  });

  it("existing user already linked to another Google account: refused", async () => {
    const email = `${uniq()}@gmail.com`;
    await request(app).post("/api/auth/register").send(body(email));
    await googleLogin({ sub: uniq(), email, email_verified: true });
    const other = await googleLogin({ sub: uniq(), email, email_verified: true });
    expect(other.res.headers.location).toBe(webUrl("/accedi?error=google_email_exists"));
    expect((await other.agent.get("/api/me")).status).toBe(401);
  });

  it("existing user, non-Gmail address without hd: refused, nothing linked", async () => {
    const email = `${uniq()}@test.local`;
    const reg = await request(app).post("/api/auth/register").send(body(email));
    const { agent, res } = await googleLogin({ sub: uniq(), email, email_verified: true });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(webUrl("/accedi?error=google_email_exists"));
    expect((await agent.get("/api/me")).status).toBe(401);
    const methods = await db.select().from(schema.authMethods).where(eq(schema.authMethods.userId, reg.body.user.id));
    expect(methods.map((m) => m.type)).toEqual(["password"]);
  });
});
