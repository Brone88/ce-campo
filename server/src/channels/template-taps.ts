/**
 * Bottoni dei template WhatsApp del giocatore (`pop:`, `pcf:`, `pex:`, `prt:`, `pmv:`; `gmv:` del gestore sotto): il payload è risolto qui, lato server e con
 * controllo di proprietà, in un `TapInput` per l'agente. Gli avvisi non sono rispecchiati in chat, quindi non c'è
 * un'azione salvata da recuperare: il tocco stesso è la conferma del comando.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { TapInput } from "../agent/orchestrator";
import { canActOnStructure } from "../domain/access";
import { moveRequestLapsed } from "../domain/change-requests";
import { retryOfferFor } from "../domain/retry-search";
import {
  CONFLICT_NO_LABEL,
  CONFLICT_YES_LABEL,
  MOVE_GESTORE_NO_LABEL,
  MOVE_GESTORE_YES_LABEL,
  MOVE_PLAYER_NO_CANCEL_LABEL,
  MOVE_PLAYER_NO_LABEL,
  MOVE_PLAYER_YES_LABEL,
  formatSlot,
  otherReasonContext,
} from "./templates";

const UUID = "[0-9a-f-]{36}";

const requestLapsed = moveRequestLapsed;

export const STALE_TAP_TEXT = "Questa proposta non è più attiva.";

export type TemplateTap = { kind: "tap"; tap: TapInput } | { kind: "stale" };

/** null se il payload non è di un template del giocatore. `messageId` dà la chiave di idempotenza `wa:btn:<messageId>`. */
export async function resolvePlayerTap(buttonId: string, userId: string, messageId: string): Promise<TemplateTap | null> {
  const idempotencyKey = `wa:btn:${messageId}`;
  let m: RegExpExecArray | null;

  if ((m = new RegExp(`^pop:(${UUID}):([yn])$`).exec(buttonId))) {
    const [row] = await db
      .select({ searchId: schema.searchOptions.searchId, ownerId: schema.searches.userId })
      .from(schema.searchOptions)
      .innerJoin(schema.searches, eq(schema.searches.id, schema.searchOptions.searchId))
      .where(eq(schema.searchOptions.id, m[1]!))
      .limit(1);
    if (!row || row.ownerId !== userId) return { kind: "stale" };
    const args = { searchId: row.searchId, optionId: m[1]! };
    return m[2] === "y"
      ? { kind: "tap", tap: { label: "Sì, prenota", command: "option_accept", args, idempotencyKey } }
      : { kind: "tap", tap: { label: "No, continua", command: "option_decline", args, idempotencyKey } };
  }

  if ((m = new RegExp(`^pcf:(${UUID}):([yn])$`).exec(buttonId))) {
    const [b] = await db
      .select({ id: schema.bookings.id, code: schema.bookings.code })
      .from(schema.bookings)
      .where(and(eq(schema.bookings.id, m[1]!), eq(schema.bookings.userId, userId)))
      .limit(1);
    if (!b) return { kind: "stale" };
    if (m[2] === "y") return { kind: "tap", tap: { label: CONFLICT_YES_LABEL, command: "alt_request", args: { bookingId: b.id }, idempotencyKey } };
    return { kind: "tap", tap: { label: CONFLICT_NO_LABEL, command: "alt_decline", args: { bookingId: b.id }, idempotencyKey } };
  }

  // booking cancelled by the structure + «cerca un altro campo»: only the owner, only while the offer is still open (not used, not started)
  if ((m = new RegExp(`^prt:(${UUID}):([yn])$`).exec(buttonId))) {
    const [b] = await db
      .select()
      .from(schema.bookings)
      .where(and(eq(schema.bookings.id, m[1]!), eq(schema.bookings.userId, userId)))
      .limit(1);
    if (!b || (await retryOfferFor(b)).length === 0) return { kind: "stale" };
    const args = { bookingId: b.id };
    return m[2] === "y"
      ? { kind: "tap", tap: { label: CONFLICT_YES_LABEL, command: "retry_search", args, idempotencyKey } }
      : { kind: "tap", tap: { label: CONFLICT_NO_LABEL, command: "retry_skip", args, idempotencyKey } };
  }

  // the structure asks the player to move the match: the request must be the structure's, the player's own, and still pending
  if ((m = new RegExp(`^pmv:(${UUID}):([yn])$`).exec(buttonId))) {
    const [r] = await db
      .select({ id: schema.changeRequests.id, bookingId: schema.changeRequests.bookingId, status: schema.changeRequests.status, requestedBy: schema.changeRequests.requestedBy, onDecline: schema.changeRequests.onDecline, expiresAt: schema.changeRequests.expiresAt, ownerId: schema.bookings.userId, bookingStatus: schema.bookings.status, bookingStartAt: schema.bookings.startAt })
      .from(schema.changeRequests)
      .innerJoin(schema.bookings, eq(schema.bookings.id, schema.changeRequests.bookingId))
      .where(eq(schema.changeRequests.id, m[1]!))
      .limit(1);
    if (!r || r.status !== "pending" || r.requestedBy !== "gestore" || r.ownerId !== userId || requestLapsed(r)) return { kind: "stale" };
    // the tap is the confirmation for `moveans:<id>:accept` (runTap authorizes it), as for pop:/pcf:
    // un «No» su una proposta che annulla non annulla al tocco: l'agente risponde con «Confermi?» e aspetta il «sì» scritto (Trello #111, `runTap`)
    const args = { requestId: r.id, bookingId: r.bookingId, answer: m[2] === "y" ? "accept" : "decline" };
    return { kind: "tap", tap: { label: m[2] === "y" ? MOVE_PLAYER_YES_LABEL : r.onDecline === "cancel" ? MOVE_PLAYER_NO_CANCEL_LABEL : MOVE_PLAYER_NO_LABEL, command: "p_move_answer", args, idempotencyKey } };
  }

  if ((m = new RegExp(`^pex:(${UUID})$`).exec(buttonId))) {
    const [s] = await db
      .select({ startAt: schema.searches.startAt })
      .from(schema.searches)
      .where(and(eq(schema.searches.id, m[1]!), eq(schema.searches.userId, userId)))
      .limit(1);
    if (!s) return { kind: "stale" };
    return {
      kind: "tap",
      tap: {
        label: "Sì, riproviamo",
        context: `(Risposta all'avviso «Nessuna disponibilità»: la ricerca per ${formatSlot(s.startAt)} si è chiusa senza disponibilità e il giocatore vuole riprovare con un altro orario, con le stesse strutture: draft_search con alternatives «none».)`,
        idempotencyKey,
      },
    };
  }
  return null;
}

