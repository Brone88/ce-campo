/**
 * Conflicts after a concluded booking (docs/01 §8, docs/03 §7, UC17). Never a silent cancellation:
 * the booking becomes CONFLICT_REPORTED (still blocking its slot), the player is told, an alternative
 * must be explicitly authorized by the player.
 */
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult, ReportConflictInput } from "./commands";
import { settleAfterBooking, slotLabels } from "./arbitration";
import { closeOp, openOp } from "./metering";
import { markBusy } from "./external";
import { enqueueNotification } from "./ports";
import { slotInfo, isBookable, type BookingRow } from "./slots";
import { audit, claimKey, lockFields, pgCode, randomBookingCode, runTx, type Ctx, type Tx } from "./tx";
import { domainConfig } from "./config";
import { photoUrlOf } from "../storage/field-photos";

const { bookings, conflicts, searchOptions, fields, structures, users, operations } = schema;

export interface OpenConflictParams {
  reason: "already_busy" | "closure" | "other";
  details?: string;
  occupiedFrom?: Date | null;
  occupiedTo?: Date | null;
  reportedByUserId?: string | null;
  actor: Actor;
  externalEventId?: string;
}

/**
 * Search whose cycle a booking belongs to (docs/07 §11.1). A replacement booking has no `searchId`:
 * its cycle is the one of its own `booking_commit` operation, so a later conflict stays in the same cycle.
 */
async function cycleSearchId(tx: Ctx["tx"], booking: BookingRow): Promise<string | null> {
  if (booking.searchId) return booking.searchId;
  const [row] = await tx
    .select({ searchId: operations.searchId })
    .from(operations)
    .where(and(eq(operations.type, "booking_commit"), eq(operations.bookingId, booking.id)))
    .limit(1);
  return row?.searchId ?? null;
}

/** Core: BOOKED -> CONFLICT_REPORTED, conflict row, player notice, timeline. Field lock held by the caller. */
export async function openConflict(c: Ctx, booking: BookingRow, p: OpenConflictParams): Promise<string> {
  const { tx } = c;
  await tx
    .update(bookings)
    .set({ status: "CONFLICT_REPORTED", updatedAt: new Date() })
    .where(and(eq(bookings.id, booking.id), eq(bookings.status, "BOOKED")));
  const [cf] = await tx
    .insert(conflicts)
    .values({
      bookingId: booking.id,
      reportedByUserId: p.reportedByUserId ?? p.actor.userId,
      occupiedFrom: p.occupiedFrom ?? booking.startAt,
      occupiedTo: p.occupiedTo ?? booking.endAt,
      reason: p.reason + (p.details ? `: ${p.details}` : ""),
      status: "open",
    })
    .returning();
  const conflictId = cf!.id;

  if (booking.searchId) {
    await tx
      .update(searchOptions)
      .set({ state: "conflict", updatedAt: new Date() })
      .where(and(eq(searchOptions.searchId, booking.searchId), eq(searchOptions.state, "booked")));
  }

  const op = await openOp("conflict", {
    structureId: booking.structureId,
    bookingId: booking.id,
    searchId: await cycleSearchId(tx, booking),
    actor: p.actor,
  }, tx);
  const label = await slotLabels(c, booking.fieldId);
  const notify = async () => {
    if (booking.userId) {
      await enqueueNotification(tx, {
        kind: "player.conflict",
        userId: booking.userId,
        bookingId: booking.id,
        payload: {
          conflictId,
          bookingId: booking.id,
          stage: "reported",
          code: booking.code,
          structureName: label.structureName,
          fieldName: label.fieldName,
          startAt: booking.startAt.toISOString(),
          endAt: booking.endAt.toISOString(),
          reason: p.reason,
          // testo libero scritto dal gestore (null se non c'è): è il «motivo» del template WhatsApp
          details: p.details ?? null,
          // alternative con gli stessi vincoli (stessa ricerca, stessa ora): 0 = «Sì, cerca» non ha nulla da offrire
          alternatives: (await computeAlternatives(tx, booking)).length,
          // strutture della ricerca d'origine: senza alternative si riprova con le stesse a un altro orario
          searchStructures: ((booking.snapshot as { searchSnapshot?: { orderedStructures?: Array<{ structureName?: string }> } } | null)?.searchSnapshot?.orderedStructures ?? [])
            .map((x) => x.structureName)
            .filter((n): n is string => !!n),
        },
      });
    }
    await enqueueNotification(tx, {
      kind: "gestore.conflict_ack",
      structureId: booking.structureId,
      bookingId: booking.id,
      payload: { conflictId, code: booking.code, stage: "reported" },
    });
  };
  if (op) await runInOperation(op, notify);
  else await notify();

  await audit(tx, {
    type: "booking.conflict.reported",
    entityType: "booking",
    entityId: booking.id,
    actorUserId: p.actor.userId,
    actorRole: p.actor.role,
    payload: {
      conflictId,
      reason: p.reason,
      details: p.details ?? null,
      externalEventId: p.externalEventId ?? null,
      // timeline (docs/03 §7): verified availability, booking recorded, external occupation
      timeline: ["availability.verified", "booking.committed", "external.occupation"],
    },
  });
  if (booking.userId && booking.searchId) {
    c.events.push({ type: "search.updated", userId: booking.userId, searchId: booking.searchId });
  }
  c.events.push({ type: "calendar.updated", structureId: booking.structureId, fieldId: booking.fieldId });
  return conflictId;
}

