/**
 * Arbitration and atomic commit (docs/01 §5). Every function here assumes the caller holds the
 * field lock (`lockField`) inside the transaction in `c`.
 */
import { and, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { enqueueNotification } from "./ports";
import { finishSearchOp, openOp, closeOp, inSearchOperation } from "./metering";
import { refreshSearch, optionsOnSlot } from "./searchState";
import { consumeOnBooking } from "./slot-state";
import {
  ACTIVE_SEARCH,
  cancelChecks,
  cancelOrphanChecks,
  isBookable,
  slotInfo,
  type OptionRow,
  type SearchRow,
} from "./slots";
import { audit, pgCode, pgConstraint, queueReevaluate, randomBookingCode, claimKey, lockField, runTx, type Ctx } from "./tx";

const { bookings, searches, searchOptions, fields, structures, users } = schema;

export interface ArbitrationOpts {
  /** The slot was just freed by the gestore's «sì» in conversation: an automatic booking skips the `booking.notice`. */
  gestoreAnswered?: boolean;
  /** The check the «sì» answered: recorded in the audit of a silent booking, so a replayed «sì» can find it. */
  checkId?: string;
}

/** `noticeSkipped` value of the `booking.committed` audit when the gestore's «sì» replaced the notice. */
export const NOTICE_SKIPPED = "gestore_answered";

export type CommitFailure = "search_closed" | "option_closed" | "not_available" | "ineligible";
export type CommitResult = { ok: true; bookingId: string; code: string; silent: boolean } | { ok: false; reason: CommitFailure };

export async function slotLabels(c: Ctx, fieldId: string) {
  const [row] = await c.tx
    .select({
      fieldName: fields.name,
      fieldStatus: fields.status,
      structureId: structures.id,
      structureName: structures.name,
      structureStatus: structures.status,
    })
    .from(fields)
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(eq(fields.id, fieldId));
  if (!row) throw new Error(`field ${fieldId} not found`);
  return row;
}

/**
 * Propagation after a booking took [start,end) on a field (also used by replacements):
 * overlapping options of other active searches become `lost` (live CTAs get `player.option_lost`),
 * checks nobody waits for are dropped and slot rows are consumed (a verification) or kept (a delegation).
 * Returns the ids of dropped checks.
 */
export async function settleAfterBooking(
  c: Ctx,
  p: { fieldId: string; start: Date; end: Date; bookingId: string; exceptSearchId?: string },
): Promise<string[]> {
  const { tx } = c;
  const now = new Date();
  const dropped: string[] = [];
  const toLose = await tx
    .select({ option: searchOptions, search: searches })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(
      and(
        eq(searchOptions.fieldId, p.fieldId),
        lt(searchOptions.startAt, p.end),
        gt(searchOptions.endAt, p.start),
        inArray(searchOptions.state, ["pending", "available"]),
        p.exceptSearchId ? ne(searchOptions.searchId, p.exceptSearchId) : sql`true`,
        inArray(searches.status, [...ACTIVE_SEARCH]),
      ),
    );
  if (toLose.length > 0) {
    await tx
      .update(searchOptions)
      .set({ state: "lost", updatedAt: now })
      .where(
        inArray(
          searchOptions.id,
          toLose.map((r) => r.option.id),
        ),
      );
  }
  for (const ch of await cancelOrphanChecks(c, p.fieldId, p.start, p.end)) dropped.push(ch.id);
  // the field is gone from the checks that are still awaited by someone else (a check left empty is cancelled)
  for (const ch of await cancelChecks(c, p.fieldId, p.start, p.end, "booked")) dropped.push(ch.id);

  // le righe seguono le regole di slot-state: lo slot aperto della griglia resta aperto (versione +1)
  await consumeOnBooking(c, p);

  const touched = new Set<string>();
  for (const r of toLose) {
    c.events.push({ type: "option.updated", userId: r.search.userId, searchId: r.search.id, optionId: r.option.id });
    if (r.option.state === "available") {
      await inSearchOperation(
        r.search.id,
        () =>
          enqueueNotification(tx, {
            kind: "player.option_lost",
            userId: r.search.userId,
            payload: { searchId: r.search.id, optionId: r.option.id, fieldId: r.option.fieldId },
          }),
        tx,
      );
    }
    touched.add(r.search.id);
    // the other legs of the structure may now need a check of their own (yes on A, A taken -> ask again for B)
    queueReevaluate(c, r.search.id, r.option.structureId);
  }
  for (const sid of [...touched].sort()) await refreshSearch(c, sid); // fixed order: search rows are locked
  return dropped;
}

/** Payload of the gestore's `booking.notice`, shared by the commit and by the fallback when the «sì» reply was lost. */
export function bookingNoticePayload(
  common: Record<string, unknown>,
  p: { assignedAt: Date; delegated: boolean; player?: { name: string | null; phoneE164: string | null } | null },
) {
  return {
    ...common,
    origin: "cecampo",
    assignedAt: p.assignedAt.toISOString(),
    // informational for delegated slots: no approval, no acknowledgement (docs/01 §6)
    informational: p.delegated,
    // personal data only AFTER the commit and only to the winning structure
    player: { name: p.player?.name ?? null, phoneE164: p.player?.phoneE164 ?? null },
    phoneAttempt: 1,
  };
}

/**
 * A silent booking whose reply to the gestore's «sì» could not be delivered (channel error): the regular
 * `booking.notice` goes out after all, like a booking that was never silent. Idempotent per booking.
 */
export async function requestBookingNotice(bookingId: string, reason: string): Promise<boolean> {
  return runTx(async (c) => {
    const { tx } = c;
    const [b] = await tx.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!b) return false;
    const existing = await tx.execute(sql`select 1 from notifications_outbox where kind = 'booking.notice' and booking_id = ${b.id} limit 1`);
    if (existing.rows.length > 0) return false;
    const label = await slotLabels(c, b.fieldId);
    const [player] = b.userId ? await tx.select().from(users).where(eq(users.id, b.userId)) : [];
    const [commitOp] = (await tx.execute(
      sql`select id from operations where type = 'booking_commit' and booking_id = ${b.id} order by started_at limit 1`,
    )).rows as Array<{ id: string }>;
    const noticeOp = await openOp("booking_notice", {
      structureId: b.structureId,
      bookingId: b.id,
      parentOperationId: commitOp?.id,
      actor: { userId: null, role: "system", channel: "system" },
    }, tx);
    const send = () =>
      enqueueNotification(tx, {
        kind: "booking.notice",
        structureId: b.structureId,
        bookingId: b.id,
        payload: bookingNoticePayload(
          {
            bookingId: b.id,
            code: b.code,
            structureId: b.structureId,
            structureName: label.structureName,
            fieldId: b.fieldId,
            fieldName: label.fieldName,
            startAt: b.startAt.toISOString(),
            endAt: b.endAt.toISOString(),
            priceCents: b.priceCents,
          },
          { assignedAt: new Date(), delegated: (b.snapshot as { delegated?: boolean } | null)?.delegated === true, player },
        ),
      });
    if (noticeOp) await runInOperation(noticeOp, send);
    else await send();
    await audit(tx, {
      type: "booking.notice.requested",
      entityType: "booking",
      entityId: b.id,
      payload: { structureId: b.structureId, operationId: noticeOp?.operationId ?? null, fallbackFor: reason },
    });
    return true;
  });
}