/**
 * «Altro» su «Che cosa è cambiato?» (`cfr:<id>:o`, gestore): non segnala nulla, il motivo lo scrive il gestore e lo legge il
 * giocatore. Risposta fissa (`ASK_CANCEL_REASON`) e `note` per il modello, da registrare nella chat del gestore: il prossimo
 * messaggio scritto la trova e usa cancel_booking con details. `duplicate` se la prenotazione è già in conflitto, `stale`
 * se non è della struttura del gestore, non è più attiva o chi tocca non è un gestore.
 */
export type OtherReasonTap = { kind: "ask"; note: string } | { kind: "duplicate" } | { kind: "stale" };

/**
 * «Prenotazione esterna» / «Chiusura» su «Che cosa è cambiato?» (`cfr:<id>:a|c`): non annulla al tocco, chiede la conferma.
 * `confirm` col codice della prenotazione, `duplicate` se è già annullata dalla struttura o sospesa, `stale` altrimenti.
 */
export type ConfirmTap = { kind: "confirm"; code: string } | { kind: "duplicate" } | { kind: "stale" };

export async function resolveGestoreConfirmTap(bookingId: string, userId: string, role: "player" | "gestore", channel: "whatsapp" | "telegram"): Promise<ConfirmTap> {
  const r = await resolveGestoreOtherTap(bookingId, userId, role, channel);
  if (r.kind !== "ask") return r;
  const [b] = await db.select({ code: schema.bookings.code }).from(schema.bookings).where(eq(schema.bookings.id, bookingId)).limit(1);
  return b ? { kind: "confirm", code: b.code } : { kind: "stale" };
}

export async function resolveGestoreOtherTap(bookingId: string, userId: string, role: "player" | "gestore", channel: "whatsapp" | "telegram"): Promise<OtherReasonTap> {
  if (role !== "gestore") return { kind: "stale" };
  const [b] = await db
    .select({ code: schema.bookings.code, structureId: schema.bookings.structureId, status: schema.bookings.status, cancelReason: schema.bookings.cancelReason })
    .from(schema.bookings)
    .where(eq(schema.bookings.id, bookingId))
    .limit(1);
  if (!b || !(await canActOnStructure({ userId, role: "gestore", channel }, b.structureId))) return { kind: "stale" };
  if (b.status === "CONFLICT_REPORTED" || (b.status === "CANCELLED" && b.cancelReason === "structure")) return { kind: "duplicate" };
  if (b.status !== "BOOKED") return { kind: "stale" };
  return { kind: "ask", note: otherReasonContext(b.code) };
}

/**
 * «Sì, accetto» / «No, rifiuto» sulla richiesta di spostamento del giocatore (`gmv:<requestId>:y|n`, gestore). Come per `cfr:`: ruolo gestore
 * e permesso sulla struttura della richiesta (`canActOnStructure`); la richiesta deve essere del giocatore e ancora in attesa. Il tocco è
 * la conferma di `moveans:<id>:accept`. `stale` in ogni altro caso.
 */
export async function resolveGestoreMoveTap(buttonId: string, userId: string, role: "player" | "gestore", channel: "whatsapp" | "telegram", messageId: string): Promise<TemplateTap | null> {
  const m = new RegExp(`^gmv:(${UUID}):([yn])$`).exec(buttonId);
  if (!m) return null;
  if (role !== "gestore") return { kind: "stale" };
  const [r] = await db
    .select({
      id: schema.changeRequests.id,
      bookingId: schema.changeRequests.bookingId,
      structureId: schema.changeRequests.structureId,
      status: schema.changeRequests.status,
      requestedBy: schema.changeRequests.requestedBy,
      expiresAt: schema.changeRequests.expiresAt,
      bookingStatus: schema.bookings.status,
      bookingStartAt: schema.bookings.startAt,
    })
    .from(schema.changeRequests)
    .innerJoin(schema.bookings, eq(schema.bookings.id, schema.changeRequests.bookingId))
    .where(eq(schema.changeRequests.id, m[1]!))
    .limit(1);
  if (!r || r.status !== "pending" || r.requestedBy !== "player" || requestLapsed(r)) return { kind: "stale" };
  if (!(await canActOnStructure({ userId, role: "gestore", channel }, r.structureId))) return { kind: "stale" };
  const args = { requestId: r.id, bookingId: r.bookingId, answer: m[2] === "y" ? "accept" : "decline" };
  return { kind: "tap", tap: { label: m[2] === "y" ? MOVE_GESTORE_YES_LABEL : MOVE_GESTORE_NO_LABEL, command: "g_move_answer", args, idempotencyKey: `wa:btn:${messageId}` } };
}
