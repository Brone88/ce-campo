/** /admin/api/auth/* — email + password (timing-safe) + TOTP, sessione admin separata (docs/06 §3). */
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { Router } from "express";
import { AdminLoginSchema, AdminMfaSchema } from "@cecampo/shared";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";
import { safeEqual, sha256Hex } from "../../channels/secrets";
import type { AppOptions } from "../../http/options";
import { limiter } from "../../http/ratelimit";
import { createAdminSession, destroyAdminSession } from "../../http/session";
import { matchTotpStep } from "../../http/totp";
import { clientIp, HttpError, parse } from "../../http/util";

export const adminError = (status: number, code: string, message = code, fields?: unknown) =>
  new HttpError(status, { error: { code, message, ...(fields ? { fields } : {}) } });

const MFA_TTL_MS = 5 * 60_000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
const MAX_TRACKED_IPS = 10_000;
/** Tentativi per IP; `at` = ultimo errore. Si svuota da sola (`trackAttempt`) e non supera MAX_TRACKED_IPS. */
const attempts = new Map<string, { fails: number; lockedUntil: number; at: number }>();

/** Stato del secondo fattore in `idempotency_keys`, una riga per segreto: ruotare il segreto riparte da zero. */
const { idempotencyKeys } = schema;
const MFA_MAX_FAILS = 10;
const MFA_WINDOW_MS = 15 * 60_000;
const mfaStateKey = () => `admin_mfa:${sha256Hex(env.ADMIN_TOTP_SECRET ?? "").slice(0, 32)}`;
type MfaState = { lastStep?: number; fails?: number[] };

/** Solo per i test: azzera i blocchi temporanei e l'ultimo codice accettato. */
export async function resetAdminLockouts(): Promise<void> {
  attempts.clear();
  await db.delete(idempotencyKeys).where(eq(idempotencyKeys.key, mfaStateKey()));
}

/**
 * Controllo del codice con la riga di stato bloccata: tentativi paralleli si mettono in fila. Dopo 10 errori in 15
 * minuti, da qualunque IP, il secondo fattore e' rifiutato finche' il piu' vecchio non esce dalla finestra (ci arriva
 * solo chi ha la password giusta, quindi nessun altro puo' provocare il blocco). Ogni passo TOTP vale una volta sola.
 */
async function checkMfaCode(code: string): Promise<"ok" | "invalid" | "locked"> {
  const key = mfaStateKey();
  return db.transaction(async (tx) => {
    await tx.insert(idempotencyKeys).values({ key, scope: "admin_mfa", response: {} }).onConflictDoNothing();
    const [row] = await tx.select({ state: idempotencyKeys.response }).from(idempotencyKeys).where(eq(idempotencyKeys.key, key)).for("update");
    const state = (row?.state ?? {}) as MfaState;
    const now = Date.now();
    const fails = (state.fails ?? []).filter((at) => at > now - MFA_WINDOW_MS);
    if (fails.length >= MFA_MAX_FAILS) return "locked" as const;
    const step = matchTotpStep(env.ADMIN_TOTP_SECRET!, code, now);
    const ok = step !== null && step > (state.lastStep ?? 0);
    if (!ok) fails.push(now);
    if (fails.length >= MFA_MAX_FAILS) console.error("[admin] secondo fattore bloccato: troppi codici errati con la password giusta");
    await tx.update(idempotencyKeys).set({ response: { ...state, fails, ...(ok ? { lastStep: step } : {}) } }).where(eq(idempotencyKeys.key, key));
    return ok ? ("ok" as const) : ("invalid" as const);
  });
}

function trackAttempt(ip: string, a: { fails: number; lockedUntil: number; at: number }) {
  attempts.delete(ip); // reinserito in coda: la mappa resta ordinata dal meno recente
  attempts.set(ip, a);
  for (const [k, x] of attempts) {
    if (attempts.size <= MAX_TRACKED_IPS && x.at > Date.now() - LOCK_MS) break;
    attempts.delete(k);
  }
}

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
    const prev = attempts.get(ip);
    const a = prev && prev.at > Date.now() - LOCK_MS ? prev : { fails: 0, lockedUntil: 0, at: 0 };
    a.at = Date.now();
    a.fails += 1;
    if (a.fails >= MAX_FAILS) {
      a.lockedUntil = Date.now() + LOCK_MS;
      a.fails = 0;
    }
    trackAttempt(ip, a);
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
    const outcome = await checkMfaCode(b.code);
    if (outcome === "locked") throw adminError(429, "locked", "Troppi tentativi. Riprova più tardi.");
    if (outcome === "invalid") {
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
