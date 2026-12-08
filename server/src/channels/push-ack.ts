/**
 * Conferma di ricezione degli avvisi al gestore (Trello #113): verifiche (`check.request`) e richieste di spostamento
 * (`gestore.move_request`) vanno prima in push; WhatsApp/Telegram parte solo se nessun dispositivo conferma entro
 * `gestorePushAckSeconds` (dispatcher). La conferma e' un marcatore sulla riga dell'outbox (`payload.pushAckAt`).
 * - `signAckToken` / `verifyAckToken`: token senza stato dell'`ackUrl` che il service worker chiama (HMAC su SESSION_SECRET).
 * - `markAlertAcked`: scrive il marcatore (dal service worker o dalla pagina visibile).
 * - `markDeviceAcked`: aggiorna `push_subscriptions.last_ack_at` (stato «affidabile» del dispositivo).
 * - `pushReachable`: un gestore della struttura ha un dispositivo iscritto non «stale» (`isDeviceStale`) o il portale visibile.
 */
import { createHmac } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { managersOf } from "../domain/channels";
import { domainConfig } from "../domain/config";
import { hasPushSender, isPortalVisible } from "./push";
import { safeEqual } from "./secrets";

export type AckKind = "check" | "move";

/** Vita del token: un'ora, come il TTL della push. */
export const ACK_TOKEN_TTL_MS = 3_600_000;

export interface AckTokenData {
  subscriptionId: string;
  kind: AckKind;
  refId: string;
  /** Scadenza in millisecondi epoch. */
  exp: number;
}

const sign = (payload: string) => createHmac("sha256", env.SESSION_SECRET).update(`push-ack:${payload}`).digest("base64url");

export function signAckToken(d: Omit<AckTokenData, "exp"> & { exp?: number }): string {
  const p = Buffer.from(JSON.stringify({ s: d.subscriptionId, k: d.kind, r: d.refId, e: d.exp ?? Date.now() + ACK_TOKEN_TTL_MS })).toString("base64url");
  return `${p}.${sign(p)}`;
}

/** Oltre la scadenza del token (1 h) la conferma del solo dispositivo si accetta ancora per tanto: un dispositivo rimasto spento riprende a risultare affidabile. */
export const ACK_DEVICE_GRACE_MS = 7 * 24 * 3_600_000;

/** Il contenuto del token, o null se la firma non torna, e' scaduto (oltre `graceMs`) o malformato. */
export function verifyAckToken(token: unknown, graceMs = 0): AckTokenData | null {
  if (typeof token !== "string") return null;
  const [p, sig, extra] = token.split(".");
  if (!p || !sig || extra !== undefined || !safeEqual(sig, sign(p))) return null;
  try {
    const d = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as { s?: unknown; k?: unknown; r?: unknown; e?: unknown };
    if (typeof d.s !== "string" || typeof d.r !== "string" || (d.k !== "check" && d.k !== "move") || typeof d.e !== "number" || d.e + graceMs <= Date.now()) return null;
    return { subscriptionId: d.s, kind: d.k, refId: d.r, exp: d.e };
  } catch {
    return null;
  }
}

/**
 * Segna come confermato l'avviso ancora in coda (riga senza canale forzato): `payload.pushAckAt` / `pushAckVia`, una volta sola.
 * Non tocca `next_attempt_at`: il dispatcher chiude la riga alla scadenza dell'attesa.
 */
export async function markAlertAcked(kind: AckKind, refId: string, via: "push" | "page"): Promise<void> {
  const outboxKind = kind === "check" ? "check.request" : "gestore.move_request";
  const key = kind === "check" ? "checkId" : "requestId";
  const marker = JSON.stringify({ pushAckAt: new Date().toISOString(), pushAckVia: via });
  await db.execute(
    sql`update notifications_outbox set payload = payload || ${marker}::jsonb
        where status = 'pending' and channel is null and kind = ${outboxKind}
          and payload->>${key} = ${refId} and payload->>'pushAckAt' is null`,
  );
}

/** Il dispositivo ha ricevuto una push da confermare. */
export async function markDeviceAcked(subscriptionId: string): Promise<void> {
  await db.update(schema.pushSubscriptions).set({ lastAckAt: new Date() }).where(eq(schema.pushSubscriptions.id, subscriptionId));
}

/**
 * Dispositivo «non affidabile»: l'ultima push da confermare e' piu' vecchia dell'attesa e da allora non e' arrivata una conferma.
 * Una sola definizione per lo stato del dispositivo (`/me/push-subscriptions/status`) e per `pushReachable`. Con attesa 0 la funzione e' spenta.
 */
export function isDeviceStale(d: { lastAlertSentAt: Date | null; lastAckAt: Date | null }, ackSeconds: number, now = Date.now()): boolean {
  if (ackSeconds <= 0 || !d.lastAlertSentAt) return false;
  return now - d.lastAlertSentAt.getTime() > ackSeconds * 1000 && (!d.lastAckAt || d.lastAckAt < d.lastAlertSentAt);
}

/** Un gestore della struttura puo' ricevere la push (ha un dispositivo iscritto, o il portale visibile) e il sender e' attivo. */
export async function pushReachable(structureId: string): Promise<boolean> {
  if (!hasPushSender()) return false;
  const managers = await managersOf(structureId);
  if (managers.length === 0) return false;
  if (managers.some((m) => isPortalVisible(m))) return true;
  const rows = await db
    .select({ lastAlertSentAt: schema.pushSubscriptions.lastAlertSentAt, lastAckAt: schema.pushSubscriptions.lastAckAt })
    .from(schema.pushSubscriptions)
    .where(inArray(schema.pushSubscriptions.userId, managers));
  // i dispositivi non affidabili ricevono ancora la push (cosi' possono riprendersi), ma non bastano a trattenere WhatsApp/Telegram
  return rows.some((r) => !isDeviceStale(r, domainConfig.gestorePushAckSeconds));
}
