/**
 * Sovrascrittura delle prenotazioni (Trello #103): che cosa un'occupazione, una chiusura o un «no» annullerebbero, il codice
 * che lega la conferma a quell'elenco e il resto che avanza quando il gestore dice «sì, ma lascia le prenotazioni».
 * Un solo predicato (`bookedOn`) per anteprima, scrittura e protezione.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, lt, or } from "drizzle-orm";
import { db, schema } from "../db/client";
import { mergeRanges, subtractRanges, type ClosureRange, type ClosureStructureTimes } from "./closure";

const { bookings, fields } = schema;

type DbLike = Pick<typeof db, "select">;

export interface PreviewBooking {
  id: string;
  code: string;
  fieldId: string;
  fieldName: string;
  startAt: Date;
  endAt: Date;
}

/** Hash of the bookings a write would cancel: the confirmation must carry the one the preview returned. */
export function bookingsToken(rows: Array<{ id: string; fieldId: string; startAt: Date; endAt: Date }>): string {
  const lines = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((r) => `${r.id}|${r.fieldId}|${r.startAt.toISOString()}|${r.endAt.toISOString()}`);
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/**
 * BOOKED, not finished bookings of the fields that overlap any piece, ordered. One predicate for the preview, the write
 * (closure, occupation, «no» to a check) and the HTTP protection (`ifUnbooked`): they must always give the same list.
 */
export async function bookedOn(q: DbLike, fieldIds: string[], pieces: ClosureRange[]): Promise<PreviewBooking[]> {
  if (fieldIds.length === 0 || pieces.length === 0) return [];
  return q
    .select({ id: bookings.id, code: bookings.code, fieldId: bookings.fieldId, fieldName: fields.name, startAt: bookings.startAt, endAt: bookings.endAt })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .where(
      and(
        inArray(bookings.fieldId, fieldIds),
        eq(bookings.status, "BOOKED"),
        // a finished booking is not touched by a later calendar event
        gt(bookings.endAt, new Date()),
        or(...pieces.map((p) => and(lt(bookings.startAt, p.to), gt(bookings.endAt, p.from))))!,
      ),
    )
    .orderBy(asc(bookings.startAt), asc(fields.name), asc(bookings.id));
}

/** `pieces` minus the times of the bookings (those of ONE field). For a closure pass the structure times, as `reopenClosure` does. */
export function minusBookings(pieces: ClosureRange[], bookingsOfField: Array<{ startAt: Date; endAt: Date }>, st?: ClosureStructureTimes): ClosureRange[] {
  return subtractRanges(pieces, mergeRanges(bookingsOfField.map((b) => ({ from: b.startAt, to: b.endAt }))), st);
}

export interface OverwriteInput {
  requirePreview?: boolean;
  previewToken?: string;
  skipBooked?: boolean;
}

export type OverwriteGate = { reject: "preview_required" | "preview_changed" } | { skip: PreviewBooking[] };

/**
 * The three modes shared by occupation, closure and «no»: nothing to cancel = write as today (token and skip ignored);
 * otherwise, when a preview is required (or a skip asked), the token must be the one of exactly these bookings, with or without
 * skip. `skip` = the bookings to leave alone (empty = cancel them, as today).
 */
export function overwriteGate(doomed: PreviewBooking[], input: OverwriteInput): OverwriteGate {
  if (doomed.length === 0) return { skip: [] };
  if (input.requirePreview || input.skipBooked) {
    if (!input.previewToken) return { reject: "preview_required" };
    if (input.previewToken !== bookingsToken(doomed)) return { reject: "preview_changed" };
  }
  return { skip: input.skipBooked ? doomed : [] };
}
