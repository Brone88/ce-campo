/**
 * Avvisi della struttura su una prenotazione (Trello #79, docs/01 §8, docs/03 §7): un testo libero al giocatore che NON
 * annulla ne' cambia la prenotazione (resta BOOKED). Tabella `notices`, generica per #63 (qui solo con `booking_id`).
 * La rimozione e' logica e non avvisa nessuno.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db/client";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult } from "./commands";
import { slotLabels } from "./arbitration";
import { enqueueNotification } from "./ports";
import { audit, claimKey, runTx } from "./tx";

const { bookings, notices } = schema;

export const NOTE_MIN = 3;
export const NOTE_MAX = 300;

export interface AddBookingNoteInput {
  bookingId: string;
  text: string;
  actor: Actor;
  idempotencyKey?: string;
}
export interface RemoveBookingNoteInput {
  noteId: string;
  actor: Actor;
}

/** Avvisi attivi di una prenotazione, dal piu' vecchio al piu' recente. */
export async function activeNotesOf(bookingId: string): Promise<Array<{ id: string; text: string; createdAt: string }>> {
  const rows = await db
    .select({ id: notices.id, text: notices.text, createdAt: notices.createdAt })
    .from(notices)
    .where(and(eq(notices.bookingId, bookingId), isNull(notices.removedAt)))
    .orderBy(asc(notices.createdAt), asc(notices.id));
  return rows.map((r) => ({ id: r.id, text: r.text, createdAt: r.createdAt.toISOString() }));
}

export async function addBookingNote(input: AddBookingNoteInput): Promise<CommandResult & { noteId?: string }> {
  const text = input.text.trim();
  if (text.length < NOTE_MIN) return { status: "rejected", reason: "text_too_short" };
  if (text.length > NOTE_MAX) return { status: "rejected", reason: "text_too_long" };
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!booking) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, booking.structureId))) return { status: "rejected", reason: "forbidden" };

  return runTx(async (c) => {
    const { tx } = c;
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, booking.id)).for("update");
    if (!fresh) return { status: "rejected" as const, reason: "not_found" };
    // lo stato si controlla PRIMA di consumare la chiave: un rifiuto non la brucia, un nuovo tentativo non e' un falso «duplicate»
    if (fresh.status !== "BOOKED" || fresh.endAt.getTime() <= Date.now()) return { status: "rejected" as const, reason: "booking_not_active" };
    if (!fresh.userId) return { status: "rejected" as const, reason: "no_player" };
    if (!(await claimKey(tx, input.idempotencyKey, "addBookingNote"))) return { status: "duplicate" as const };
    const [note] = await tx
      .insert(notices)
      .values({ structureId: fresh.structureId, fieldId: null, bookingId: fresh.id, text, createdByUserId: input.actor.userId })
      .returning({ id: notices.id });
    const noteId = note!.id;
    {
      const label = await slotLabels(c, fresh.fieldId);
      await enqueueNotification(tx, {
        kind: "player.booking_note",
        userId: fresh.userId,
        bookingId: fresh.id,
        payload: {
          noteId,
          bookingId: fresh.id,
          code: fresh.code,
          structureName: label.structureName,
          fieldName: label.fieldName,
          startAt: fresh.startAt.toISOString(),
          endAt: fresh.endAt.toISOString(),
          text,
        },
      });
    }
    await audit(tx, {
      type: "booking.note.added",
      entityType: "booking",
      entityId: fresh.id,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      payload: { noteId, length: text.length },
    });
    c.events.push({ type: "booking.updated", bookingId: fresh.id, structureId: fresh.structureId, userId: fresh.userId });
    return { status: "applied" as const, noteId };
  });
}

export async function removeBookingNote(input: RemoveBookingNoteInput): Promise<CommandResult> {
  const [note] = await db.select().from(notices).where(eq(notices.id, input.noteId));
  if (!note || !note.bookingId) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, note.structureId))) return { status: "rejected", reason: "forbidden" };
  if (note.removedAt) return { status: "duplicate" };
  return runTx(async (c) => {
    const { tx } = c;
    const upd = await tx
      .update(notices)
      .set({ removedAt: new Date(), removedByUserId: input.actor.userId })
      .where(and(eq(notices.id, note.id), isNull(notices.removedAt)))
      .returning({ id: notices.id });
    if (upd.length === 0) return { status: "duplicate" as const };
    const [b] = await tx.select({ id: bookings.id, userId: bookings.userId, structureId: bookings.structureId }).from(bookings).where(eq(bookings.id, note.bookingId!));
    await audit(tx, {
      type: "booking.note.removed",
      entityType: "booking",
      entityId: note.bookingId ?? undefined,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      payload: { noteId: note.id },
    });
    if (b) c.events.push({ type: "booking.updated", bookingId: b.id, structureId: b.structureId, userId: b.userId });
    return { status: "applied" as const };
  });
}
