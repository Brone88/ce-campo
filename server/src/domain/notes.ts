/**
 * Avvisi della struttura su una prenotazione (Trello #79, docs/01 §8, docs/03 §7): un testo libero al giocatore che NON
 * annulla ne' cambia la prenotazione (resta BOOKED). Tabella `notices`, generica per #63 (qui solo con `booking_id`).
 * La rimozione e' logica e non avvisa nessuno.
 */
import { and, asc, eq, gt, inArray, isNull, lt, lte, or } from "drizzle-orm";
import { db, schema } from "../db/client";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult } from "./commands";
import { slotLabels } from "./arbitration";
import { domainConfig } from "./config";
import { enqueueNotification } from "./ports";
import { audit, claimKey, runTx } from "./tx";

const { bookings, fields, notices, structures } = schema;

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
      channel: input.actor.channel,
      structureId: fresh.structureId,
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

/* ───────── Avvisi di struttura e di campo (Trello #63) ───────── */

/** Avviso vivo di una struttura (`fieldId` NULL = tutta la struttura) o di un suo campo. */
export interface StructureNotice {
  id: string;
  text: string;
  fieldId: string | null;
  fieldName: string | null;
  createdAt: string;
  /** Periodo del problema (Trello #145): entrambi null = nessun intervallo. */
  startsAt: string | null;
  endsAt: string | null;
}

export interface AddStructureNoticeInput {
  structureId: string;
  /** NULL = tutta la struttura. */
  fieldId: string | null;
  text: string;
  /** Periodo del problema: entrambi o nessuno, con fine > inizio e fine futura. */
  startsAt?: Date | null;
  endsAt?: Date | null;
  actor: Actor;
  idempotencyKey?: string;
}
export interface RemoveStructureNoticeInput {
  noticeId: string;
  actor: Actor;
}

/** Avvisi vivi (non rimossi, non su una prenotazione) delle strutture date, dal piu' vecchio al piu' recente. Una sola query. */
export async function activeStructureNotices(structureIds: string[]): Promise<Map<string, StructureNotice[]>> {
  const out = new Map<string, StructureNotice[]>();
  if (structureIds.length === 0) return out;
  const rows = await db
    .select({ id: notices.id, structureId: notices.structureId, text: notices.text, fieldId: notices.fieldId, fieldName: fields.name, createdAt: notices.createdAt, startsAt: notices.startsAt, endsAt: notices.endsAt })
    .from(notices)
    .leftJoin(fields, eq(fields.id, notices.fieldId))
    .where(and(inArray(notices.structureId, structureIds), isNull(notices.bookingId), isNull(notices.removedAt), or(isNull(notices.endsAt), gt(notices.endsAt, new Date()))))
    .orderBy(asc(notices.createdAt), asc(notices.id));
  for (const r of rows) {
    const list = out.get(r.structureId) ?? [];
    list.push({ id: r.id, text: r.text, fieldId: r.fieldId, fieldName: r.fieldName, createdAt: r.createdAt.toISOString(), startsAt: r.startsAt?.toISOString() ?? null, endsAt: r.endsAt?.toISOString() ?? null });
    out.set(r.structureId, list);
  }
  return out;
}

