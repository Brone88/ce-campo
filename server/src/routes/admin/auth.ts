/** /admin/api/auth/* — email + password (timing-safe) + TOTP, sessione admin separata (docs/06 §3). */
import { createHmac } from "node:crypto";
import { Router } from "express";
import { AdminLoginSchema, AdminMfaSchema } from "@cecampo/shared";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";
import { safeEqual, sha256Hex } from "../../channels/secrets";
import type { AppOptions } from "../../http/options";
import { limiter } from "../../http/ratelimit";
import { createAdminSession, destroyAdminSession } from "../../http/session";
import { verifyTotp } from "../../http/totp";
import { clientIp, HttpError, parse } from "../../http/util";

export const adminError = (status: number, code: string, message = code, fields?: unknown) =>
  new HttpError(status, { error: { code, message, ...(fields ? { fields } : {}) } });

const MFA_TTL_MS = 5 * 60_000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
const attempts = new Map<string, { fails: number; lockedUntil: number }>();

/** Solo per i test: azzera i blocchi temporanei. */
export const resetAdminLockouts = () => attempts.clear();

const configured = () => Boolean(env.ADMIN_EMAIL && env.ADMIN_PASSWORD && env.ADMIN_TOTP_SECRET);

const sign = (payload: string) => createHmac("sha256", env.SESSION_SECRET).update(`admin-mfa|${payload}`).digest("base64url");
const mfaToken = (email: string) => {
  const p = Buffer.from(JSON.stringify({ email, exp: Date.now() + MFA_TTL_MS })).toString("base64url");
  return `${p}.${sign(p)}`;
};
function readMfaToken(token: string): string | null {
  const [p, sig] = token.split(".");
  if (!p || !sig || !safeEqual(sig, sign(p))) return null;
  try {
    const d = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as { email?: string; exp?: number };
    return d.email && d.exp && d.exp > Date.now() ? d.email : null;
  } catch {
    return null;
  }
}

async function auditLogin(email: string, success: boolean, ip: string, step: "password" | "mfa") {
  await db
    .insert(schema.eventsAudit)
    .values({ type: success ? "admin.login" : "admin.login_failed", actorRole: "admin", entityType: "admin", payload: { email, step, ip } })
    .catch(() => undefined);
}

export function adminAuthRouter(opts: AppOptions): Router {
  const r = Router();
  const loginLimit = limiter(opts.rateLimit, 15 * 60_000, 30);

  function checkLock(ip: string) {
    const a = attempts.get(ip);
    if (a && a.lockedUntil > Date.now()) throw adminError(429, "locked", "Troppi tentativi. Riprova più tardi.");
  }
  function fail(ip: string) {
    const a = attempts.get(ip) ?? { fails: 0, lockedUntil: 0 };
    a.fails += 1;
    if (a.fails >= MAX_FAILS) {
      a.lockedUntil = Date.now() + LOCK_MS;
      a.fails = 0;
    }
    attempts.set(ip, a);
  }

  r.post("/login", loginLimit, async (req, res) => {
    // Senza ADMIN_EMAIL, ADMIN_PASSWORD o ADMIN_TOTP_SECRET l'accesso e' rifiutato: nessun codice fisso.
    if (!configured()) throw adminError(503, "admin_not_configured", "L'amministrazione non è configurata.");
    const ip = clientIp(req);
    checkLock(ip);
    const b = parse(AdminLoginSchema, req.body);
    const okEmail = safeEqual(sha256Hex(b.email), sha256Hex(env.ADMIN_EMAIL!.trim().toLowerCase()));
    const okPass = safeEqual(sha256Hex(b.password), sha256Hex(env.ADMIN_PASSWORD!));
    if (!(okEmail && okPass)) {
      fail(ip);
      await auditLogin(b.email, false, ip, "password");
      throw adminError(401, "invalid_credentials", "Email o password non corrette.");
    }
    res.json({ mfaRequired: true, mfaToken: mfaToken(b.email) });
  });

  r.post("/mfa", loginLimit, async (req, res) => {
    if (!configured()) throw adminError(503, "admin_not_configured");
    const ip = clientIp(req);
    checkLock(ip);
    const b = parse(AdminMfaSchema, req.body);
    const email = readMfaToken(b.mfaToken);
    if (!email) throw adminError(401, "invalid_mfa_token", "Sessione di accesso scaduta.");
    if (!verifyTotp(env.ADMIN_TOTP_SECRET!, b.code)) {
      fail(ip);
      await auditLogin(email, false, ip, "mfa");
      throw adminError(401, "invalid_code", "Codice errato.");
    }
    attempts.delete(ip);
    await createAdminSession(res, email);
    await auditLogin(email, true, ip, "mfa");
    res.json({ email });
  });

  r.post("/logout", async (req, res) => {
    await destroyAdminSession(req, res);
    res.json({ ok: true });
  });

  r.get("/me", (req, res) => {
    if (!req.admin) throw adminError(req.user ? 403 : 401, req.user ? "forbidden" : "admin_unauthenticated");
    res.json({ email: req.admin.email });
  });

  return r;
}

/** Stato di configurazione per `/admin/accesso` (nessun segreto). */
export const adminConfigured = configured;