export async function reportConflict(
  input: ReportConflictInput,
): Promise<CommandResult & { conflictId?: string }> {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!booking) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, booking.structureId))) return { status: "rejected", reason: "forbidden" };

  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [booking.fieldId]);
    if (!(await claimKey(tx, input.idempotencyKey, "reportConflict"))) return { status: "duplicate" as const };
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, booking.id)).for("update");
    if (!fresh) return { status: "rejected" as const, reason: "not_found" };
    if (fresh.status === "CONFLICT_REPORTED") return { status: "duplicate" as const };
    if (fresh.status !== "BOOKED") return { status: "rejected" as const, reason: "booking_not_active" };

    // block incompatible assignments: the interval becomes an external occupation (unless "other")
    if (input.reason === "already_busy" || input.reason === "closure") {
      await markBusy(c, {
        fieldId: fresh.fieldId,
        structureId: fresh.structureId,
        from: fresh.startAt,
        to: fresh.endAt,
        kind: input.reason === "closure" ? "closed" : "busy",
        source: "conflict_report",
        note: input.details,
        createdByUserId: input.actor.userId,
        optionState: input.reason === "closure" ? "unavailable" : "external",
        skipBookingId: fresh.id,
        actor: input.actor,
      });
    }
    const conflictId = await openConflict(c, fresh, {
      reason: input.reason,
      details: input.details,
      actor: input.actor,
    });
    return { status: "applied" as const, conflictId };
  });
}

export interface AlternativeOption {
  fieldId: string;
  structureId: string;
  structureName: string;
  fieldName: string;
  startAt: Date;
  endAt: Date;
  priceCents: number;
  /** newPrice - oldPrice, for «€100 -> €90» (docs/03 §7). */
  priceDiffCents: number;
  footballType: number;
  /** Foto del campo alternativo, null = nessuna. */
  photoUrl: string | null;
  availability: "available" | "needs_verification";
}

/** Alternatives for a booking right now: snapshot constraints, other structure, active, price cap. Pure read. */
/**
 * Structures that already had a conflict in this cycle: the booking's own and, walking the replacement chain
 * backwards (conflicts.replacementBookingId), the ones of every previous booking.
 */
