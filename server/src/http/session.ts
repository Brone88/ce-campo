/**
 * Sessioni a cookie opaco (docs/02 §7.2) e protezione CSRF.
 *
 * - Cookie `cc_session`: 32 byte casuali (base64url), HttpOnly; in DB (`sessions.id`) resta solo lo sha256.
 * - Scadenza scorrevole: ogni accesso oltre SESSION_TOUCH_MS sposta `expires_at` di SESSION_TTL_MS.
 * - Admin: cookie separato `cc_admin`, stesso schema; le sessioni stanno in `idempotency_keys` (scope `admin_session`,
 *   chiave = sha256 del cookie, scadenza = `expires_at`): evita una tabella nuova, la sessione admin non e' un `users`.
 * - CSRF: con cookie di sessione, una richiesta che modifica (non GET/HEAD/OPTIONS) con header `Origin` fuori dalle
 *   origini consentite (WEB_BASE_URL, PUBLIC_BASE_URL, CORS_ORIGINS e l'origine della richiesta stessa) e' rifiutata.
 *   Una richiesta senza `Origin` passa (curl, test, chiamate server-to-server) se `Sec-Fetch-Site` non e' cross-site.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, or, sql } from "drizzle-orm";
import type { CookieOptions, NextFunction, Request, RequestHandler, Response } from "express";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import type { SessionUser } from "./auth";
import { httpError } from "./util";

export const SESSION_COOKIE = "cc_session";
export const ADMIN_COOKIE = "cc_admin";
export const SESSION_TTL_MS = 30 * 24 * 3600_000;
export const ADMIN_TTL_MS = 8 * 3600_000;
/** Validita della conferma d'identita' (password o codice) per cambiare i recapiti. */
export const REAUTH_TTL_MS = 10 * 60_000;
const SESSION_TOUCH_MS = 5 * 60_000;
const ADMIN_IDLE_MS = 60 * 60_000;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const secureCookies = () =>
  env.COOKIE_SAMESITE === "none" || env.PUBLIC_BASE_URL.startsWith("https://") || env.WEB_BASE_URL.startsWith("https://");

export function cookieOptions(maxAgeMs: number): CookieOptions {
  return {
    httpOnly: true,
    secure: secureCookies(),
    sameSite: env.COOKIE_SAMESITE,
    domain: env.COOKIE_DOMAIN,
    path: "/",
    maxAge: maxAgeMs,
  };
}

/* ───────────────────────── Utenti ───────────────────────── */

export async function structureIdsOf(userId: string, tx: Pick<typeof db, "select"> = db): Promise<string[]> {
  const { structures, structureMembers } = schema;
  const rows = await tx
    .select({ id: structures.id })
    .from(structures)
    .leftJoin(structureMembers, eq(structureMembers.structureId, structures.id))
    .where(or(eq(structures.managerUserId, userId), eq(structureMembers.userId, userId)));
  return [...new Set(rows.map((r) => r.id))];
}

export async function sessionUser(userId: string, role: SessionUser["role"]): Promise<SessionUser> {
  return { id: userId, role, structureIds: role === "gestore" ? await structureIdsOf(userId) : [] };
}

/** Crea la sessione e imposta il cookie. */
export async function createSession(req: Request, res: Response, userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(schema.sessions).values({
    id: sha256(token),
    userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    userAgent: req.get("user-agent")?.slice(0, 300) ?? null,
  });
  res.cookie(SESSION_COOKIE, token, cookieOptions(SESSION_TTL_MS));
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(0), maxAge: undefined });
}

export async function destroySession(req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string") await db.delete(schema.sessions).where(eq(schema.sessions.id, sha256(token)));
  clearSessionCookie(res);
}

/** Chiude tutte le sessioni dell'utente (reset password), opzionalmente tenendone una. */
export async function destroyUserSessions(userId: string, exceptToken?: string): Promise<void> {
  const { sessions } = schema;
  await db
    .delete(sessions)
    .where(exceptToken ? and(eq(sessions.userId, userId), sql`${sessions.id} <> ${sha256(exceptToken)}`) : eq(sessions.userId, userId));
}

/** Segna la sessione corrente come appena riconfermata. */
export async function markReauth(req: Request): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== "string" || !token || !req.user) throw httpError(401, "unauthenticated");
  await db
    .update(schema.sessions)
    .set({ reauthAt: new Date() })
    .where(and(eq(schema.sessions.id, sha256(token)), eq(schema.sessions.userId, req.user.id)));
}

