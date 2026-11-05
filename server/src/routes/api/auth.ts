/** /api/auth/* — registrazione, accesso, OTP, recupero password, passkey, Google (docs/02 §1-2, §7.2). */
import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";
import { Router, type Request } from "express";
import {
  EmailOtpRequestSchema,
  EmailOtpVerifySchema,
  LoginRequestSchema,
  PasskeyLoginVerifySchema,
  PasskeyRegisterVerifySchema,
  PasswordForgotSchema,
  PasswordResetSchema,
  PhoneOtpRequestSchema,
  PhoneOtpVerifySchema,
  RegisterRequestSchema,
} from "@cecampo/shared";
import { brand, env } from "../../config/env";
import { db, schema } from "../../db/client";
import { inShortOperation } from "../../channels/ops";
import { requestEmailOtp, requestPhoneOtp, verifyEmailOtp, verifyPhoneOtp, type OtpRequestResult, type OtpVerifyResult } from "../../channels/verify/otp";
import { sendEmail } from "../../metering/providers/resend";
import { requireUser } from "../../http/auth";
import { buildMe } from "../../http/me";
import type { AppOptions } from "../../http/options";
import { limiter } from "../../http/ratelimit";
import { allowedOrigins, createSession, destroySession, destroyUserSessions } from "../../http/session";
import { httpError, parse, requireUserId } from "../../http/util";

const { users, authMethods, verifications } = schema;

export const TERMS_VERSION = "2026-11";
const RESET_TTL_MS = 60 * 60_000;
const CHALLENGE_TTL_MS = 5 * 60_000;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hash("not-a-real-password"));

const rpId = () => env.WEBAUTHN_RP_ID ?? new URL(env.WEB_BASE_URL).hostname;
const webOrigins = () => [...allowedOrigins()];

function otpRequestResponse(r: OtpRequestResult, res: import("express").Response) {
  if (r.ok) return res.json({ ok: true, expiresAt: r.expiresAt.toISOString() });
  switch (r.reason) {
    case "invalid_target":
      return res.status(400).json({ error: "invalid_target" });
    case "cooldown":
      return res.status(429).json({ error: "cooldown", retryAfterSeconds: r.retryAfterSeconds ?? 60 });
    case "phone_in_use":
      return res.status(409).json({ error: "phone_in_use" });
    case "send_failed":
      return res.status(502).json({ error: "send_failed" });
  }
}

function otpVerifyResponse(r: OtpVerifyResult, res: import("express").Response, onOk?: () => Promise<unknown>) {
  if (r.ok) return Promise.resolve(onOk?.()).then(() => res.json({ ok: true }));
  if (r.reason === "send_failed") return res.status(502).json({ error: "send_failed" });
  const status = r.reason === "locked" ? 429 : r.reason === "expired" ? 410 : r.reason === "not_found" ? 404 : r.reason === "email_in_use" ? 409 : 400;
  return res.status(status).json({ error: r.reason });
}

async function normalizeNewEmail(userId: string, requested: string | undefined) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw httpError(401, "unauthenticated");
  if (requested && requested !== u.email) {
    const [taken] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, requested), ne(users.id, userId)));
    if (taken) throw httpError(409, "email_in_use");
    // Il nuovo indirizzo resta nel record di verifica (target): users.email cambia solo a OTP verificato (docs/02 §2.2).
    return requested;
  }
  return u.email;
}

