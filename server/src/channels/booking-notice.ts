/**
 * The booking notice rendered on demand: the reply to a gestore's «sì» that booked the slot IS the notice
 * (docs/01 §6), same text and «Segnala variazione» button as the `booking.notice` the dispatcher would send.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { requestBookingNotice } from "../domain/arbitration";
import { formatSlot, renderNotification, type Rendered } from "./templates";

export interface BookingNoticeReply extends Rendered {
  bookingId: string;
  /** One sentence for the voice assistant: «Prenotazione effettuata: {campo}, {quando}, a nome di {giocatore}.» */
  voiceMessage: string;
}

export async function bookingNoticeFor(bookingId: string): Promise<BookingNoticeReply | null> {
  const { bookings, fields, structures, users } = schema;
  const [row] = await db
    .select({ b: bookings, fieldName: fields.name, structureName: structures.name, playerName: users.name, playerPhone: users.phoneE164 })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .leftJoin(users, eq(users.id, bookings.userId))
    .where(eq(bookings.id, bookingId));
  if (!row) return null;
  const r = renderNotification("booking.notice", {
    bookingId: row.b.id,
    code: row.b.code,
    structureName: row.structureName,
    fieldName: row.fieldName,
    startAt: row.b.startAt.toISOString(),
    endAt: row.b.endAt.toISOString(),
    player: { name: row.playerName ?? null, phoneE164: row.playerPhone ?? null },
  });
  const slot = formatSlot(row.b.startAt, row.b.endAt);
  const voiceMessage = `Prenotazione effettuata: ${row.fieldName}, ${slot}${row.playerName ? `, a nome di ${row.playerName}` : ""}.`;
  return { ...r, bookingId: row.b.id, voiceMessage };
}

/**
 * Sends the booked reply to a «sì». If it cannot be delivered (provider error, booking unreadable) the gestore would
 * never learn of the booking, so the regular `booking.notice` is queued instead, as if the booking were not silent.
 * Returns whether the reply went out.
 */
export async function deliverBookedReply(bookingId: string, send: (notice: BookingNoticeReply) => Promise<unknown>): Promise<boolean> {
  try {
    const notice = await bookingNoticeFor(bookingId);
    if (!notice) throw new Error("booking not found");
    await send(notice);
    return true;
  } catch (e) {
    console.error("[booking-notice] reply failed, queueing the notice:", (e as Error).message);
    await requestBookingNotice(bookingId, "reply_failed").catch((e2) => console.error("[booking-notice] fallback failed:", (e2 as Error).message));
    return false;
  }
}
