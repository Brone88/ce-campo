/**
 * Ports between the domain (task 3) and delivery: channels/outbox (task 2) and realtime (task 5).
 *
 * - The domain NEVER calls a provider directly. It writes `notifications_outbox` rows via
 *   `enqueueNotification` inside its own transaction, and publishes realtime events via `bus`.
 * - The outbox dispatcher (task 2, src/channels/dispatcher.ts) reads pending rows, resolves the
 *   recipient's channel and sends; SSE/push (task 5) subscribe to `bus`.
 */
import { EventEmitter } from "node:events";
import type { Db } from "../db/client";
import { schema } from "../db/client";
import { and, eq } from "drizzle-orm";
import { currentOperation } from "../metering";

/** Notification kinds produced by the domain. Payloads carry ids + display data, never secrets. */
export type NotificationKind =
  | "check.request" // anonymous availability question to the gestore (docs/03 §2)
  | "check.fallback_call" // phone fallback for an unanswered check (D2)
  | "booking.notice" // «Prenotazione effettuata» to the gestore, preferred channel; a provider rejection retries on the other message channels (Trello #41)
  | "player.booked" // to the player: booking done (auto)
  | "player.option_available" // to the player: «Vuoi prenotare? Sì / No» (manual alternative)
  | "player.option_lost" // option no longer available
  | "player.search_exhausted" // UC10
  | "player.conflict" // UC17: problem reported by the structure
  | "player.booking_note" // Trello #79: notice from the structure on a booking (does not cancel it)
  | "gestore.conflict_ack" // UC17 confirmation to the gestore
  | "gestore.booking_cancelled" // Trello #79: the player cancelled their booking (message, or an informational call when the phone is the primary channel)
  | "gestore.move_request" // Trello #79/#80: the player asks to move the game (the booking stays as it is until the gestore answers)
  | "player.move_request" // Trello #79/#80 S7: the gestore asks the player to move the game (the booking stays as it is until the player answers)
  | "gestore.move_result" // Trello #79/#80 S7: outcome of a move request of the gestore (message, or an informational call when the phone is the primary channel)
  | "player.move_result" // Trello #79/#80: outcome of a move request to the requester (accepted / declined / expired); also to the player when the structure's proposal closes unanswered (`requestedBy: "gestore"`: withdrawn / unavailable / expired)
  | "player.trial_ended" // Trello #115: the player's trial ended, the account moved to the free plan (no WhatsApp)
  | "gestore.trial_ending" // Trello #115: the structure's trial enters its last days (sent once)
  | "gestore.trial_expired" // Trello #115: the structure's trial expired
  | "player.payment_failed" // Trello #116: the renewal of the paid plan could not be charged (once per invoice)
  | "gestore.payment_failed" // Trello #116: the renewal of the structure's subscription could not be charged
  | "player.subscription_ended" // Trello #116: the paid plan ended, the account moved to the free plan
  | "gestore.subscription_ended" // Trello #116: the structure's subscription ended, the service is suspended
  | "player.price_change" // Trello #116: the monthly price changes from the next renewal
  | "gestore.price_change" // Trello #116: the monthly price of the subscription changes from the next renewal
  | "move.fallback_call"; // Trello #79/#80 S6b: phone fallback to the counterpart of an unanswered move request (phone channel only)

export interface NotificationInput {
  kind: NotificationKind;
  userId?: string | null; // recipient user (player or gestore)
  structureId?: string | null;
  bookingId?: string | null;
  /** Forced channel (e.g. "phone" for fallback calls); otherwise the dispatcher resolves the preferred one. */
  channel?: string | null;
  payload: Record<string, unknown>;
  /** Earliest send time (call windows, retries). */
  notBefore?: Date;
}

type Tx = Pick<Db, "insert" | "select">;

/** Operations a notification to a player may be billed to (docs/07 §5.1-5.2). */
const PLAYER_BILLABLE_OPS = new Set(["search", "booking_commit", "conflict"]);