async function conflictedStructures(tx: Tx, booking: BookingRow): Promise<string[]> {
  const out = new Set([booking.structureId]);
  let current = booking.id;
  for (let i = 0; i < 20; i++) {
    const [prev] = await tx
      .select({ bookingId: conflicts.bookingId, structureId: bookings.structureId })
      .from(conflicts)
      .innerJoin(bookings, eq(bookings.id, conflicts.bookingId))
      .where(eq(conflicts.replacementBookingId, current))
      .limit(1);
    if (!prev) break;
    out.add(prev.structureId);
    current = prev.bookingId;
  }
  return [...out];
}

async function computeAlternatives(tx: Tx, booking: BookingRow): Promise<AlternativeOption[]> {
  const snap = (booking.snapshot as { searchSnapshot?: { orderedFields?: Array<{ fieldId: string }>; maxPriceCents?: number | null } } | null)?.searchSnapshot;
  const orderedIds = snap?.orderedFields?.map((f) => f.fieldId) ?? [];
  const maxPrice = snap?.maxPriceCents ?? null;
  const options: AlternativeOption[] = [];
  const excluded = await conflictedStructures(tx, booking);
  for (const fid of orderedIds) {
    const [row] = await tx
      .select({
        f: fields,
        sName: structures.name,
        sStatus: structures.status,
      })
      .from(fields)
      .innerJoin(structures, eq(structures.id, fields.structureId))
      .where(and(eq(fields.id, fid), notInArray(fields.structureId, excluded)));
    if (!row || row.f.status !== "active" || row.sStatus !== "active") continue;
    if (maxPrice != null && row.f.price90Cents > maxPrice) continue;
    const info = await slotInfo(tx, fid, booking.startAt, booking.endAt);
    if (isBookable(info) || info.kind === "unknown" || info.kind === "checking") {
      options.push({
        fieldId: fid,
        structureId: row.f.structureId,
        structureName: row.sName,
        fieldName: row.f.name,
        startAt: booking.startAt,
        endAt: booking.endAt,
        priceCents: row.f.price90Cents,
        priceDiffCents: row.f.price90Cents - booking.priceCents,
        footballType: row.f.footballType,
        photoUrl: photoUrlOf(row.f),
        availability: isBookable(info) ? "available" : "needs_verification",
      });
    }
  }
  return options;
}

/**
 * «Sì, cerca alternative»: same constraints (the original search snapshot), same time, excluding the
 * structure that reported the problem. Only slots already bookable are acceptable immediately.
 */
export async function proposeAlternatives(
  bookingId: string,
  opts: { userId?: string } = {},
): Promise<
  | { status: "ok"; conflictId: string; options: AlternativeOption[] }
  | { status: "not_found" | "forbidden" | "not_in_conflict" }
> {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!booking) return { status: "not_found" };
  if (opts.userId && booking.userId !== opts.userId) return { status: "forbidden" };
  if (booking.status !== "CONFLICT_REPORTED") return { status: "not_in_conflict" };
  const [cf] = await db
    .select()
    .from(conflicts)
    .where(and(eq(conflicts.bookingId, bookingId), inArray(conflicts.status, ["open", "replacement_offered"])));
  if (!cf) return { status: "not_in_conflict" };

  return runTx(async (c) => {
    const { tx } = c;
    const options = await computeAlternatives(tx, booking);
    const firstOffer = await tx
      .update(conflicts)
      .set({ status: "replacement_offered" })
      .where(and(eq(conflicts.id, cf.id), eq(conflicts.status, "open")))
      .returning({ id: conflicts.id });
    if (firstOffer.length) {
      await audit(tx, {
        type: "booking.replacement.offered",
        entityType: "booking",
        entityId: bookingId,
        actorUserId: booking.userId,
        actorRole: "system",
        payload: { conflictId: cf.id, options: options.map((o) => ({ fieldId: o.fieldId, availability: o.availability })) },
      });
    }
    // No notification: the caller (booking page GET, chat turn) shows the options to the player who asked.
    // The page refetches this on every mount/focus, so enqueuing here re-sent «Problema segnalato» each time.
    return { status: "ok" as const, conflictId: cf.id, options };
  });
}