/**
 * Atomic commit of one option: revalidate the internal calendar only (docs/01 §5.2), insert the booking
 * (EXCLUDE gist is the last line of defense), close the search and propagate to the others.
 */
export async function commitOption(
  c: Ctx,
  searchId: string,
  optionId: string,
  trigger: "auto_first_choice" | "auto_mode" | "manual",
  opts: ArbitrationOpts = {},
): Promise<CommitResult> {
  const { tx } = c;

  const [search] = await tx.select().from(searches).where(eq(searches.id, searchId)).for("update");
  if (!search || !(ACTIVE_SEARCH as readonly string[]).includes(search.status)) {
    return { ok: false, reason: "search_closed" };
  }
  const [option] = await tx.select().from(searchOptions).where(eq(searchOptions.id, optionId));
  if (!option || option.searchId !== searchId || (option.state !== "pending" && option.state !== "available")) {
    return { ok: false, reason: "option_closed" };
  }
  const label = await slotLabels(c, option.fieldId);
  if (label.fieldStatus !== "active" || label.structureStatus !== "active") {
    return { ok: false, reason: "ineligible" };
  }
  const info = await slotInfo(tx, option.fieldId, option.startAt, option.endAt);
  if (!isBookable(info)) return { ok: false, reason: "not_available" };
  // born from the gestore's own «sì» in conversation: the reply to it carries the notice, nothing is sent (delegated
  // slots stay informational notices)
  const silent = opts.gestoreAnswered === true && trigger !== "manual";

  // booking insert inside a savepoint: 23P01 / 23505 abort only the savepoint
  let booking: typeof bookings.$inferSelect | undefined;
  for (let attempt = 0; attempt < 6 && !booking; attempt++) {
    try {
      booking = await tx.transaction(async (sp) => {
        const [b] = await sp
          .insert(bookings)
          .values({
            code: randomBookingCode(),
            searchId,
            userId: search.userId,
            structureId: option.structureId,
            fieldId: option.fieldId,
            startAt: option.startAt,
            endAt: option.endAt,
            priceCents: option.priceCents,
            origin: "cecampo",
            status: "BOOKED",
            snapshot: {
              trigger,
              delegated: false,
              fieldName: label.fieldName,
              structureName: label.structureName,
              searchSnapshot: search.snapshot,
              optionRank: option.rank,
            },
          })
          .returning();
        return b!;
      });
    } catch (e) {
      const code = pgCode(e);
      if (code === "23P01") return { ok: false, reason: "not_available" };
      if (code === "23505") {
        const cons = pgConstraint(e) ?? "";
        if (cons.includes("bookings_code")) continue; // code collision: retry with a new one
        return { ok: false, reason: "search_closed" }; // bookings_search_uq: one booking per search
      }
      throw e;
    }
  }
  if (!booking) throw new Error("could not allocate a booking code");

  const now = new Date();
  await tx.update(searches).set({ status: "COMPLETED", updatedAt: now }).where(eq(searches.id, searchId));
  await tx.update(searchOptions).set({ state: "booked", updatedAt: now }).where(eq(searchOptions.id, optionId));

  // other options of the same search are closed; checks only they were waiting for are dropped
  const closed = await tx
    .update(searchOptions)
    .set({ state: "unavailable", updatedAt: now })
    .where(
      and(
        eq(searchOptions.searchId, searchId),
        ne(searchOptions.id, optionId),
        inArray(searchOptions.state, ["pending", "available"]),
      ),
    )
    .returning();
  const droppedChecks: string[] = [];
  for (const o of closed) {
    for (const ch of await cancelOrphanChecks(c, o.fieldId, o.startAt, o.endAt)) droppedChecks.push(ch.id);
  }

  const settled = await settleAfterBooking(c, {
    fieldId: option.fieldId,
    start: option.startAt,
    end: option.endAt,
    bookingId: booking.id,
    exceptSearchId: searchId,
  });
  droppedChecks.push(...settled);

  // metering: booking_commit (completed) + booking_notice (child, closed by the dispatcher)
  const commitOp = await openOp("booking_commit", {
    structureId: option.structureId,
    userId: search.userId,
    searchId,
    bookingId: booking.id,
    actor: { userId: search.userId, role: "system", channel: "system" },
  }, tx);
  await closeOp(commitOp, "completed", {}, tx);
  const noticeOp = silent
    ? undefined
    : await openOp("booking_notice", {
        structureId: option.structureId,
        bookingId: booking.id,
        parentOperationId: commitOp?.operationId,
        actor: { userId: null, role: "system", channel: "system" },
      }, tx);

  const [player] = await tx.select().from(users).where(eq(users.id, search.userId));
  const common = {
    bookingId: booking.id,
    code: booking.code,
    structureId: option.structureId,
    structureName: label.structureName,
    fieldId: option.fieldId,
    fieldName: label.fieldName,
    startAt: option.startAt.toISOString(),
    endAt: option.endAt.toISOString(),
    priceCents: option.priceCents,
  };
  const delegated = false;
  const sendNotice = () =>
    enqueueNotification(tx, {
      kind: "booking.notice",
      structureId: option.structureId,
      bookingId: booking!.id,
      payload: bookingNoticePayload(common, { assignedAt: now, delegated, player }),
    });
  if (silent) {
    // no notice
  } else if (noticeOp) await runInOperation(noticeOp, sendNotice);
  else await sendNotice();
  // Billed to the commit (winning structure, docs/07 §5.2), never to the caller's ambient op.
  const sendBooked = () =>
    enqueueNotification(tx, {
      kind: "player.booked",
      userId: search.userId,
      bookingId: booking!.id,
      payload: { ...common, searchId, mode: search.mode, trigger },
    });
  if (commitOp) await runInOperation(commitOp, sendBooked);
  else await sendBooked();

  await audit(tx, {
    type: "booking.committed",
    entityType: "booking",
    entityId: booking.id,
    actorUserId: search.userId,
    actorRole: trigger === "manual" ? "player" : "system",
    payload: {
      searchId,
      optionId,
      trigger,
      delegated,
      fieldId: option.fieldId,
      startAt: option.startAt,
      endAt: option.endAt,
      ...(silent ? { noticeSkipped: NOTICE_SKIPPED, checkId: opts.checkId ?? null } : {}),
    },
  });
  if (!silent) {
    await audit(tx, {
      type: "booking.notice.requested",
      entityType: "booking",
      entityId: booking.id,
      payload: { structureId: option.structureId, operationId: noticeOp?.operationId ?? null },
    });
  }

  c.events.push(
    {
      type: "booking.committed",
      userId: search.userId,
      bookingId: booking.id,
      structureId: option.structureId,
      ...(silent ? { silent: true } : {}),
    },
    { type: "search.updated", userId: search.userId, searchId },
    { type: "calendar.updated", structureId: option.structureId, fieldId: option.fieldId },
  );
  c.after.push(async () => {
    await finishSearchOp(searchId, "completed", { structureId: option.structureId, bookingId: booking!.id });
    if (droppedChecks.length) await closeCheckOps(droppedChecks);
  });

  return { ok: true, bookingId: booking.id, code: booking.code, silent };
}