export function authRouter(opts: AppOptions): Router {
  const r = Router();
  const strict = limiter(opts.rateLimit, 10 * 60_000, 30);
  const otpLimit = limiter(opts.rateLimit, 10 * 60_000, 20);

  /* ───────── Registrazione e accesso ───────── */

  r.post("/register", strict, async (req, res) => {
    const body = parse(RegisterRequestSchema, req.body);
    const [dup] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
    if (dup) return void res.status(409).json({ error: "email_in_use" });
    const passwordHash = await hash(body.password);
    const now = new Date();
    const userId = await db.transaction(async (tx) => {
      const [u] = await tx
        .insert(users)
        .values({ role: "player", name: body.name, email: body.email, termsAcceptedAt: now, termsVersion: TERMS_VERSION })
        .returning({ id: users.id });
      await tx.insert(authMethods).values({ userId: u!.id, type: "password", passwordHash });
      return u!.id;
    });
    await createSession(req, res, userId);
    res.status(201).json(await buildMe(userId));
  });

  r.post("/login", strict, async (req, res) => {
    const body = parse(LoginRequestSchema, req.body);
    const [u] = await db.select().from(users).where(eq(users.email, body.email));
    const [m] = u
      ? await db.select().from(authMethods).where(and(eq(authMethods.userId, u.id), eq(authMethods.type, "password")))
      : [];
    // Verifica sempre: tempi uniformi, errore generico (non rivela se l'email esiste).
    const ok = await verify(m?.passwordHash ?? (await getDummyHash()), body.password).catch(() => false);
    if (!u || !m || !ok) return void res.status(401).json({ error: "invalid_credentials" });
    await db.update(authMethods).set({ lastUsedAt: new Date() }).where(eq(authMethods.id, m.id));
    await createSession(req, res, u.id);
    res.json(await buildMe(u.id));
  });

  r.post("/logout", async (req, res) => {
    await destroySession(req, res);
    res.json({ ok: true });
  });

  /* ───────── OTP email e telefono ───────── */

  r.post("/email/otp/request", otpLimit, requireUser, async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(EmailOtpRequestSchema, req.body ?? {});
    const email = await normalizeNewEmail(userId, body.email);
    otpRequestResponse(await requestEmailOtp(userId, email), res);
  });

  r.post("/email/otp/verify", otpLimit, requireUser, async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(EmailOtpVerifySchema, req.body);
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    // Senza email nel corpo: l'indirizzo in attesa di conferma (ultimo OTP aperto), altrimenti quello attuale.
    let target = body.email;
    if (!target) {
      const [pending] = await db
        .select({ target: verifications.target })
        .from(verifications)
        .where(and(eq(verifications.userId, userId), eq(verifications.kind, "email_otp"), isNull(verifications.consumedAt)))
        .orderBy(desc(verifications.createdAt))
        .limit(1);
      target = pending?.target ?? u!.email;
    }
    await otpVerifyResponse(await verifyEmailOtp(userId, target, body.code), res);
  });

  r.post("/phone/otp/request", otpLimit, requireUser, async (req, res) => {
    const body = parse(PhoneOtpRequestSchema, req.body);
    otpRequestResponse(await requestPhoneOtp(requireUserId(req), body.phone), res);
  });

  r.post("/phone/otp/verify", otpLimit, requireUser, async (req, res) => {
    const body = parse(PhoneOtpVerifySchema, req.body);
    await otpVerifyResponse(await verifyPhoneOtp(requireUserId(req), body.phone, body.code), res);
  });

  /* ───────── Recupero password via link ───────── */

  r.post("/password/forgot", strict, async (req, res) => {
    const body = parse(PasswordForgotSchema, req.body);
    // Risposta uniforme: identica per email inesistente, senza metodo password o con invio riuscito.
    const uniform = () => res.json({ ok: true });
    const [u] = await db.select().from(users).where(eq(users.email, body.email));
    if (!u) return uniform();
    const [m] = await db.select({ id: authMethods.id }).from(authMethods).where(and(eq(authMethods.userId, u.id), eq(authMethods.type, "password")));
    if (!m) return uniform();

    const token = randomBytes(32).toString("base64url");
    const link = `${env.WEB_BASE_URL.replace(/\/$/, "")}/recupera?token=${token}`;
    try {
      await inShortOperation({ type: "verification", userId: u.id, actorRole: "player", channel: "email" }, async () => {
        const subject = `${brand.serviceName} - Recupera l'accesso`;
        await sendEmail({
          to: u.email,
          subject,
          html: `<p>Ti abbiamo inviato questo link per scegliere una nuova password. Vale 60 minuti.</p><p><a href="${link}">${link}</a></p>`,
        });
      });
      // un nuovo invio invalida i precedenti
      await db.update(verifications).set({ consumedAt: new Date() }).where(and(eq(verifications.userId, u.id), eq(verifications.kind, "password_reset"), isNull(verifications.consumedAt)));
      await db.insert(verifications).values({
        userId: u.id,
        kind: "password_reset",
        target: u.email,
        codeHash: sha256(token),
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
        lastSentAt: new Date(),
        method: "email_link",
      });
    } catch (e) {
      console.error("[auth] password reset send failed:", (e as Error).message);
    }
    uniform();
  });

  r.post("/password/reset", strict, async (req, res) => {
    const body = parse(PasswordResetSchema, req.body);
    const passwordHash = await hash(body.password);
    const userId = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(verifications)
        .set({ consumedAt: new Date() })
        .where(
          and(
            eq(verifications.kind, "password_reset"),
            eq(verifications.codeHash, sha256(body.token)),
            isNull(verifications.consumedAt),
            gt(verifications.expiresAt, new Date()),
          ),
        )
        .returning({ userId: verifications.userId });
      if (!row?.userId) return null;
      const [existing] = await tx.select({ id: authMethods.id }).from(authMethods).where(and(eq(authMethods.userId, row.userId), eq(authMethods.type, "password")));
      if (existing) await tx.update(authMethods).set({ passwordHash }).where(eq(authMethods.id, existing.id));
      else await tx.insert(authMethods).values({ userId: row.userId, type: "password", passwordHash });
      return row.userId;
    });
    if (!userId) return void res.status(400).json({ error: "invalid_or_expired_token" });
    await destroyUserSessions(userId); // chiude le altre sessioni
    res.json({ ok: true });
  });

  /* ───────── Passkey (WebAuthn) ───────── */

  async function storeChallenge(userId: string | null, challenge: string, purpose: "register" | "login") {
    const [row] = await db
      .insert(verifications)
      .values({ userId, kind: "webauthn_challenge", target: challenge, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS), meta: { purpose } })
      .returning({ id: verifications.id });
    return row!.id;
  }
  async function takeChallenge(id: string, purpose: "register" | "login", userId: string | null) {
    const [row] = await db
      .update(verifications)
      .set({ consumedAt: new Date() })
      .where(and(eq(verifications.id, id), eq(verifications.kind, "webauthn_challenge"), isNull(verifications.consumedAt), gt(verifications.expiresAt, new Date())))
      .returning();
    if (!row || (row.meta as { purpose?: string } | null)?.purpose !== purpose) return null;
    if (purpose === "register" && row.userId !== userId) return null;
    return row.target;
  }

  r.post("/passkey/register/options", strict, requireUser, async (req, res) => {
    const userId = requireUserId(req);
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    const existing = await db.select().from(authMethods).where(and(eq(authMethods.userId, userId), eq(authMethods.type, "passkey")));
    const options = await generateRegistrationOptions({
      rpName: brand.serviceName,
      rpID: rpId(),
      userName: u!.email,
      userDisplayName: u!.name,
      userID: new TextEncoder().encode(userId),
      attestationType: "none",
      excludeCredentials: existing.filter((m) => m.credentialId).map((m) => ({ id: m.credentialId!, transports: (m.transports ?? undefined) as never })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
    });
    res.json({ options, challengeId: await storeChallenge(userId, options.challenge, "register") });
  });

  r.post("/passkey/register/verify", strict, requireUser, async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(PasskeyRegisterVerifySchema, req.body);
    const challenge = await takeChallenge(body.challengeId, "register", userId);
    if (!challenge) return void res.status(400).json({ error: "invalid_or_expired_challenge" });
    let v;
    try {
      v = await verifyRegistrationResponse({
        response: body.response as unknown as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: webOrigins(),
        expectedRPID: rpId(),
      });
    } catch (e) {
      return void res.status(400).json({ error: "passkey_verification_failed", message: (e as Error).message });
    }
    if (!v.verified) return void res.status(400).json({ error: "passkey_verification_failed" });
    const c = v.registrationInfo.credential;
    await db.insert(authMethods).values({
      userId,
      type: "passkey",
      credentialId: c.id,
      publicKey: Buffer.from(c.publicKey).toString("base64url"),
      counter: c.counter,
      transports: (c.transports ?? null) as string[] | null,
      label: body.label ?? "Passkey",
    });
    res.status(201).json({ ok: true });
  });

  r.post("/passkey/login/options", strict, async (_req, res) => {
    const options = await generateAuthenticationOptions({ rpID: rpId(), userVerification: "preferred" });
    res.json({ options, challengeId: await storeChallenge(null, options.challenge, "login") });
  });

  r.post("/passkey/login/verify", strict, async (req, res) => {
    const body = parse(PasskeyLoginVerifySchema, req.body);
    const challenge = await takeChallenge(body.challengeId, "login", null);
    if (!challenge) return void res.status(400).json({ error: "invalid_or_expired_challenge" });
    const response = body.response as unknown as AuthenticationResponseJSON;
    const [m] = await db.select().from(authMethods).where(and(eq(authMethods.type, "passkey"), eq(authMethods.credentialId, response.id ?? "")));
    if (!m?.publicKey) return void res.status(401).json({ error: "invalid_credentials" });
    try {
      const v = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: webOrigins(),
        expectedRPID: rpId(),
        credential: {
          id: m.credentialId!,
          publicKey: new Uint8Array(Buffer.from(m.publicKey, "base64url")),
          counter: m.counter ?? 0,
          transports: (m.transports ?? undefined) as never,
        },
      });
      if (!v.verified) return void res.status(401).json({ error: "invalid_credentials" });
      await db.update(authMethods).set({ counter: v.authenticationInfo.newCounter, lastUsedAt: new Date() }).where(eq(authMethods.id, m.id));
    } catch {
      return void res.status(401).json({ error: "invalid_credentials" });
    }
    await createSession(req, res, m.userId);
    res.json(await buildMe(m.userId));
  });

  /* ───────── Google (authorization code flow) ───────── */

  const OAUTH_STATE_COOKIE = "cc_oauth_state";
  const googleEnabled = () => Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
  const googleRedirectUri = () => `${env.PUBLIC_BASE_URL.replace(/\/$/, "")}/api/auth/google/callback`;
  const webRedirect = (path: string) => `${env.WEB_BASE_URL.replace(/\/$/, "")}${path}`;

  r.get("/google/start", strict, (_req, res) => {
    if (!googleEnabled()) return void res.status(404).json({ error: "feature_disabled" });
    const state = randomBytes(24).toString("base64url");
    res.cookie(OAUTH_STATE_COOKIE, state, { httpOnly: true, secure: env.PUBLIC_BASE_URL.startsWith("https://"), sameSite: "lax", maxAge: 10 * 60_000, path: "/api/auth/google" });
    const q = new URLSearchParams({
      client_id: env.GOOGLE_OAUTH_CLIENT_ID!,
      redirect_uri: googleRedirectUri(),
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce: sha256(state).slice(0, 32),
      prompt: "select_account",
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q.toString()}`);
  });

  r.get("/google/callback", strict, async (req: Request, res) => {
    if (!googleEnabled()) return void res.status(404).json({ error: "feature_disabled" });
    const fail = (code: string) => res.redirect(webRedirect(`/accedi?error=${code}`));
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const cookieState = req.cookies?.[OAUTH_STATE_COOKIE];
    res.clearCookie(OAUTH_STATE_COOKIE, { path: "/api/auth/google" });
    if (!code || !state || state !== cookieState) return void fail("google_state");
    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_OAUTH_CLIENT_ID!,
          client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET!,
          redirect_uri: googleRedirectUri(),
          grant_type: "authorization_code",
        }),
      });
      if (!tokenRes.ok) return void fail("google_token");
      const { id_token } = (await tokenRes.json()) as { id_token?: string };
      // L'id_token arriva direttamente dall'endpoint token su TLS: la firma non va riverificata (OIDC core §3.1.3.7).
      const claims = JSON.parse(Buffer.from((id_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as {
        iss?: string; aud?: string; exp?: number; sub?: string; email?: string; email_verified?: boolean; name?: string; hd?: string; nonce?: string;
      };
      const issOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
      if (!issOk || claims.aud !== env.GOOGLE_OAUTH_CLIENT_ID || !claims.exp || claims.exp * 1000 < Date.now() || !claims.sub || claims.nonce !== sha256(state).slice(0, 32)) {
        return void fail("google_claims");
      }
      const [byGoogle] = await db.select().from(authMethods).where(and(eq(authMethods.type, "google"), eq(authMethods.googleSub, claims.sub)));
      if (byGoogle) {
        await db.update(authMethods).set({ lastUsedAt: new Date() }).where(eq(authMethods.id, byGoogle.id));
        await createSession(req, res, byGoogle.userId);
        return void res.redirect(webRedirect("/"));
      }
      const email = claims.email?.trim().toLowerCase();
      if (!email) return void fail("google_no_email");
      const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
      // Nessuna fusione automatica: si accede prima con un metodo gia' abilitato (docs/02 §1.1).
      if (existing) return void fail("google_email_exists");
      const trusted = claims.email_verified === true && (email.endsWith("@gmail.com") || Boolean(claims.hd));
      const userId = await db.transaction(async (tx) => {
        const [u] = await tx
          .insert(users)
          .values({ role: "player", name: claims.name ?? email.split("@")[0]!, email, emailVerifiedAt: trusted ? new Date() : null })
          .returning({ id: users.id });
        await tx.insert(authMethods).values({ userId: u!.id, type: "google", googleSub: claims.sub!, label: "Google" });
        return u!.id;
      });
      await createSession(req, res, userId);
      res.redirect(webRedirect("/"));
    } catch (e) {
      console.error("[auth] google callback failed:", (e as Error).message);
      fail("google_error");
    }
  });

  return r;
}