export type AcceptAlternativeResult =
  | { status: "replaced"; newBookingId: string; code: string }
  | { status: "authorization_required" | "forbidden" | "not_found" | "not_in_conflict" | "not_available" | "not_offered" };

/**
 * «Autorizza questa alternativa»: needs the player's explicit authorization. Atomically books the
 * alternative and cancels the old booking (the record is kept, linked from the conflict).
 */
export async function acceptAlternative(input: {
  bookingId: string;
  fieldId: string;
  userId: string;
  authorized: boolean;
}): Promise<AcceptAlternativeResult> {
  if (input.authorized !== true) return { status: "authorization_required" };
  const [old] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!old) return { status: "not_found" };
  if (old.userId !== input.userId) return { status: "forbidden" };
  if (old.status !== "CONFLICT_REPORTED") return { status: "not_in_conflict" };

  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [old.fieldId, input.fieldId]);
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, old.id)).for("update");
    if (!fresh || fresh.status !== "CONFLICT_REPORTED") return { status: "not_in_conflict" as const };
    // the client's fieldId is only a choice among what proposeAlternatives would return right now
    const offered = await computeAlternatives(tx, fresh);
    if (!offered.some((o) => o.fieldId === input.fieldId)) return { status: "not_offered" as const };
    const label = await slotLabels(c, input.fieldId);
    const [f] = await tx.select().from(fields).where(eq(fields.id, input.fieldId));
    if (!f || label.fieldStatus !== "active" || label.structureStatus !== "active" || f.structureId === old.structureId) {
      return { status: "not_available" as const };
    }
    const info = await slotInfo(tx, input.fieldId, old.startAt, old.endAt);
    if (!isBookable(info)) return { status: "not_available" as const };

    let created: BookingRow | undefined;
    for (let i = 0; i < 6 && !created; i++) {
      try {
        created = await tx.transaction(async (sp) => {
          const [b] = await sp
            .insert(bookings)
            .values({
              code: randomBookingCode(),
              searchId: null,
              userId: old.userId,
              structureId: f.structureId,
              fieldId: f.id,
              startAt: old.startAt,
              endAt: old.endAt,
              priceCents: f.price90Cents,
              origin: "cecampo",
              status: "BOOKED",
              // the original search constraints travel with the replacement so a second conflict can offer alternatives too
              snapshot: { replacementFor: old.id, authorizedByPlayer: true, searchSnapshot: (old.snapshot as { searchSnapshot?: unknown } | null)?.searchSnapshot, fieldName: f.name, structureName: label.structureName },
            })
            .returning();
          return b!;
        });
      } catch (e) {
        const code = pgCode(e);
        if (code === "23P01") return { status: "not_available" as const };
        if (code === "23505") continue;
        throw e;
      }
    }
    if (!created) throw new Error("could not allocate a booking code");

    await tx.update(bookings).set({ status: "CANCELLED", updatedAt: new Date() }).where(eq(bookings.id, old.id));
    await tx
      .update(conflicts)
      .set({ status: "replaced", replacementBookingId: created.id, resolvedAt: new Date() })
      .where(and(eq(conflicts.bookingId, old.id), inArray(conflicts.status, ["open", "replacement_offered"])));

    const dropped = await settleAfterBooking(c, {
      fieldId: f.id,
      start: old.startAt,
      end: old.endAt,
      bookingId: created.id,
    });

    // metering: the replacement is a new commit for the new structure (docs/07 §5.2), child of the conflict.
    const [conflictOp] = await tx
      .select({ id: operations.id })
      .from(operations)
      .where(and(eq(operations.type, "conflict"), eq(operations.bookingId, old.id)))
      .limit(1);
    const commitOp = await openOp("booking_commit", {
      structureId: f.structureId,
      userId: input.userId,
      searchId: await cycleSearchId(tx, old),
      bookingId: created.id,
      parentOperationId: conflictOp?.id,
      actor: { userId: input.userId, role: "player", channel: "system" },
    }, tx);
    await closeOp(commitOp, "completed", {}, tx);
    const noticeOp = await openOp("booking_notice", {
      structureId: f.structureId,
      bookingId: created.id,
      parentOperationId: commitOp?.operationId,
      actor: { userId: null, role: "system", channel: "system" },
    }, tx);
    const [player] = await tx.select().from(users).where(eq(users.id, input.userId));
    const sendNotice = () =>
      enqueueNotification(tx, {
        kind: "booking.notice",
        structureId: f.structureId,
        bookingId: created!.id,
        payload: {
          bookingId: created!.id,
          code: created!.code,
          structureId: f.structureId,
          structureName: label.structureName,
          fieldId: f.id,
          fieldName: f.name,
          startAt: old.startAt.toISOString(),
          endAt: old.endAt.toISOString(),
          priceCents: f.price90Cents,
          origin: "cecampo",
          replacementFor: old.code,
          informational: info.kind === "delegated",
          player: { name: player?.name ?? null, phoneE164: player?.phoneE164 ?? null },
          phoneAttempt: 1,
        },
      });
    if (noticeOp) await runInOperation(noticeOp, sendNotice);
    else await sendNotice();
    // player.booked: billed to the replacement commit via its bookingId (ports.ts billingOperationId).
    await enqueueNotification(tx, {
      kind: "player.booked",
      userId: input.userId,
      bookingId: created.id,
      payload: {
        bookingId: created.id,
        code: created.code,
        replacementFor: old.code,
        fieldName: f.name,
        structureName: label.structureName,
        startAt: old.startAt.toISOString(),
        endAt: old.endAt.toISOString(),
      },
    });
    const sendAck = () =>
      enqueueNotification(tx, {
        kind: "gestore.conflict_ack",
        structureId: old.structureId,
        bookingId: old.id,
        payload: { code: old.code, stage: "replaced", replacementCode: created!.code },
      });
    if (conflictOp) await runInOperation({ operationId: conflictOp.id, type: "conflict" }, sendAck);
    else await sendAck();
    await audit(tx, {
      type: "booking.replaced",
      entityType: "booking",
      entityId: old.id,
      actorUserId: input.userId,
      actorRole: "player",
      payload: { newBookingId: created.id, fieldId: f.id },
    });
    c.events.push(
      { type: "booking.committed", userId: input.userId, bookingId: created.id, structureId: f.structureId },
      { type: "calendar.updated", structureId: f.structureId, fieldId: f.id },
      { type: "calendar.updated", structureId: old.structureId, fieldId: old.fieldId },
    );
    c.after.push(async () => {
      const { closeCheckOps } = await import("./arbitration");
      await closeCheckOps(dropped);
      await db
        .update(schema.operations)
        .set({ outcome: "completed", endedAt: new Date() })
        .where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, old.id), eq(schema.operations.outcome, "open")));
    });
    return { status: "replaced" as const, newBookingId: created.id, code: created.code };
  });
}

/** Close a conflict without a replacement (player keeps the booking and contacts support). */
export async function resolveConflict(bookingId: string, actor: Actor): Promise<CommandResult> {
  const [cf] = await db
    .select()
    .from(conflicts)
    .where(and(eq(conflicts.bookingId, bookingId), inArray(conflicts.status, ["open", "replacement_offered"])));
  if (!cf) return { status: "rejected", reason: "not_found" };
  await db.update(conflicts).set({ status: "resolved", resolvedAt: new Date() }).where(eq(conflicts.id, cf.id));
  await db.insert(schema.eventsAudit).values({
    type: "booking.conflict.resolved",
    entityType: "booking",
    entityId: bookingId,
    actorUserId: actor.userId,
    actorRole: actor.role,
    payload: { conflictId: cf.id },
  });
  await db
    .update(schema.operations)
    .set({ outcome: "not_completed", endedAt: new Date() })
    .where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, bookingId), eq(schema.operations.outcome, "open")));
  return { status: "applied" };
}