/** 403 reauth_required se la sessione corrente non ha una conferma recente (vale solo per quella sessione). */
export async function assertRecentReauth(req: Request): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string" && token && req.user) {
    const [s] = await db
      .select({ at: schema.sessions.reauthAt })
      .from(schema.sessions)
      .where(and(eq(schema.sessions.id, sha256(token)), eq(schema.sessions.userId, req.user.id)));
    if (s?.at && Date.now() - s.at.getTime() <= REAUTH_TTL_MS) return;
  }
  throw httpError(403, "reauth_required");
}

/** Popola `req.user` dal cookie. Mai un errore: senza sessione valida la richiesta resta anonima. */
export const sessionMiddleware: RequestHandler = async (req, res, next) => {
  try {
    const token = req.cookies?.[SESSION_COOKIE];
    if (typeof token === "string" && token) {
      const { sessions, users } = schema;
      const id = sha256(token);
      const [row] = await db
        .select({ s: sessions, role: users.role })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
        .limit(1);
      if (row) {
        req.user = await sessionUser(row.s.userId, row.role);
        req.authViaCookie = true;
        if (Date.now() - row.s.lastSeenAt.getTime() > SESSION_TOUCH_MS) {
          await db
            .update(sessions)
            .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
            .where(eq(sessions.id, id));
          // the cookie slides with the DB expiry, same attributes
          res.cookie(SESSION_COOKIE, token, cookieOptions(SESSION_TTL_MS));
        }
      }
    }
    next();
  } catch (e) {
    next(e);
  }
};

/* ───────────────────────── Admin ───────────────────────── */

export async function createAdminSession(res: Response, email: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(schema.idempotencyKeys).values({
    key: `admin_session:${sha256(token)}`,
    scope: "admin_session",
    response: { email, lastSeenAt: Date.now() },
    expiresAt: new Date(Date.now() + ADMIN_TTL_MS),
  });
  res.cookie(ADMIN_COOKIE, token, cookieOptions(ADMIN_TTL_MS));
}

export async function destroyAdminSession(req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[ADMIN_COOKIE];
  if (typeof token === "string") {
    await db.delete(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, `admin_session:${sha256(token)}`));
  }
  res.clearCookie(ADMIN_COOKIE, { ...cookieOptions(0), maxAge: undefined });
}

/** Popola `req.admin`. Scadenza per inattivita' (ADMIN_IDLE_MS) oltre al tetto assoluto. */
export const adminSessionMiddleware: RequestHandler = async (req, _res, next) => {
  try {
    const token = req.cookies?.[ADMIN_COOKIE];
    if (typeof token === "string" && token) {
      const { idempotencyKeys: k } = schema;
      const key = `admin_session:${sha256(token)}`;
      const [row] = await db
        .select()
        .from(k)
        .where(and(eq(k.key, key), eq(k.scope, "admin_session"), gt(k.expiresAt, new Date())))
        .limit(1);
      const data = row?.response as { email?: string; lastSeenAt?: number } | null | undefined;
      if (row && data?.email) {
        if (Date.now() - (data.lastSeenAt ?? 0) > ADMIN_IDLE_MS) {
          await db.delete(k).where(eq(k.key, key));
        } else {
          req.admin = { email: data.email };
          req.authViaCookie = true;
          await db.update(k).set({ response: { ...data, lastSeenAt: Date.now() } }).where(eq(k.key, key));
        }
      }
    }
    next();
  } catch (e) {
    next(e);
  }
};

/* ───────────────────────── CSRF ───────────────────────── */

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function allowedOrigins(req?: Request): Set<string> {
  const set = new Set<string>();
  for (const u of [env.WEB_BASE_URL, env.PUBLIC_BASE_URL, ...env.CORS_ORIGINS.split(",")]) {
    const o = u.trim() && originOf(u.trim());
    if (o) set.add(o);
  }
  if (req) set.add(`${req.protocol}://${req.get("host")}`);
  return set;
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Cookie auth + metodo che modifica => l'origine deve essere consentita. Si applica anche con SameSite=none, dove il
 * cookie viaggia cross-site e l'`Origin` e' l'unica difesa.
 */
export const csrfProtection: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (SAFE.has(req.method)) return next();
  const hasCookie = Boolean(req.cookies?.[SESSION_COOKIE] || req.cookies?.[ADMIN_COOKIE]);
  if (!hasCookie) return next();
  const origin = req.get("origin");
  if (origin) {
    if (!allowedOrigins(req).has(origin)) return void res.status(403).json({ error: "csrf_origin_not_allowed" });
    return next();
  }
  if (req.get("sec-fetch-site") === "cross-site") return void res.status(403).json({ error: "csrf_cross_site" });
  next();
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** true se l'autenticazione e' venuta da un cookie (non dallo shortcut di sviluppo). */
      authViaCookie?: boolean;
    }
  }
}
