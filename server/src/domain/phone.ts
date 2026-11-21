/**
 * Phone policy (docs/03 §4-5, D2): fallback call for unanswered checks inside the allowed windows,
 * retry of unanswered calls with a limit, escalation. Booking notices never fall back and never
 * change the booking status.
 */
import { and, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { completeOperation, runInOperation } from "../metering";
import type { CallOutcomeInput } from "./commands";
import { domainConfig } from "./config";
import { refreshSearch } from "./searchState";
import { enqueueNotification } from "./ports";
import { finishCheckOp } from "./metering";
import { settleYesPool } from "./answer";
import { cancelCheckOutbox, liveCandidates, queueGroupsAt, resetCandidateSlots, wantedCandidates } from "./slots";
import { addDays, isoWeekday, localToUtc, utcToLocal } from "./time";
import { audit, runTx } from "./tx";

const { callWindows, structures, availabilityChecks, notificationsOutbox, searchOptions, operations } = schema;

/** «Durante il giorno 09:00-21:00»: used when the gestore has not configured any window yet. */
const DEFAULT_WINDOW = { startMinute: 9 * 60, endMinute: 21 * 60 };

/**
 * First instant >= `from` at which a phone call is allowed (the later of `from` and the window start,
 * strictly before the window end). Exceptions by date replace that day's weekly windows. Europe/Rome.
 */
export async function nextCallTime(structureId: string, from: Date): Promise<Date | null> {
  const [st] = await db.select({ tz: structures.timezone }).from(structures).where(eq(structures.id, structureId));
  const tz = st?.tz ?? domainConfig.timezone;
  const rows = await db.select().from(callWindows).where(eq(callWindows.structureId, structureId));
  const configured = rows.length > 0;
  const startLocal = utcToLocal(from, tz);
  let day = { year: startLocal.year, month: startLocal.month, day: startLocal.day };

  for (let i = 0; i < 15; i++, day = addDays(day, 1)) {
    const dateKey = `${String(day.year).padStart(4, "0")}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`;
    let wins: Array<{ startMinute: number; endMinute: number }>;
    if (!configured) {
      wins = [DEFAULT_WINDOW];
    } else {
      const exc = rows.filter((r) => r.exceptionDate === dateKey);
      const source = exc.length > 0 ? exc : rows.filter((r) => r.exceptionDate == null && r.dayOfWeek === isoWeekday(day));
      wins = source.filter((r) => r.enabled).sort((a, b) => a.startMinute - b.startMinute);
    }
    for (const w of wins) {
      const startUtc = localToUtc(day.year, day.month, day.day, Math.floor(w.startMinute / 60), w.startMinute % 60, tz);
      const endUtc =
        w.endMinute >= 1440
          ? localToUtc(day.year, day.month, day.day + 1, 0, 0, tz)
          : localToUtc(day.year, day.month, day.day, Math.floor(w.endMinute / 60), w.endMinute % 60, tz);
      if (from < endUtc) return from > startUtc ? from : startUtc;
    }
  }
  return null;
}

export async function isWithinCallWindow(structureId: string, at: Date): Promise<boolean> {
  const t = await nextCallTime(structureId, at);
  return t != null && t.getTime() === at.getTime();
}

async function checkOperationContext(checkId: string) {
  const [op] = await db
    .select({ id: operations.id })
    .from(operations)
    .where(and(eq(operations.type, "availability_check"), eq(operations.checkId, checkId)))
    .limit(1);
  return op ? { operationId: op.id, type: "availability_check" as const } : undefined;
}

export type FallbackResult =
  | { status: "enqueued"; notBefore: Date }
  | { status: "skipped"; reason: "not_found" | "not_checking" | "already_called" | "too_early" | "no_window" };

/**
 * Fires `GESTORE_CHECK_FALLBACK_MINUTES` after a check was requested (at once when the gestore's principal channel
 * is the phone). If the check is still CHECKING it
 * enqueues ONE phone call (same anonymous question) no earlier than the next allowed window; if the check
 * is answered before the window starts the call is withdrawn by answerCheck.
 */
export async function runCheckFallback(checkId: string, now = new Date()): Promise<FallbackResult> {
  const [first] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
  // a «sì» is waiting for its field: if the wanted fields shrank to one, that one is the answer and no call is needed
  if (first?.status === "CHECKING" && first.yesAt) await settleYesPool(checkId);
  const [check] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
  if (!check) return { status: "skipped", reason: "not_found" };
  if (check.status !== "CHECKING") return { status: "skipped", reason: "not_checking" };
  if (check.phoneAttempts > 0) return { status: "skipped", reason: "already_called" };
  if (check.fallbackAt && now < check.fallbackAt) return { status: "skipped", reason: "too_early" };
  const notBefore = await nextCallTime(check.structureId, now);
  if (!notBefore) return { status: "skipped", reason: "no_window" };

  const [structureRow] = await db.select({ name: structures.name }).from(structures).where(eq(structures.id, check.structureId));
  const ctx = await checkOperationContext(checkId);

  const res = await runTx(async (c) => {
    const claimed = await c.tx
      .update(availabilityChecks)
      .set({ phoneAttempts: 1 })
      .where(
        and(
          eq(availabilityChecks.id, checkId),
          eq(availabilityChecks.status, "CHECKING"),
          eq(availabilityChecks.phoneAttempts, 0),
          or(isNull(availabilityChecks.fallbackAt), lte(availabilityChecks.fallbackAt, now)),
        ),
      )
      .returning();
    if (claimed.length === 0) return false;
    // the question is about the format; after a «sì» without a field it only asks which one among the wanted fields
    // (the phase comes from the claimed row: a yes may have arrived since the first read)
    const wantedNow = await wantedCandidates(c.tx, check);
    const wanted = wantedNow.length > 0 ? wantedNow : await liveCandidates(c.tx, check);
    const phase = claimed[0]!.yesAt ? "choose_field" : "ask";
    const send = () =>
      enqueueNotification(c.tx, {
        kind: "check.fallback_call",
        structureId: check.structureId,
        channel: "phone",
        notBefore,
        payload: {
          checkId,
          structureId: check.structureId,
          structureName: structureRow?.name,
          footballType: check.footballType,
          fieldsList: wanted.map((w) => w.name).join(", "),
          phase,
          startAt: check.startAt.toISOString(),
          endAt: check.endAt.toISOString(),
          phoneAttempt: 1,
        },
      });
    if (ctx) await runInOperation(ctx, send);
    else await send();
    await audit(c.tx, {
      type: "availability.check.fallback_call.requested",
      entityType: "check",
      entityId: checkId,
      payload: { notBefore, deferred: notBefore.getTime() > now.getTime(), phase },
    });
    return true;
  });
  if (!res) return { status: "skipped", reason: "already_called" };
  return { status: "enqueued", notBefore };
}

/** Safety net for restarts: fire the fallback of every check whose time has come. */
export async function sweepDueFallbacks(now = new Date()): Promise<number> {
  const due = await db
    .select({ id: availabilityChecks.id })
    .from(availabilityChecks)
    .where(
      and(
        eq(availabilityChecks.status, "CHECKING"),
        eq(availabilityChecks.phoneAttempts, 0),
        lte(availabilityChecks.fallbackAt, now),
      ),
    );
  let n = 0;
  for (const d of due) {
    try {
      const r = await runCheckFallback(d.id, now);
      if (r.status === "enqueued") n++;
    } catch (err) {
      console.error("[phone] fallback sweep failed for check", d.id, err);
    }
  }
  // a «sì» whose field never came: the phone path is exhausted (nothing queued, nothing recent) -> the check expires
  const cutoff = new Date(now.getTime() - 60 * 60_000);
  const stuck = await db.execute(
    sql`select c.id from availability_checks c
        where c.status = 'CHECKING' and c.yes_at is not null and c.yes_at < ${cutoff}
          and not exists (
            select 1 from notifications_outbox o
            where o.kind = 'check.fallback_call' and o.payload->>'checkId' = c.id::text
              and (o.status = 'pending' or coalesce(o.sent_at, o.created_at) > ${cutoff}))`,
  );
  for (const row of stuck.rows as Array<{ id: string }>) {
    try {
      await settleThenExpire(row.id);
    } catch (err) {
      console.error("[phone] expiry sweep failed for check", row.id, err);
    }
  }
  return n;
}

/** A check that gave up: if its wanted fields shrank to one after the yes, that one is the answer; otherwise it expires. */
async function settleThenExpire(checkId: string) {
  await settleYesPool(checkId);
  await expireCheck(checkId);
}

/** The fallback call found nobody: the check expires, waiting options are dropped (op not_completed). */
async function expireCheck(checkId: string) {
  await runTx(async (c) => {
    const { tx } = c;
    const [ch] = await tx
      .update(availabilityChecks)
      .set({ status: "EXPIRED", reason: "no_answer" })
      .where(and(eq(availabilityChecks.id, checkId), eq(availabilityChecks.status, "CHECKING")))
      .returning();
    if (!ch) return;
    await cancelCheckOutbox(tx, [checkId], "expired");
    await queueGroupsAt(c, ch);
    // every candidate goes back to UNKNOWN (guarded: only the rows this check still owns)
    await resetCandidateSlots(tx, ch);
    const waiting = await tx
      .update(searchOptions)
      .set({ state: "unavailable", updatedAt: new Date() })
      .where(and(eq(searchOptions.checkId, checkId), eq(searchOptions.state, "pending")))
      .returning();
    await audit(tx, { type: "availability.check.expired", entityType: "check", entityId: checkId });
    for (const sid of [...new Set(waiting.map((w) => w.searchId))].sort()) await refreshSearch(c, sid); // fixed order: search rows are locked
    c.after.push(() => finishCheckOp(checkId, "not_completed"));
  });
}

/** A fallback call row retired by the dispatcher (no enabled call window): audited escalation, then the check expires. */
export async function expireFallbackNoWindow(input: { outboxId: string }): Promise<void> {
  const [row] = await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.id, input.outboxId));
  if (row?.kind === "gestore.booking_cancelled") {
    // informational call with no enabled window: nothing to expire, only the audited escalation
    await db.insert(schema.eventsAudit).values({
      type: "booking.cancelled.call.escalated",
      entityType: "booking",
      entityId: row.bookingId ?? undefined,
      actorRole: "system",
      payload: { attempts: 1, reason: "no_window" },
    });
    return;
  }
  if (!row || row.kind !== "check.fallback_call") return;
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const checkId = typeof payload.checkId === "string" ? payload.checkId : undefined;
  if (!checkId) return;
  const [ch] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
  if (!ch || ch.status !== "CHECKING") return;
  await db.insert(schema.eventsAudit).values({
    type: "availability.check.fallback_call.escalated",
    entityType: "check",
    entityId: checkId,
    actorRole: "system",
    payload: { attempts: typeof payload.phoneAttempt === "number" ? payload.phoneAttempt : 1, reason: "no_window" },
    operationId: typeof payload.operationId === "string" ? payload.operationId : null,
  });
  await settleThenExpire(checkId);
}

