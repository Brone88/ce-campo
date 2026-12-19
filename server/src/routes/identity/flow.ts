/**
 * Binding dell'identita (SPID/CIE) alla sessione utente (docs/02 §2.2, REG §7).
 * Il codice fiscale non viene mai salvato ne loggato: si calcola subito HMAC-SHA256(SPID_IDENTITY_SECRET)
 * e in `verifications` restano solo l'hash, nome e cognome.
 *
 * Righe `verifications` (kind = identity):
 *   pending: target `pending:<sha256 cookie>`, userId = utente della sessione che ha avviato il flusso
 *   result : target `result:<sha256 resultToken>`, codeHash = identityHash, meta = { name, familyName, relayState }
 *
 * L'esito vale solo per il tentativo che l'ha chiesto: il proxy aggiunge a /spid/login un RelayState ricavato dal cookie,
 * l'IdP lo restituisce, l'adapter lo riporta con l'esito e `completeIdentity` lo confronta col cookie. Senza, il link
 * finale di un altro (con la sua identita') verrebbe collegato all'account di chi lo apre.
 */
import { createHmac, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { and, eq, gt, isNull } from "drizzle-orm";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";
import { inShortOperation } from "../../channels/ops";
import { safeEqual, sha256Hex } from "../../channels/secrets";

const { verifications: v, users } = schema;
export const IDENTITY_TTL_MS = 10 * 60_000;
export const PENDING_COOKIE = "identity_pending";

export type IdentityMethod = "SPID" | "CIE";

/**
 * Utente autenticato. Il middleware di sessione (task 5) deve valorizzare `req.user = { id }`.
 * Il middleware di sessione (src/http/session.ts) valorizza `req.user`.
 */
export type AuthedRequest = Request;


export function identityHash(fiscalNumber: string): string {
  const secret = env.SPID_IDENTITY_SECRET ?? env.SESSION_SECRET;
  return createHmac("sha256", secret).update(fiscalNumber.trim().toUpperCase()).digest("hex");
}

/** RelayState del tentativo: non rivela il cookie ne' il suo hash salvato nel db (64 caratteri, SAML ne ammette 80). */
export const relayStateOf = (cookieToken: string): string => sha256Hex(`relay:${cookieToken}`);

export const webUrl = (ok: boolean) => `${env.WEB_BASE_URL.replace(/\/$/, "")}/verifiche?identity=${ok ? "ok" : "error"}`;
const secureCookie = () => env.PUBLIC_BASE_URL.startsWith("https://");

export function requireUser(req: Request, res: Response): string | null {
  const id = (req as AuthedRequest).user?.id;
  if (!id) {
    res.status(401).json({ error: "unauthenticated" });
    return null;
  }
  return id;
}

/** Crea il tentativo e il cookie; ritorna true se avviato. */
export async function beginIdentity(req: Request, res: Response, method: IdentityMethod): Promise<boolean> {
  const userId = requireUser(req, res);
  if (!userId) return false;
  const token = randomBytes(32).toString("hex");
  await db.insert(v).values({
    userId,
    kind: "identity",
    method: method.toLowerCase(),
    target: `pending:${sha256Hex(token)}`,
    expiresAt: new Date(Date.now() + IDENTITY_TTL_MS),
  });
  res.cookie(PENDING_COOKIE, token, { httpOnly: true, secure: secureCookie(), sameSite: "lax", path: "/", maxAge: IDENTITY_TTL_MS });
  return true;
}

/** Salva l'esito del provider (l'adapter chiama l'endpoint interno). */
export async function storeIdentityResult(
  method: IdentityMethod,
  r: { resultToken: string; relayState?: string; name?: string; familyName?: string; fiscalNumber: string },
): Promise<void> {
  await db.insert(v).values({
    userId: null,
    kind: "identity",
    method: method.toLowerCase(),
    target: `result:${sha256Hex(r.resultToken)}`,
    codeHash: identityHash(r.fiscalNumber),
    meta: { name: r.name ?? null, familyName: r.familyName ?? null, relayState: r.relayState ?? null },
    expiresAt: new Date(Date.now() + IDENTITY_TTL_MS),
  });
}

/** Ritorno dall'adapter: lega l'identita all'utente della sessione e rimanda al FE. */
export async function completeIdentity(req: Request, res: Response, method: IdentityMethod): Promise<void> {
  const sessionUser = (req as AuthedRequest).user?.id;
  const cookieToken = (req as Request & { cookies?: Record<string, string> }).cookies?.[PENDING_COOKIE];
  const resultToken = typeof req.query.result === "string" ? req.query.result : "";
  res.clearCookie(PENDING_COOKIE, { path: "/" });
  const fail = () => res.redirect(webUrl(false));
  if (!sessionUser || !cookieToken || !resultToken) return fail();

  try {
    const ok = await inShortOperation(
      { type: "verification", userId: sessionUser, actorRole: "player", channel: "system" },
      () =>
        db.transaction(async (tx) => {
          const now = new Date();
          const [pending] = await tx
            .update(v)
            .set({ consumedAt: now })
            .where(and(eq(v.kind, "identity"), eq(v.target, `pending:${sha256Hex(cookieToken)}`), isNull(v.consumedAt), gt(v.expiresAt, now)))
            .returning({ userId: v.userId });
          if (!pending || pending.userId !== sessionUser) return false;
          const [result] = await tx
            .update(v)
            .set({ consumedAt: now })
            .where(and(eq(v.kind, "identity"), eq(v.target, `result:${sha256Hex(resultToken)}`), isNull(v.consumedAt), gt(v.expiresAt, now)))
            .returning({ hash: v.codeHash, meta: v.meta });
          if (!result?.hash) return false;
          const relayState = (result.meta as { relayState?: unknown } | null)?.relayState;
          if (typeof relayState !== "string" || !safeEqual(relayState, relayStateOf(cookieToken))) return false;
          // Un hash gia associato a un altro account viola users_identity_hash_uq: conflitto, nessuna riassegnazione.
          await tx.update(users).set({ identityHash: result.hash, identityVerifiedAt: now, identityMethod: method }).where(eq(users.id, sessionUser));
          return true;
        }),
      (r) => r,
    );
    res.redirect(webUrl(ok));
  } catch (e) {
    console.error(`[identity] ${method} complete failed:`, (e as Error).message.slice(0, 120));
    fail();
  }
}