/** Close availability_check operations of cancelled checks as not_completed. */
export async function closeCheckOps(checkIds: string[]): Promise<void> {
  if (checkIds.length === 0) return;
  await db.execute(
    sql`update operations set outcome = 'not_completed', ended_at = now()
        where type = 'availability_check' and outcome = 'open'
          and check_id in (${sql.join(
            checkIds.map((i) => sql`${i}::uuid`),
            sql`, `,
          )})`,
  );
}

export interface ArbitrationResult {
  committed: boolean;
  bookingId?: string;
  /** The booking sent no `booking.notice` (the gestore's own «sì» answers with it). */
  silent?: boolean;
  offered: number;
}

/**
 * The option becomes the offer «Non è riservato…» to the player: `available`, the notification, audit, event and the
 * search refreshed. An alternative time (`option.alternativeTo`) says in the payload what it replaces. A leg that
 * is already `available` (inserted so by the caller) is left as it is.
 */
export async function offerOption(
  c: Ctx,
  r: { search: SearchRow; option: OptionRow },
  label: { fieldName: string; structureName: string },
): Promise<void> {
  const { tx } = c;
  const { search, option } = r;
  await tx
    .update(searchOptions)
    .set({ state: "available", updatedAt: new Date() })
    .where(and(eq(searchOptions.id, option.id), eq(searchOptions.state, "pending")));
  await inSearchOperation(
    search.id,
    () =>
      enqueueNotification(tx, {
        kind: "player.option_available",
        userId: search.userId,
        payload: {
          searchId: search.id,
          optionId: option.id,
          fieldId: option.fieldId,
          fieldName: label.fieldName,
          structureName: label.structureName,
          startAt: option.startAt.toISOString(),
          endAt: option.endAt.toISOString(),
          priceCents: option.priceCents,
          notReserved: true,
          delegated: false,
          ...(option.alternativeTo ? { alternativeTo: option.alternativeTo.toISOString() } : {}),
        },
      }),
    tx,
  );
  await audit(tx, {
    type: "option.available",
    entityType: "search",
    entityId: search.id,
    payload: { optionId: option.id, fieldId: option.fieldId },
  });
  c.events.push({ type: "option.updated", userId: search.userId, searchId: search.id, optionId: option.id });
  await refreshSearch(c, search.id);
}

