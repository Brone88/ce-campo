import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { failNext } from "../fakes/providers";
import { ProviderError } from "../../src/metering/providers/errors";
import { app, closeDb, db, lastEmail, lastEmailCode, lastEmailLink, lastPhoneCode } from "./helpers";

const uniq = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
afterAll(closeDb);

const body = (email: string) => ({ name: "Mario Prova", email, password: "password-di-prova", terms: true });

describe("auth: register / login / me / logout", () => {
  it("register creates a player with a session cookie; /api/me reports the verification flags", async () => {
    const email = `${uniq()}@test.local`;
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send(body(email));
    expect(reg.status).toBe(201);
    expect(reg.headers["set-cookie"]?.[0]).toMatch(/cc_session=.*HttpOnly/i);
    expect(reg.headers["set-cookie"]?.[0]).toMatch(/SameSite=Lax/i);
    expect(reg.body.user).toMatchObject({ email, role: "player", name: "Mario Prova" });

    const me = await agent.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      verification: { email: false, phone: false, identity: false },
      canBook: false,
      missing: ["email", "phone", "identity"],
      primaryChannel: "pwa",
      structures: [],
    });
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
    const prefs = { orderedFieldIds: [], excludedFieldIds: [], automaticBookingDefault: false, footballType: null, radiusKm: 10, environment: null, maxPriceCents: null, home: null };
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
  it("forgot is uniform; the link token resets the password once and closes the sessions", async () => {
    const email = `${uniq()}@test.local`;
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send(body(email));

    const unknown = await request(app).post("/api/auth/password/forgot").send({ email: `nope-${email}` });
    const known = await request(app).post("/api/auth/password/forgot").send({ email });
    expect(unknown.status).toBe(200);
    expect(known.body).toEqual(unknown.body);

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

describe("auth: optional providers and passkeys", () => {
  it("Google is a 404 feature_disabled without GOOGLE_OAUTH_CLIENT_ID", async () => {
    const r = await request(app).get("/api/auth/google/start");
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("feature_disabled");
    expect((await request(app).get("/api/auth/google/callback")).status).toBe(404);
  });

  it("passkey options carry a challenge; garbage responses are refused", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/register").send(body(`${uniq()}@test.local`));
    const reg = await agent.post("/api/auth/passkey/register/options").send({});
    expect(reg.status).toBe(200);
    expect(reg.body.options.challenge).toBeTruthy();
    expect(reg.body.options.rp.id).toBe("localhost");
    expect((await agent.post("/api/auth/passkey/register/verify").send({ challengeId: reg.body.challengeId, response: { id: "x" } })).status).toBe(400);

    const login = await request(app).post("/api/auth/passkey/login/options").send({});
    expect(login.status).toBe(200);
    expect((await request(app).post("/api/auth/passkey/login/verify").send({ challengeId: login.body.challengeId, response: { id: "nope" } })).status).toBe(401);
  });
});