/**
 * Operation a notification is billed to. Gestore/system kinds: the current one. Player kinds never inherit
 * a foreign ambient operation (a gestore chat turn, a shared availability_check, an external event, another
 * player's search): the current op is kept only if it is a search/commit/conflict of THIS booking or search;
 * otherwise `player.conflict` goes to the booking's conflict, then the booking's commit, then the search.
 * null lets the dispatcher fall back (conversation_free).
 */
async function billingOperationId(tx: Tx, n: NotificationInput): Promise<string | null> {
  const cur = currentOperation();
  if (!n.kind.startsWith("player.")) return cur?.operationId ?? null;
  const { operations } = schema;
  const bookingId = n.bookingId ?? null;
  const searchId = typeof n.payload.searchId === "string" ? n.payload.searchId : null;
  if (cur && PLAYER_BILLABLE_OPS.has(cur.type)) {
    const [op] = await tx
      .select({ bookingId: operations.bookingId, searchId: operations.searchId })
      .from(operations)
      .where(eq(operations.id, cur.operationId))
      .limit(1);
    if (op && ((bookingId && op.bookingId === bookingId) || (searchId && op.searchId === searchId))) return cur.operationId;
  }
  const find = async (type: "conflict" | "booking_commit" | "search", col: "bookingId" | "searchId", id: string) =>
    (await tx.select({ id: operations.id }).from(operations).where(and(eq(operations.type, type), eq(operations[col], id))).limit(1))[0]?.id;
  if (bookingId) {
    const id = (n.kind === "player.conflict" && (await find("conflict", "bookingId", bookingId))) || (await find("booking_commit", "bookingId", bookingId));
    if (id) return id;
  }
  return (searchId && (await find("search", "searchId", searchId))) || null;
}

export async function enqueueNotification(tx: Tx, n: NotificationInput): Promise<void> {
  await tx.insert(schema.notificationsOutbox).values({
    kind: n.kind,
    userId: n.userId ?? null,
    structureId: n.structureId ?? null,
    bookingId: n.bookingId ?? null,
    channel: n.channel ?? null,
    payload: { ...n.payload, operationId: await billingOperationId(tx, n) },
    nextAttemptAt: n.notBefore ?? new Date(),
  });
}

/** Realtime events (docs/04 §6). Publish AFTER the transaction commits. */
export type RealtimeEvent =
  | { type: "search.updated"; userId: string; searchId: string }
  | { type: "option.updated"; userId: string; searchId: string; optionId: string }
  | { type: "booking.committed"; userId: string; bookingId: string; structureId: string; silent?: boolean }
  | { type: "check.created"; structureId: string; checkId: string }
  /** A check left CHECKING (answered, cancelled, expired, deleted) or got a «sì» awaiting its field: the portal refetches. */
  | { type: "check.updated"; structureId: string; checkId: string }
  /** A move request was asked of the structure (web push to the gestore, like a check). */
  | { type: "move.requested"; structureId: string; requestId: string }
  /** A move request left `pending` (accepted, declined, withdrawn, expired, closed with its booking), either direction: the portal closes the dialog and refetches. */
  | { type: "move.updated"; structureId: string; requestId: string }
  | { type: "calendar.updated"; structureId: string; fieldId: string }
  | { type: "chat.message"; userId: string; conversationId: string }
  /** A booking changed (notes today; cancellations and moves later): player and structure refetch. */
  | { type: "booking.updated"; bookingId: string; structureId: string; userId: string | null }
  /** A structure/field notice was added or removed: every connected client refetches the active notices. */
  | { type: "notice.updated"; structureId: string }
  /** A gestore read new bookings in the bell (Trello #119): the structure's gestori refetch the unseen count. */
  | { type: "bookings.seen"; structureId: string };

class Bus extends EventEmitter {
  publish(e: RealtimeEvent) {
    this.emit("event", e);
  }
  subscribe(fn: (e: RealtimeEvent) => void): () => void {
    this.on("event", fn);
    return () => this.off("event", fn);
  }
}

export const bus = new Bus();
bus.setMaxListeners(1000);