/**
 * A positive availability event on [start,end): assign it (docs/01 §5.1).
 *  1. first-choice searches, FIFO by creation -> auto-commit;
 *  2. other auto-ON searches (deterministic order: creation, id) -> commit;
 *  3. remaining manual searches -> option `available` + «Non è riservato…» notification.
 */
export async function arbitrateSlot(c: Ctx, fieldId: string, start: Date, end: Date, opts: ArbitrationOpts = {}): Promise<ArbitrationResult> {
  const { tx } = c;
  const info = await slotInfo(tx, fieldId, start, end);
  if (!isBookable(info)) return { committed: false, offered: 0 };

  const cands = (await optionsOnSlot(c, fieldId, start, ["pending", "available"])).filter(
    (r) => r.option.endAt.getTime() === end.getTime(),
  );
  const byFifo = (a: (typeof cands)[number], b: (typeof cands)[number]) =>
    a.search.createdAt.getTime() - b.search.createdAt.getTime() || a.search.id.localeCompare(b.search.id);

  // an alternative time (Trello #99) is only ever proposed: never booked by itself, whatever the search's mode
  const tier1 = cands.filter((r) => r.option.alternativeTo == null && r.search.effectiveFirstChoiceStructureId === r.option.structureId).sort(byFifo);
  const tier2 = cands
    .filter((r) => r.option.alternativeTo == null && r.search.effectiveFirstChoiceStructureId !== r.option.structureId && r.search.mode === "auto")
    .sort(byFifo);
  const tier3 = cands
    .filter((r) => r.option.alternativeTo != null || (r.search.effectiveFirstChoiceStructureId !== r.option.structureId && r.search.mode !== "auto"))
    .sort(byFifo);

  for (const r of tier1) {
    const res = await commitOption(c, r.search.id, r.option.id, "auto_first_choice", opts);
    if (res.ok) return { committed: true, bookingId: res.bookingId, silent: res.silent, offered: 0 };
    if (res.reason === "not_available") return { committed: false, offered: 0 };
  }
  for (const r of tier2) {
    const res = await commitOption(c, r.search.id, r.option.id, "auto_mode", opts);
    if (res.ok) return { committed: true, bookingId: res.bookingId, silent: res.silent, offered: 0 };
    if (res.reason === "not_available") return { committed: false, offered: 0 };
  }

  let offered = 0;
  if (tier3.length > 0) {
    const label = await slotLabels(c, fieldId);
    for (const r of tier3) {
      if (r.option.state === "available") continue;
      // one offer per structure: the player already has an available leg on this one
      const [offered1] = await tx
        .select({ id: searchOptions.id })
        .from(searchOptions)
        .where(
          and(
            eq(searchOptions.searchId, r.search.id),
            eq(searchOptions.structureId, r.option.structureId),
            eq(searchOptions.state, "available"),
          ),
        )
        .limit(1);
      if (offered1) continue;
      await offerOption(c, r, label);
      offered++;
    }
  }
  return { committed: false, offered };
}

