/**
 * Web Push (docs/02 §4, 04 §7). `setupWebPush()` registra il sender reale nel hook `channels/push.ts`.
 * - Giocatore: il dispatcher dell'outbox chiama gia' `sendPush` per le notifiche player.* (sempre, anche con SSE aperto).
 * - Gestore: questo modulo ascolta il bus. `booking.committed`, `move.requested` e `check.created`: push solo se il portale non
 *   e' VISIBILE su nessun dispositivo dell'utente (`isVisible`, presenza di 45 s); connesso ma nascosto (app in background,
 *   anche su iPhone dove l'SSE resta aperto), scaduto o senza id scheda vale come non visibile. `check.created` e'
 *   push solo se la verifica e' ancora in attesa e non iniziata (riletta prima di ogni invio). Tutte con `urgency: "high"`.
 * - Conferma di ricezione (Trello #113): le push di `check.created` e `move.requested` portano `ack` e, per ogni iscrizione,
 *   un `ackUrl` assoluto (`PUBLIC_BASE_URL/api/push/ack?t=<token>`) che il service worker chiama appena la mostra; l'invio
 *   riuscito scrive `last_alert_sent_at`. Senza conferma entro `gestorePushAckSeconds` il dispatcher manda WhatsApp/Telegram.
 * Senza VAPID_* e' un no-op: nessun sender registrato.
 */
import { desc, eq, inArray } from "drizzle-orm";
import { isPushEndpoint } from "@cecampo/shared";
import webpush from "web-push";
import { brand, env, features } from "../config/env";
import { db, schema } from "../db/client";
import { renderNotification } from "../channels/templates";
import { sendPush, setPushSender, type PushPayload } from "../channels/push";
import { signAckToken } from "../channels/push-ack";
import { managersOf } from "../domain/channels";
import { bus, type RealtimeEvent } from "../domain/ports";
import { recordUsage, runInOperation, type OperationContext } from "../metering";
import { isVisible } from "./events";