/**
 * Result of a phone call placed by the dispatcher for a `booking.notice` or a `check.fallback_call`.
 * Answered: done. No answer: retry every PHONE_RETRY_INTERVAL_MIN up to PHONE_RETRY_MAX retries, then an
 * audited escalation. The booking is never touched (docs/03 §4: «Non dipende dall'esito della chiamata»).
 */
export async function recordCallOutcome(input: CallOutcomeInput, now = new Date()): Promise<void> {
  const [row] = await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.id, input.outboxId));
  if (!row) return;
  const isBookingNotice = row.kind === "booking.notice";
  // informational calls (no tools): the booking notice and «annullata dal giocatore» share the retry policy; only the audit names differ
  const isNotice = isBookingNotice || row.kind === "gestore.booking_cancelled";
  const isFallback = row.kind === "check.fallback_call";
  if (!isNotice && !isFallback) return;
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const attempt = typeof payload.phoneAttempt === "number" ? payload.phoneAttempt : 1;
  const operationId = typeof payload.operationId === "string" ? payload.operationId : undefined;
  const entity = isNotice
    ? { entityType: "booking", entityId: row.bookingId ?? undefined }
    : { entityType: "check", entityId: typeof payload.checkId === "string" ? payload.checkId : undefined };
  const prefix = isBookingNotice ? "booking.notice" : isNotice ? "booking.cancelled.call" : "availability.check.fallback_call";

  // the field question was answered without naming a field: the gestore is still choosing, so it counts as unanswered
  // (bounded retry inside the call windows, then the check expires); a bare yes is never turned into a guess
  let outcome = input.outcome;
  if (outcome === "answered" && isFallback && typeof payload.checkId === "string" && payload.phase === "choose_field") {
    const [ch] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, payload.checkId));
    if (ch && ch.status === "CHECKING" && ch.yesAt) outcome = "no_answer";
  }

  if (outcome === "answered") {
    await db
      .update(notificationsOutbox)
      .set({ status: "sent", sentAt: now, providerRef: input.providerRef ?? row.providerRef, attempts: attempt })
      .where(eq(notificationsOutbox.id, row.id));
    await db.insert(schema.eventsAudit).values({
      type: isNotice ? `${prefix}.sent` : `${prefix}.answered`,
      ...entity,
      actorRole: "system",
      payload: { attempt, channel: "phone", providerRef: input.providerRef ?? null },
      operationId: operationId ?? null,
    });
    if (isBookingNotice && operationId) await completeOperation(operationId, "completed");
    if (isFallback && typeof payload.checkId === "string" && payload.phase !== "choose_field") {
      // a «sì» arrived while this «is a field free?» call was going on, without a field: the next call asks which one
      await db
        .update(availabilityChecks)
        .set({ phoneAttempts: 0 })
        .where(and(eq(availabilityChecks.id, payload.checkId), eq(availabilityChecks.status, "CHECKING"), isNotNull(availabilityChecks.yesAt)));
    }
    return;
  }

  if (outcome === "failed") {
    // technical failure: logged for operations, never duplicated into a retry loop, booking untouched
    await db
      .update(notificationsOutbox)
      .set({ status: "failed", lastError: input.reason?.slice(0, 500) ?? "provider_failure", providerRef: input.providerRef ?? row.providerRef, attempts: attempt })
      .where(eq(notificationsOutbox.id, row.id));
    await db.insert(schema.eventsAudit).values({
      type: `${prefix}.failed`,
      ...entity,
      actorRole: "system",
      payload: { attempt, channel: input.channel ?? "phone", ...(input.reason ? { reason: input.reason.slice(0, 500) } : {}) },
      operationId: operationId ?? null,
    });
    if (isBookingNotice && operationId) await completeOperation(operationId, "not_completed");
    return;
  }

  // no_answer
  await db
    .update(notificationsOutbox)
    .set({ status: "failed", lastError: "no_answer", providerRef: input.providerRef ?? row.providerRef, attempts: attempt })
    .where(eq(notificationsOutbox.id, row.id));
  await db.insert(schema.eventsAudit).values({
    type: isNotice ? `${prefix}${isBookingNotice ? ".call" : ""}.no_answer` : `${prefix}.no_answer`,
    ...entity,
    actorRole: "system",
    payload: { attempt, channel: "phone" },
    operationId: operationId ?? null,
  });

  const checkId = typeof payload.checkId === "string" ? payload.checkId : undefined;
  let retryPhase: unknown = payload.phase;
  let budget = attempt; // attempts counted against PHONE_RETRY_MAX
  let retryFields: string | undefined;
  if (isFallback && checkId) {
    const [ch] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
    if (!ch || ch.status !== "CHECKING") return; // answered meanwhile: no more calls
    if (ch.yesAt) {
      // the yes came in meanwhile: the retry asks only which field, and the field question has its own retry budget
      if (payload.phase !== "choose_field") budget = 1;
      retryPhase = "choose_field";
      retryFields = await runTx(async (c) => {
        const w = await wantedCandidates(c.tx, ch);
        return (w.length > 0 ? w : await liveCandidates(c.tx, ch)).map((x) => x.name).join(", ");
      });
    }
    await db.update(availabilityChecks).set({ phoneAttempts: budget }).where(eq(availabilityChecks.id, checkId));
  }

  const retriesDone = budget - 1;
  if (retriesDone >= domainConfig.phoneRetryMax) {
    await db.insert(schema.eventsAudit).values({
      type: isNotice ? `${prefix}${isBookingNotice ? ".call" : ""}.escalated` : `${prefix}.escalated`,
      ...entity,
      actorRole: "system",
      payload: { attempts: attempt, reason: "unreachable" },
      operationId: operationId ?? null,
    });
    if (isBookingNotice && operationId) await completeOperation(operationId, "not_completed");
    if (isFallback && checkId) await settleThenExpire(checkId);
    return; // the booking stays BOOKED
  }

  let notBefore = new Date(now.getTime() + domainConfig.phoneRetryIntervalMin * 60_000);
  if ((isFallback || row.kind === "gestore.booking_cancelled") && row.structureId) {
    // retries of a fallback question (and of the «annullata dal giocatore» call) stay inside the allowed call windows
    const inWindow = await nextCallTime(row.structureId, notBefore);
    if (!inWindow) {
      // no enabled window: no retry can be placed, so the check expires like when the retries run out
      await db.insert(schema.eventsAudit).values({
        type: `${prefix}.escalated`,
        ...entity,
        actorRole: "system",
        payload: { attempts: attempt, reason: "no_window" },
        operationId: operationId ?? null,
      });
      if (checkId) await settleThenExpire(checkId);
      return;
    }
    notBefore = inWindow;
  }
  // «annullata dal giocatore»: a call after the game's start time is pointless
  if (row.kind === "gestore.booking_cancelled") {
    const startAt = typeof payload.startAt === "string" ? Date.parse(payload.startAt) : NaN;
    if (Number.isFinite(startAt) && notBefore.getTime() >= startAt) {
      await db.insert(schema.eventsAudit).values({
        type: "booking.cancelled.call.expired",
        ...entity,
        actorRole: "system",
        payload: { attempts: attempt, reason: "game_started" },
        operationId: operationId ?? null,
      });
      return;
    }
  }
  // the busy-deferral counter belongs to the row that was deferred, not to its retries
  const { deferrals: _deferrals, ...rest } = payload;
  await db.insert(notificationsOutbox).values({
    kind: row.kind,
    userId: row.userId,
    structureId: row.structureId,
    bookingId: row.bookingId,
    channel: "phone",
    payload: {
      ...rest,
      ...(retryPhase !== undefined ? { phase: retryPhase } : {}),
      ...(retryFields !== undefined ? { fieldsList: retryFields } : {}),
      phoneAttempt: budget + 1,
    },
    nextAttemptAt: notBefore,
  });
}