/** Convenience: arbitrate a slot in its own transaction (field lock taken here). */
export function arbitrateSlotTx(fieldId: string, start: Date, end: Date): Promise<ArbitrationResult> {
  return runTx(async (c) => {
    await lockField(c.tx, fieldId);
    return arbitrateSlot(c, fieldId, start, end);
  });
}

export type AcceptResult =
  | { status: "booked"; bookingId: string; code: string; duplicate?: boolean }
  | { status: "not_available"; reason?: CommitFailure; /** the failed «Sì» killed the last live option and closed the search */ exhausted?: boolean }
  | { status: "duplicate" }
  | { status: "forbidden" | "not_found" };

/**
 * Manual «Sì» on an `available` option. Revalidates the internal calendar only, no timers:
 * a click after 30 minutes succeeds or reports `not_available` (docs/01 §0.9).
 */
export async function acceptOption(
  searchId: string,
  optionId: string,
  opts: { userId?: string; idempotencyKey?: string } = {},
): Promise<AcceptResult> {
  const [probe] = await schema_db_select(optionId, searchId);
  if (!probe) return { status: "not_found" };
  if (opts.userId && probe.userId !== opts.userId) return { status: "forbidden" };

  return runTx(async (c) => {
    const { tx } = c;
    await lockField(tx, probe.fieldId);
    if (!(await claimKey(tx, opts.idempotencyKey, "acceptOption"))) return { status: "duplicate" } as AcceptResult;

    const [option] = await tx.select().from(searchOptions).where(eq(searchOptions.id, optionId));
    if (!option) return { status: "not_found" } as AcceptResult;
    if (option.state === "booked") {
      const [b] = await tx.select().from(bookings).where(eq(bookings.searchId, searchId));
      if (b) return { status: "booked", bookingId: b.id, code: b.code, duplicate: true } as AcceptResult;
    }
    if (option.state !== "available") return { status: "not_available" } as AcceptResult;

    // an offer whose time has already started cannot be booked (an alternative time proposed long ago)
    const res: CommitResult = option.startAt <= new Date() ? { ok: false, reason: "not_available" } : await commitOption(c, searchId, optionId, "manual");
    if (res.ok) return { status: "booked", bookingId: res.bookingId, code: res.code } as AcceptResult;

    // the click lost the race (or the calendar changed): the option is no longer selectable
    await tx
      .update(searchOptions)
      .set({ state: "lost", updatedAt: new Date() })
      .where(and(eq(searchOptions.id, optionId), inArray(searchOptions.state, ["pending", "available"])));
    await audit(tx, {
      type: "option.accept_failed",
      entityType: "search",
      entityId: searchId,
      actorUserId: probe.userId,
      actorRole: "player",
      payload: { optionId, reason: res.reason },
    });
    c.events.push({ type: "option.updated", userId: probe.userId, searchId, optionId });
    let exhausted = false;
    if (res.reason !== "search_closed") {
      exhausted = (await refreshSearch(c, searchId)).status === "NO_AVAILABILITY";
      // the other legs of the structure get a chance of their own
      queueReevaluate(c, searchId, option.structureId);
    }
    return { status: "not_available", reason: res.reason, exhausted } as AcceptResult;
  });
}