export interface PushSubscriptionLike {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
/** Opzioni di ogni invio: un'ora di vita e urgenza alta, cosi' iOS/Android recapitano subito anche a schermo spento; `timeout` = inattivita' del socket. */
export const WEB_PUSH_OPTIONS = { TTL: 3600, urgency: "high", timeout: 10_000 } as const;
export type WebPushOptions = { TTL: number; urgency: "very-low" | "low" | "normal" | "high"; timeout: number };
/** Limite complessivo di un invio: il `timeout` di web-push riparte a ogni byte ricevuto, questo no. */
export const pushLimits = { sendDeadlineMs: 15_000 };
/** Iscrizioni per utente: oltre, si toglie quella in disuso da piu' tempo. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;
/** Il trasporto riceve le opzioni dell'invio: quello vero le passa a `web-push`, quelli dei test le possono controllare. */
export type WebPushTransport = (sub: PushSubscriptionLike, payload: string, options: WebPushOptions) => Promise<void>;

let transport: WebPushTransport | null = null;
/** Sostituibile nei test. */
export function setWebPushTransport(t: WebPushTransport | null) {
  transport = t;
}

const { pushSubscriptions: subs } = schema;

async function withDeadline(send: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      send,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function sendToUser(userId: string, payload: PushPayload): Promise<void> {
  const send = transport;
  if (!send) return;
  const all = await db.select().from(subs).where(eq(subs.userId, userId)).orderBy(desc(subs.createdAt));
  // righe salvate prima del controllo all'iscrizione: mai un invio verso un host che non e' un servizio push
  const bad = all.filter((r) => !isPushEndpoint(r.endpoint));
  if (bad.length > 0) await db.delete(subs).where(inArray(subs.id, bad.map((r) => r.id)));
  const rows = all.filter((r) => isPushEndpoint(r.endpoint)).slice(0, MAX_PUSH_SUBSCRIPTIONS);
  const base = { title: payload.title, body: payload.body, url: payload.url ?? "/", tag: payload.tag };
  const apiBase = env.PUBLIC_BASE_URL.replace(/\/$/, "");
  // in parallelo: un dispositivo lento non ritarda gli altri
  const sendOne = async (r: (typeof rows)[number]) => {
    // per-dispositivo: il token lega la conferma alla sua iscrizione
    const body = JSON.stringify(payload.ack ? { ...base, ackUrl: `${apiBase}/api/push/ack?t=${signAckToken({ subscriptionId: r.id, kind: payload.ack.kind, refId: payload.ack.id })}` } : base);
    // l'istante si prende prima dell'invio: una conferma veloce non deve risultare precedente a `last_alert_sent_at`
    const at = new Date();
    try {
      await withDeadline(send({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, body, { ...WEB_PUSH_OPTIONS }), pushLimits.sendDeadlineMs);
      await db.update(subs).set({ lastOkAt: at, ...(payload.ack ? { lastAlertSentAt: at } : {}) }).where(eq(subs.id, r.id));
      await recordUsage({ provider: "push", metric: "push_sent", quantity: 1, unit: "push", zeroCostIfNoPrice: true }, { userId, actorRole: "system", channel: "system" }).catch(
        () => undefined,
      );
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await db.delete(subs).where(eq(subs.id, r.id));
      else console.error("[push] send failed:", (e as Error).message);
    }
  };
  await Promise.all(rows.map(sendOne));
}

/** Operazione a cui attribuire il push (la verifica o il commit che lo ha causato); senza, il wrapper ne apre una libera. */
async function operationFor(col: "checkId" | "bookingId", id: string, types: string[]): Promise<OperationContext | undefined> {
  const { operations } = schema;
  const rows = await db.select({ id: operations.id, type: operations.type }).from(operations).where(eq(operations[col], id));
  const op = rows.find((r) => types.includes(r.type)) ?? rows[0];
  return op ? { operationId: op.id, type: op.type } : undefined;
}
const inOp = <T>(ctx: OperationContext | undefined, fn: () => Promise<T>) => (ctx ? runInOperation(ctx, fn) : fn());

async function onEvent(e: RealtimeEvent): Promise<void> {
  if (e.type === "check.created") {
    const { availabilityChecks: c, structures } = schema;
    const [row] = await db
      .select({ c, structureName: structures.name })
      .from(c)
      .innerJoin(structures, eq(structures.id, c.structureId))
      .where(eq(c.id, e.checkId));
    if (!row || row.c.status !== "CHECKING" || row.c.startAt <= new Date()) return;
    const r = renderNotification("check.request", {
      checkId: e.checkId,
      structureName: row.structureName,
      footballType: row.c.footballType,
      startAt: row.c.startAt.toISOString(),
      endAt: row.c.endAt.toISOString(),
    }, brand);
    const ctx = await operationFor("checkId", e.checkId, ["availability_check"]);
    for (const userId of await managersOf(e.structureId)) {
      if (isVisible(userId)) continue;
      // right before sending: the check may have been answered or started while the previous manager was served
      const [now] = await db.select({ status: c.status, startAt: c.startAt }).from(c).where(eq(c.id, e.checkId));
      if (!now || now.status !== "CHECKING" || now.startAt <= new Date()) return;
      if (isVisible(userId)) continue;
      await inOp(ctx, () => sendPush(userId, { title: r.title, body: r.text.split("\n").slice(1, 3).join(" · "), url: `/gestore/calendario?verifica=${e.checkId}`, tag: `check:${e.checkId}`, ack: { kind: "check", id: e.checkId } }));
    }
  } else if (e.type === "move.requested") {
    // the player asks to move the game: like a check, the gestore is told unless the portal is visible
    const { changeRequests, bookings, fields, structures, users } = schema;
    const [row] = await db
      .select({ r: changeRequests, code: bookings.code, fieldName: fields.name, structureName: structures.name, playerName: users.name })
      .from(changeRequests)
      .innerJoin(bookings, eq(bookings.id, changeRequests.bookingId))
      .innerJoin(fields, eq(fields.id, changeRequests.fromFieldId))
      .innerJoin(structures, eq(structures.id, changeRequests.structureId))
      .leftJoin(users, eq(users.id, changeRequests.requestedByUserId))
      .where(eq(changeRequests.id, e.requestId));
    if (!row || row.r.status !== "pending") return;
    const r = renderNotification("gestore.move_request", {
      requestId: e.requestId,
      code: row.code,
      structureName: row.structureName,
      fieldName: row.fieldName,
      startAt: row.r.fromStartAt.toISOString(),
      endAt: row.r.fromEndAt.toISOString(),
      toStartAt: row.r.toStartAt.toISOString(),
      toEndAt: row.r.toEndAt.toISOString(),
      counterpartName: row.playerName,
    }, brand);
    const ctx = await operationFor("bookingId", row.r.bookingId, ["booking_commit"]);
    for (const userId of await managersOf(e.structureId)) {
      if (isVisible(userId)) continue;
      await inOp(ctx, () => sendPush(userId, { title: r.title, body: r.text.split("\n").slice(1, 5).join(" · "), url: `/gestore/prenotazioni/${row.r.bookingId}`, tag: `move:${e.requestId}`, ack: { kind: "move", id: e.requestId } }));
    }
  } else if (e.type === "booking.committed") {
    // born from the gestore's own «sì»: the reply to it already carried the confirmation
    if (e.silent) return;
    const { bookings, fields, structures } = schema;
    const [row] = await db
      .select({ b: bookings, fieldName: fields.name, structureName: structures.name })
      .from(bookings)
      .innerJoin(fields, eq(fields.id, bookings.fieldId))
      .innerJoin(structures, eq(structures.id, bookings.structureId))
      .where(eq(bookings.id, e.bookingId));
    if (!row) return;
    const r = renderNotification("booking.notice", {
      code: row.b.code,
      structureName: row.structureName,
      fieldName: row.fieldName,
      startAt: row.b.startAt.toISOString(),
      endAt: row.b.endAt.toISOString(),
    }, brand);
    const ctx = await operationFor("bookingId", e.bookingId, ["booking_notice", "booking_commit"]);
    for (const userId of await managersOf(e.structureId)) {
      if (isVisible(userId)) continue;
      await inOp(ctx, () => sendPush(userId, { title: r.title, body: r.text.split("\n").slice(1, 4).join(" · "), url: `/gestore/prenotazioni/${e.bookingId}`, tag: `booking:${e.bookingId}` }));
    }
  }
}

let unsubscribe: (() => void) | null = null;

/** Registra sender e ascolto del bus. Idempotente. Ritorna false se VAPID non e' configurato. */
export function setupWebPush(): boolean {
  if (unsubscribe) return true;
  if (!features.providers.push && !transport) return false;
  if (!transport) {
    webpush.setVapidDetails(env.VAPID_SUBJECT!, env.VAPID_PUBLIC_KEY!, env.VAPID_PRIVATE_KEY!);
    transport = async (sub, payload, options) => {
      await webpush.sendNotification(sub, payload, options);
    };
  }
  setPushSender((userId, payload) => sendToUser(userId, payload));
  unsubscribe = bus.subscribe((e) => {
    onEvent(e).catch((err) => console.error("[push] bridge failed:", (err as Error).message));
  });
  return true;
}

export function teardownWebPush() {
  unsubscribe?.();
  unsubscribe = null;
  setPushSender(null);
}
