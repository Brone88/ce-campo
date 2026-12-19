/** /api/auth/* — registrazione, accesso, OTP, recupero password, Google (docs/02 §1-2, §7.2). */
import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";
import { Router, type Request } from "express";
import type { RateLimitRequestHandler } from "express-rate-limit";
import {
  EmailOtpRequestSchema,
  EmailOtpVerifySchema,
  LoginRequestSchema,
  PasswordForgotSchema,
  PasswordResetSchema,
  PhoneOtpRequestSchema,
  PhoneOtpVerifySchema,
  ReauthOtpVerifySchema,
  ReauthPasswordSchema,
  RegisterRequestSchema,
} from "@cecampo/shared";
import { brand, env } from "../../config/env";
import { playerTrialEnd } from "../../domain/plans";
import { db, schema } from "../../db/client";
import { inShortOperation } from "../../channels/ops";
import { activateSend, failSend, requestEmailOtp, requestPhoneOtp, requestReauthOtp, reserveSend, verifyEmailOtp, verifyPhoneOtp, verifyReauthOtp, type OtpRequestResult, type OtpVerifyResult } from "../../channels/verify/otp";
import { findOwnerOfExternal, linkVerifiedEmail } from "../../channels/linking/links";
import { wipeRecoveredAccount } from "../../agent/cleanup";
import { detachUnprovenAccount } from "../../channels/linking/recovery";
import { notifyContactChange } from "../../channels/verify/change-notice";
import { normalizePhone } from "../../channels/phone";
import { syncStripeEmail } from "../../billing/customer";
import { sendEmail } from "../../metering/providers/resend";
import { requireUser } from "../../http/auth";
import { cancelPendingDeletion } from "../../domain/account";
import { buildMe } from "../../http/me";
import type { AppOptions } from "../../http/options";
import { isMaintenance } from "../../domain/maintenance";
import { assertNotInMaintenance } from "../../http/maintenance";
import { limiter } from "../../http/ratelimit";
import { SESSION_COOKIE, assertRecentReauth, createSession, destroySession, destroyUserSessions, markReauth } from "../../http/session";
import { httpError, parse, requireUserId } from "../../http/util";

const { users, authMethods, verifications } = schema;

export const TERMS_VERSION = "2026-11";
const RESET_TTL_MS = 60 * 60_000;
const DELETION_CANCELLED = "notice=deletion_cancelled";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hash("not-a-real-password"));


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
  const status = r.reason === "locked" ? 429 : r.reason === "expired" ? 410 : r.reason === "not_found" ? 404 : r.reason === "reauth_required" ? 403 : r.reason === "email_in_use" || r.reason === "phone_in_use" ? 409 : 400;
  return res.status(status).json({ error: r.reason });
}

/** Cambiare un telefono gia' verificato richiede una conferma d'identita' recente della sessione. */
export async function assertPhoneChangeAllowed(req: Request, phoneRaw: string): Promise<boolean> {
  const phone = normalizePhone(phoneRaw);
  if (!phone) return false; // numero non valido: lo rifiuta la richiesta dell'OTP
  const [u] = await db.select({ p: users.phoneE164, at: users.phoneVerifiedAt }).from(users).where(eq(users.id, requireUserId(req)));
  if (!(u?.at && u.p && u.p !== phone)) return false;
  await assertRecentReauth(req);
  return true;
}

/** Dopo la verifica di un nuovo telefono: avviso se era un cambio. Mai bloccante. */
export async function afterPhoneVerified(userId: string, phoneRaw: string, r: Extract<OtpVerifyResult, { ok: true }>): Promise<void> {
  if (!r.changed) return;
  // best-effort: nessun errore (nemmeno la select del ruolo) deve far fallire una verifica gia' riuscita
  try {
    const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
    await notifyContactChange({ userId, kind: "phone", previousEmail: null, newValue: normalizePhone(phoneRaw) ?? phoneRaw, unlinked: r.unlinked, role: u?.role ?? "player" });
  } catch (e) {
    console.error("[auth] avviso di cambio telefono non inviato:", (e as Error).message);
  }
}