async function schema_db_select(optionId: string, searchId: string) {
  return db
    .select({ fieldId: searchOptions.fieldId, userId: searches.userId })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(and(eq(searchOptions.id, optionId), eq(searchOptions.searchId, searchId)));
}

/** «No» on a proposal: the option is dropped for this search only; the slot stays open for others. */
export async function declineOption(
  searchId: string,
  optionId: string,
  opts: { userId?: string } = {},
): Promise<{ status: "declined" | "not_available" | "forbidden" | "not_found"; exhausted?: boolean }> {
  const [probe] = await schema_db_select(optionId, searchId);
  if (!probe) return { status: "not_found" };
  if (opts.userId && probe.userId !== opts.userId) return { status: "forbidden" };
  const dropped: string[] = [];
  return runTx(async (c) => {
    const { tx } = c;
    dropped.length = 0;
    const [opt] = await tx.select().from(searchOptions).where(eq(searchOptions.id, optionId));
    if (!opt || opt.state !== "available") return { status: "not_available" as const };
    // «No» refuses the structure: every leg of the group is closed for this search
    const closed = await tx
      .update(searchOptions)
      .set({ state: "unavailable", declinedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(searchOptions.searchId, searchId),
          eq(searchOptions.structureId, opt.structureId),
          inArray(searchOptions.state, ["pending", "available"]),
        ),
      )
      .returning();
    for (const o of closed) {
      for (const ch of await cancelOrphanChecks(c, o.fieldId, o.startAt, o.endAt)) dropped.push(ch.id);
    }
    await audit(tx, {
      type: "option.declined",
      entityType: "search",
      entityId: searchId,
      actorUserId: probe.userId,
      actorRole: "player",
      payload: { optionId },
    });
    for (const o of closed) c.events.push({ type: "option.updated", userId: probe.userId, searchId, optionId: o.id });
    const after = await refreshSearch(c, searchId);
    if (dropped.length) c.after.push(() => closeCheckOps(dropped));
    // the refusal may have closed the search (nothing pending or available left)
    return { status: "declined" as const, exhausted: after.status === "NO_AVAILABILITY" };
  });
}

/**
 * Dopo che un intervallo si e' aperto: ogni intervallo esatto con opzioni `pending`/`available` di ricerche attive sul campo che
 * lo tocca viene arbitrato (ognuno nella sua transazione, con il blocco del campo). Serve perche' uno slot si apre anche per
 * copertura: l'opzione delle 17:30 si sveglia quando si apre il pezzo che le mancava, non solo se si apre esattamente lei.
 * Un errore su un intervallo non ferma gli altri.
 */
export async function arbitrateCoveredTx(fieldId: string, from: Date, to: Date): Promise<void> {
  try {
    await arbitrateCovered(fieldId, from, to);
  } catch (err) {
    console.error("[arbitration] reading the covered slots failed", fieldId, from.toISOString(), err);
  }
}

async function arbitrateCovered(fieldId: string, from: Date, to: Date): Promise<void> {
  const spans = await db
    .selectDistinct({ startAt: searchOptions.startAt, endAt: searchOptions.endAt })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(
      and(
        eq(searchOptions.fieldId, fieldId),
        inArray(searchOptions.state, ["pending", "available"]),
        inArray(searches.status, [...ACTIVE_SEARCH]),
        lt(searchOptions.startAt, to),
        gt(searchOptions.endAt, from),
      ),
    )
    .orderBy(searchOptions.startAt, searchOptions.endAt);
  for (const s of spans) {
    try {
      await arbitrateSlotTx(fieldId, s.startAt, s.endAt);
    } catch (err) {
      console.error("[arbitration] arbitration of the covered slot failed", fieldId, s.startAt.toISOString(), err);
    }
  }
}