export async function addStructureNotice(input: AddStructureNoticeInput): Promise<CommandResult & { noticeId?: string }> {
  const text = input.text.trim();
  if (text.length < NOTE_MIN) return { status: "rejected", reason: "text_too_short" };
  if (text.length > NOTE_MAX) return { status: "rejected", reason: "text_too_long" };
  const startsAt = input.startsAt ?? null;
  const endsAt = input.endsAt ?? null;
  if ((startsAt === null) !== (endsAt === null)) return { status: "rejected", reason: "invalid_interval" };
  if (startsAt && endsAt) {
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) return { status: "rejected", reason: "invalid_interval" };
    if (endsAt.getTime() <= Date.now()) return { status: "rejected", reason: "interval_past" };
  }
  const [structure] = await db.select({ id: structures.id }).from(structures).where(eq(structures.id, input.structureId));
  if (!structure) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, structure.id))) return { status: "rejected", reason: "forbidden" };
  if (input.fieldId) {
    const [f] = await db.select({ id: fields.id }).from(fields).where(and(eq(fields.id, input.fieldId), eq(fields.structureId, structure.id)));
    if (!f) return { status: "rejected", reason: "field_not_found" };
  }
  const fieldId = input.fieldId;

  return runTx(async (c) => {
    const { tx } = c;
    if (!(await claimKey(tx, input.idempotencyKey, "addStructureNotice"))) return { status: "duplicate" as const };
    const [row] = await tx
      .insert(notices)
      .values({ structureId: structure.id, fieldId, bookingId: null, text, startsAt, endsAt, createdByUserId: input.actor.userId })
      .returning({ id: notices.id });
    const noticeId = row!.id;
    await audit(tx, {
      type: "structure.notice.added",
      entityType: "structure",
      entityId: structure.id,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      payload: { noticeId, fieldId, length: text.length, startsAt: startsAt?.toISOString() ?? null, endsAt: endsAt?.toISOString() ?? null },
    });
    const days = domainConfig.noticeAlertDays;
    if (days > 0) {
      const now = new Date();
      const limit = new Date(now.getTime() + days * 86_400_000);
      const rows = await tx
        .select()
        .from(bookings)
        .where(
          and(
            eq(bookings.structureId, structure.id),
            eq(bookings.status, "BOOKED"),
            gt(bookings.startAt, now),
            lte(bookings.startAt, limit),
            fieldId ? eq(bookings.fieldId, fieldId) : undefined,
            startsAt && endsAt ? and(lt(bookings.startAt, endsAt), gt(bookings.endAt, startsAt)) : undefined,
          ),
        )
        .orderBy(asc(bookings.startAt), asc(bookings.id));
      // the labels depend only on the field: read once per field, not once per booking
      const labels = new Map<string, Awaited<ReturnType<typeof slotLabels>>>();
      for (const b of rows) {
        if (!b.userId) continue;
        let label = labels.get(b.fieldId);
        if (!label) {
          label = await slotLabels(c, b.fieldId);
          labels.set(b.fieldId, label);
        }
        await enqueueNotification(tx, {
          kind: "player.booking_note",
          userId: b.userId,
          bookingId: b.id,
          payload: {
            noteId: noticeId,
            bookingId: b.id,
            code: b.code,
            structureName: label.structureName,
            fieldName: label.fieldName,
            startAt: b.startAt.toISOString(),
            endAt: b.endAt.toISOString(),
            text,
          },
        });
        c.events.push({ type: "booking.updated", bookingId: b.id, structureId: b.structureId, userId: b.userId });
      }
    }
    c.events.push({ type: "notice.updated", structureId: structure.id });
    return { status: "applied" as const, noticeId };
  });
}

export async function removeStructureNotice(input: RemoveStructureNoticeInput): Promise<CommandResult> {
  const [n] = await db.select().from(notices).where(eq(notices.id, input.noticeId));
  if (!n || n.bookingId) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, n.structureId))) return { status: "rejected", reason: "forbidden" };
  if (n.removedAt) return { status: "duplicate" };
  return runTx(async (c) => {
    const { tx } = c;
    const upd = await tx
      .update(notices)
      .set({ removedAt: new Date(), removedByUserId: input.actor.userId })
      .where(and(eq(notices.id, n.id), isNull(notices.removedAt)))
      .returning({ id: notices.id });
    if (upd.length === 0) return { status: "duplicate" as const };
    await audit(tx, {
      type: "structure.notice.removed",
      entityType: "structure",
      entityId: n.structureId,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      payload: { noticeId: n.id, fieldId: n.fieldId },
    });
    c.events.push({ type: "notice.updated", structureId: n.structureId });
    return { status: "applied" as const };
  });
}