async function normalizeNewEmail(req: Request, userId: string, requested: string | undefined) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw httpError(401, "unauthenticated");
  if (requested && requested !== u.email) {
    // qualunque indirizzo diverso dall'attuale (anche se questo non e' verificato) vuole la conferma d'identita'
    await assertRecentReauth(req);
    const [taken] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, requested), ne(users.id, userId)));
    // occupato anche se e' il canale email attivo di un altro utente
    const owner = await findOwnerOfExternal("email", requested);
    if (taken || (owner && owner !== userId)) throw httpError(409, "email_in_use");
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
    assertNotInMaintenance("player");
    const body = parse(RegisterRequestSchema, req.body);
    const [dup] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
    if (dup) return void res.status(409).json({ error: "email_in_use" });
    const passwordHash = await hash(body.password);
    const now = new Date();
    const userId = await db.transaction(async (tx) => {
      const [u] = await tx
        .insert(users)
        .values({ role: "player", name: `${body.firstName} ${body.lastName}`, firstName: body.firstName, lastName: body.lastName, email: body.email, termsAcceptedAt: now, termsVersion: TERMS_VERSION, playerTrialStartedAt: now, playerTrialEndsAt: playerTrialEnd(now) })
        .returning({ id: users.id });
      await tx.insert(authMethods).values({ userId: u!.id, type: "password", passwordHash });
      return u!.id;
    });
    await createSession(req, res, userId);
    res.status(201).json(await buildMe(userId));
  });

  // 10 accessi falliti ogni 15 minuti per email, da qualunque IP (i riusciti non contano), in memoria come gli altri.
  // Compromesso: chi conosce l'email puo' bloccare l'accesso con password per quella finestra. Per questo e' breve e
  // fissa (i tentativi rifiutati non la allungano), non tocca le sessioni aperte ne' Google, e il recupero password la azzera.
  const loginKey = (email: unknown) => `login:${String(email ?? "").trim().toLowerCase().slice(0, 254)}`;
  const loginFailures = limiter(opts.rateLimit, 15 * 60_000, 10, "rate_limited", { keyGenerator: (req) => loginKey((req.body as { email?: unknown } | undefined)?.email), skipSuccessfulRequests: true });

  r.post("/login", strict, loginFailures, async (req, res) => {
    const body = parse(LoginRequestSchema, req.body);
    const [u] = await db.select().from(users).where(eq(users.email, body.email));
    const [m] = u
      ? await db.select().from(authMethods).where(and(eq(authMethods.userId, u.id), eq(authMethods.type, "password")))
      : [];
    // Verifica sempre: tempi uniformi, errore generico (non rivela se l'email esiste).
    const ok = await verify(m?.passwordHash ?? (await getDummyHash()), body.password).catch(() => false);
    if (!u || !m || !ok) return void res.status(401).json({ error: "invalid_credentials" });
    await db.update(authMethods).set({ lastUsedAt: new Date() }).where(eq(authMethods.id, m.id));
    // il rientro entro la grazia annulla la richiesta di eliminazione account (prima della sessione: nessuna gara con lo sweep)
    const deletionCancelled = await cancelPendingDeletion(u.id);
    await createSession(req, res, u.id);
    const me = await buildMe(u.id);
    if (!me) return void res.status(401).json({ error: "invalid_credentials" });
    res.json(deletionCancelled ? { ...me, deletionCancelled: true } : me);
  });

  r.post("/logout", async (req, res) => {
    await destroySession(req, res);
    res.json({ ok: true });
  });

  /* ───────── OTP email e telefono ───────── */

  r.post("/email/otp/request", otpLimit, requireUser, async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(EmailOtpRequestSchema, req.body ?? {});
    const email = await normalizeNewEmail(req, userId, body.email);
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
    const out = await verifyEmailOtp(userId, target, body.code);
    await otpVerifyResponse(out, res, async () => {
      if (!out.ok) return;
      // indirizzo diverso da prima (verificato o no): le altre sessioni si chiudono, questa resta
      if (out.previous !== null && out.previous !== target.trim().toLowerCase()) {
        await destroyUserSessions(userId, req.cookies?.[SESSION_COOKIE]).catch((e) => console.error("[auth] sessioni non chiuse:", (e as Error).message));
        await syncStripeEmail(userId);
      }
      if (out.changed) {
        const [ru] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).catch(() => []); // a cambio fatto un errore qui non deve dare 500
        await notifyContactChange({ userId, kind: "email", previousEmail: out.previous, newValue: target.trim().toLowerCase(), unlinked: out.unlinked, role: ru?.role ?? "player" });
      }
    });
  });

  /* ───────── Conferma d'identita' (password o codice) per cambiare i recapiti ───────── */

  const passwordMethodOf = async (userId: string) =>
    (await db.select().from(authMethods).where(and(eq(authMethods.userId, userId), eq(authMethods.type, "password"))))[0];

  // 5 password errate ogni 10 minuti per utente (le riuscite non contano): `strict` e' per IP e non basta
  const passwordAttempts = limiter(opts.rateLimit, 10 * 60_000, 5, "rate_limited", { keyGenerator: (req) => `reauth:${req.user?.id ?? "anon"}`, skipSuccessfulRequests: true });

  r.post("/reauth/password", strict, requireUser, passwordAttempts, async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(ReauthPasswordSchema, req.body);
    const m = await passwordMethodOf(userId);
    if (!m?.passwordHash) throw httpError(409, "no_password");
    // 400 e non 401: il client legge 401 come sessione scaduta
    if (!(await verify(m.passwordHash, body.password).catch(() => false))) throw httpError(400, "invalid_password");
    await markReauth(req);
    res.json({ ok: true });
  });

  r.post("/reauth/otp/request", otpLimit, requireUser, async (req, res) => {
    const userId = requireUserId(req);
    if (await passwordMethodOf(userId)) throw httpError(409, "password_required");
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    otpRequestResponse(await requestReauthOtp(userId, u!.email), res);
  });

  r.post("/reauth/otp/verify", otpLimit, requireUser, async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(ReauthOtpVerifySchema, req.body);
    if (await passwordMethodOf(userId)) throw httpError(409, "password_required");
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    await otpVerifyResponse(await verifyReauthOtp(userId, u!.email, body.code), res, () => markReauth(req));
  });

  r.post("/phone/otp/request", otpLimit, requireUser, async (req, res) => {
    const body = parse(PhoneOtpRequestSchema, req.body);
    const changeConfirmed = await assertPhoneChangeAllowed(req, body.phone);
    otpRequestResponse(await requestPhoneOtp(requireUserId(req), body.phone, changeConfirmed), res);
  });

  r.post("/phone/otp/verify", otpLimit, requireUser, async (req, res) => {
    const body = parse(PhoneOtpVerifySchema, req.body);
    const userId = requireUserId(req);
    const out = await verifyPhoneOtp(userId, body.phone, body.code);
    await otpVerifyResponse(out, res, () => (out.ok ? afterPhoneVerified(userId, body.phone, out) : Promise.resolve()));
  });

  /* ───────── Recupero password via link ───────── */

  r.post("/password/forgot", strict, async (req, res) => {
    const body = parse(PasswordForgotSchema, req.body);
    // Niente risposta uniforme: la registrazione rivela già se un'email esiste (409 email_in_use),
    // quindi l'uniformità non proteggeva nulla. Il rate limit `strict` resta.
    const [u] = await db.select().from(users).where(eq(users.email, body.email));
    if (!u) return void res.status(404).json({ error: "email_not_found" });

    const token = randomBytes(32).toString("base64url");
    const link = `${env.WEB_BASE_URL.replace(/\/$/, "")}/recupera?token=${token}`;
    // oltre i limiti (una ogni 60 s, 5 l'ora) stessa risposta, senza invio: vale il link gia' spedito
    const slot = await reserveSend(u.id, "password_reset", { target: u.email, ttlMs: RESET_TTL_MS, codeHash: sha256(token), method: "email_link" });
    if (!slot.ok) return void res.json({ ok: true });
    try {
      await inShortOperation({ type: "verification", userId: u.id, actorRole: u.role, channel: "email" }, async () => {
        const subject = `${brand.serviceName} - Recupera l'accesso`;
        await sendEmail({
          to: u.email,
          subject,
          html: `<p>Ti abbiamo inviato questo link per scegliere una nuova password. Vale 60 minuti.</p><p><a href="${link}">${link}</a></p>`,
        });
      });
      // un nuovo invio invalida i precedenti
      await activateSend(u.id, "password_reset", slot.id);
    } catch (e) {
      await failSend(slot.id);
      console.error("[auth] password reset send failed:", (e as Error).message);
    }
    res.json({ ok: true });
  });

  r.post("/password/reset", strict, async (req, res) => {
    const body = parse(PasswordResetSchema, req.body);
    const passwordHash = await hash(body.password);
    let recovered = false;
    const user = await db.transaction(async (tx) => {
      const open = and(eq(verifications.kind, "password_reset"), eq(verifications.codeHash, sha256(body.token)), isNull(verifications.consumedAt), gt(verifications.expiresAt, new Date()));
      const [found] = await tx.select({ userId: verifications.userId }).from(verifications).where(open);
      if (!found?.userId) return null;
      // prima la riga utente, poi il token: stesso ordine di chi apre un nuovo link
      const [u] = await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, found.userId)).for("no key update");
      const [row] = await tx
        .update(verifications)
        .set({ consumedAt: new Date() })
        .where(open)
        .returning({ userId: verifications.userId });
      if (!u || !row?.userId) return null;
      // email mai provata: chi ha registrato l'account potrebbe non essere chi ha la casella
      recovered = await detachUnprovenAccount(tx, u.id);
      const [existing] = await tx.select({ id: authMethods.id }).from(authMethods).where(and(eq(authMethods.userId, row.userId), eq(authMethods.type, "password")));
      if (existing) await tx.update(authMethods).set({ passwordHash }).where(eq(authMethods.id, existing.id));
      else await tx.insert(authMethods).values({ userId: row.userId, type: "password", passwordHash });
      return u;
    });
    if (!user) return void res.status(400).json({ error: "invalid_or_expired_token" });
    if (recovered) void wipeRecoveredAccount(user.id).catch((e) => console.error("[auth] recovered account wipe failed:", (e as Error).message));
    await destroyUserSessions(user.id); // chiude le altre sessioni
    await (loginFailures as Partial<RateLimitRequestHandler>).resetKey?.(loginKey(user.email)); // assente coi limitatori spenti
    res.json({ ok: true });
  });

  /* ───────── Google (authorization code flow) ───────── */

  const OAUTH_STATE_COOKIE = "cc_oauth_state";
  const googleEnabled = () => Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
  const googleRedirectUri = () => `${env.PUBLIC_BASE_URL.replace(/\/$/, "")}/api/auth/google/callback`;
  const webRedirect = (path: string) => `${env.WEB_BASE_URL.replace(/\/$/, "")}${path}`;

  /** Il cookie di stato porta anche lo scopo: `<state>` per l'accesso, `<state>.r` per la conferma d'identita'. */
  r.get("/google/start", strict, (req, res) => {
    if (!googleEnabled()) return void res.status(404).json({ error: "feature_disabled" });
    const reauth = req.query.reauth === "1";
    if (reauth && !req.user) return void res.redirect(webRedirect("/accedi"));
    const state = randomBytes(24).toString("base64url");
    res.cookie(OAUTH_STATE_COOKIE, reauth ? `${state}.r` : state, { httpOnly: true, secure: env.PUBLIC_BASE_URL.startsWith("https://"), sameSite: "lax", maxAge: 10 * 60_000, path: "/api/auth/google" });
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

  type GoogleClaims = { iss?: string; aud?: string; exp?: number; sub?: string; email?: string; email_verified?: boolean; name?: string; given_name?: string; family_name?: string; hd?: string; nonce?: string };
  /** Scambio del code e controllo dei claims: comune ad accesso e conferma d'identita'. */
  async function googleClaims(code: string, state: string): Promise<{ claims: GoogleClaims & { sub: string } } | { error: string }> {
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
    if (!tokenRes.ok) return { error: "google_token" };
    const { id_token } = (await tokenRes.json()) as { id_token?: string };
    // L'id_token arriva direttamente dall'endpoint token su TLS: la firma non va riverificata (OIDC core §3.1.3.7).
    const claims = JSON.parse(Buffer.from((id_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as GoogleClaims;
    const issOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
    if (!issOk || claims.aud !== env.GOOGLE_OAUTH_CLIENT_ID || !claims.exp || claims.exp * 1000 < Date.now() || !claims.sub || claims.nonce !== sha256(state).slice(0, 32)) {
      return { error: "google_claims" };
    }
    return { claims: { ...claims, sub: claims.sub } };
  }

  r.get("/google/callback", strict, async (req: Request, res) => {
    if (!googleEnabled()) return void res.status(404).json({ error: "feature_disabled" });
    const fail = (code: string) => res.redirect(webRedirect(`/accedi?error=${code}`));
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const rawCookie = req.cookies?.[OAUTH_STATE_COOKIE];
    const dot = typeof rawCookie === "string" ? rawCookie.indexOf(".") : -1;
    const cookieState = typeof rawCookie === "string" && dot >= 0 ? rawCookie.slice(0, dot) : rawCookie;
    const reauth = typeof rawCookie === "string" && dot >= 0 && rawCookie.slice(dot + 1) === "r";
    res.clearCookie(OAUTH_STATE_COOKIE, { path: "/api/auth/google" });
    // Con state e cookie diversi lo scopo non e' affidabile: errore di accesso, mai la pagina di sicurezza.
    if (!state || state !== cookieState) return void fail("google_state");
    // Conferma d'identita': solo l'esito sulla pagina di sicurezza del ruolo; mai utenti, sessioni o collegamenti.
    const reauthEnd = (outcome: "ok" | "errore" | "altro-account") => {
      if (!req.user) return void res.redirect(webRedirect("/accedi"));
      res.redirect(webRedirect(`${req.user.role === "gestore" ? "/gestore/account/sicurezza" : "/account/verifiche"}?conferma=${outcome}`));
    };
    if (!code) return void (reauth ? reauthEnd("errore") : fail("google_state"));
    try {
      const got = await googleClaims(code, state);
      if ("error" in got) return void (reauth ? reauthEnd("errore") : fail(got.error));
      const claims = got.claims;
      if (reauth) {
        if (!req.user) return void reauthEnd("errore");
        const [m] = await db.select({ userId: authMethods.userId }).from(authMethods).where(and(eq(authMethods.type, "google"), eq(authMethods.googleSub, claims.sub)));
        if (!m || m.userId !== req.user.id) return void reauthEnd("altro-account");
        await markReauth(req);
        return void reauthEnd("ok");
      }
      const [byGoogle] = await db.select().from(authMethods).where(and(eq(authMethods.type, "google"), eq(authMethods.googleSub, claims.sub)));
      if (byGoogle) {
        await db.update(authMethods).set({ lastUsedAt: new Date() }).where(eq(authMethods.id, byGoogle.id));
        const cancelled = await cancelPendingDeletion(byGoogle.userId);
        await createSession(req, res, byGoogle.userId);
        return void res.redirect(webRedirect(cancelled ? `/?${DELETION_CANCELLED}` : "/"));
      }
      const email = claims.email?.trim().toLowerCase();
      if (!email) return void fail("google_no_email");
      // Google attesta la casella solo con email_verified + Gmail o Workspace (`hd`): in quel caso vale come verifica.
      const trusted = claims.email_verified === true && (/@(gmail|googlemail)\.com$/.test(email) || Boolean(claims.hd));
      const [existing] = await db.select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.email, email));
      // Email gia' registrata: se Google attesta la casella, Google si collega all'account esistente al primo
      // accesso (docs/02 §1.1); altrimenti, o se l'account ha gia' un altro Google, si rifiuta (niente fusioni non verificate).
      if (existing) {
        if (!trusted) return void fail("google_email_exists");
        const [hasGoogle] = await db.select({ id: authMethods.id }).from(authMethods).where(and(eq(authMethods.userId, existing.id), eq(authMethods.type, "google")));
        if (hasGoogle) return void fail("google_email_exists");
        const now = new Date();
        let recovered = false;
        await db.transaction(async (tx) => {
          if (!existing.emailVerifiedAt) {
            // Chi ha messo la password non ha mai provato la casella, chi arriva da Google si': la password
            // (forse di chi ha pre-registrato l'email altrui) si toglie. Si ricrea da /recupera.
            // Prima di segnare l'email verificata: via anche canali, push, telefono e identita' collegati prima di oggi.
            recovered = await detachUnprovenAccount(tx, existing.id);
            await tx.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, existing.id));
            await tx.delete(authMethods).where(and(eq(authMethods.userId, existing.id), eq(authMethods.type, "password")));
            await linkVerifiedEmail(tx, existing.id, email);
          }
          // dopo la pulizia, che toglie ogni Google collegato prima
          await tx.insert(authMethods).values({ userId: existing.id, type: "google", googleSub: claims.sub!, label: "Google", lastUsedAt: now });
        });
        if (recovered) void wipeRecoveredAccount(existing.id).catch((e) => console.error("[auth] recovered account wipe failed:", (e as Error).message));
        if (!existing.emailVerifiedAt) await destroyUserSessions(existing.id);
        const cancelled = await cancelPendingDeletion(existing.id);
        await createSession(req, res, existing.id);
        return void res.redirect(webRedirect(cancelled ? `/?${DELETION_CANCELLED}` : "/"));
      }
      // account nuovo durante la manutenzione del giocatore (#130): niente creazione, /registrati mostra la pagina di manutenzione
      if (isMaintenance("player")) return void res.redirect(webRedirect("/registrati"));
      const userId = await db.transaction(async (tx) => {
        const [u] = await tx
          .insert(users)
          .values({ role: "player", name: claims.name ?? email.split("@")[0]!, firstName: claims.given_name?.trim() || null, lastName: claims.family_name?.trim() || null, email, emailVerifiedAt: trusted ? new Date() : null, playerTrialStartedAt: new Date(), playerTrialEndsAt: playerTrialEnd(new Date()) })
          .returning({ id: users.id });
        await tx.insert(authMethods).values({ userId: u!.id, type: "google", googleSub: claims.sub!, label: "Google" });
        if (trusted) await linkVerifiedEmail(tx, u!.id, email);
        return u!.id;
      });
      await createSession(req, res, userId);
      res.redirect(webRedirect("/"));
    } catch (e) {
      console.error("[auth] google callback failed:", (e as Error).message);
      if (reauth) return void reauthEnd("errore");
      fail("google_error");
    }
  });

  return r;
}

