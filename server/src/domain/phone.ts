/**
 * Phone policy (docs/03 §4-5, D2): fallback call for unanswered checks inside the allowed windows,
 * retry of unanswered calls with a limit, escalation. Booking notices never fall back and never
 * change the booking status.
 */
import { firstNameOf } from "@cecampo/shared";
import { and, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { completeOperation, runInOperation } from "../metering";
import type { CallOutcomeInput } from "./commands";
import { domainConfig } from "./config";
import { refreshSearch } from "./searchState";
import { enqueueNotification } from "./ports";
import { finishCheckOp } from "./metering";
import { publishCheckProgress } from "./progress";
import { settleYesPool } from "./answer";
import { cancelCheckOutbox, liveCandidates, queueGroupsAt, resetCandidateSlots, wantedCandidates } from "./slots";
import { addDays, isoWeekday, localToUtc, utcToLocal } from "./time";
import { audit, runTx } from "./tx";

const { callWindows, structures, availabilityChecks, notificationsOutbox, searchOptions, operations, changeRequests, bookings, fields, users } = schema;

/** Chiamate solo informative al gestore (nessun tool, nessuna risposta attesa): prefisso degli audit. */
const INFO_CALL_AUDIT: Record<string, string> = { "gestore.booking_cancelled": "booking.cancelled.call", "gestore.move_result": "booking.move_result.call" };

/** «Durante il giorno 09:00-21:00»: used when the gestore has not configured any window yet. */
const DEFAULT_WINDOW = { startMinute: 9 * 60, endMinute: 21 * 60 };

type CallWin = { startMinute: number; endMinute: number };

/**
 * Pure core of the call windows: the first instant >= `from` inside a window (the later of `from` and the window start, strictly
 * before the window end), looking up to 15 days ahead. `winsOf(day, dateKey)` gives the day's windows in order (`dateKey` is YYYY-MM-DD).
 */
export function nextWindowTime(
  from: Date,
  tz: string,
  winsOf: (day: { year: number; month: number; day: number }, dateKey: string) => CallWin[],
): Date | null {
  const startLocal = utcToLocal(from, tz);
  let day = { year: startLocal.year, month: startLocal.month, day: startLocal.day };
  for (let i = 0; i < 15; i++, day = addDays(day, 1)) {
    const dateKey = `${String(day.year).padStart(4, "0")}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`;
    for (const w of winsOf(day, dateKey)) {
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

/** First instant >= `from` inside the default window 09:00-21:00 (Europe/Rome): the players, who have no windows of their own. */
export function nextDefaultCallTime(from: Date, tz: string = domainConfig.timezone): Date | null {
  return nextWindowTime(from, tz, () => [DEFAULT_WINDOW]);
}

/**
 * First instant >= `from` at which a phone call to the structure is allowed (its windows, else the default one). Exceptions by date
 * replace that day's weekly windows. Europe/Rome.
 */
export async function nextCallTime(structureId: string, from: Date): Promise<Date | null> {
  const [st] = await db.select({ tz: structures.timezone }).from(structures).where(eq(structures.id, structureId));
  const tz = st?.tz ?? domainConfig.timezone;
  const rows = await db.select().from(callWindows).where(eq(callWindows.structureId, structureId));
  if (rows.length === 0) return nextDefaultCallTime(from, tz);
  return nextWindowTime(from, tz, (day, dateKey) => {
    const exc = rows.filter((r) => r.exceptionDate === dateKey);
    const source = exc.length > 0 ? exc : rows.filter((r) => r.exceptionDate == null && r.dayOfWeek === isoWeekday(day));
    return source.filter((r) => r.enabled).sort((x, y) => x.startMinute - y.startMinute);
  });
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
    c.after.push(() => publishCheckProgress(checkId)); // «chiamata prevista alle…»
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

export type ChangeRequestFallbackResult =
  | { status: "enqueued"; notBefore: Date; recipientRole: "gestore" | "player" }
  | { status: "skipped"; reason: "not_found" | "not_pending" | "already_called" | "too_early" | "no_window" | "too_late" | "no_phone" | "disabled" };

/**
 * Chiamata di ripiego di una richiesta di spostamento senza risposta (Trello #79/#80 S6b), sul modello di `runCheckFallback`.
 * Scatta a `fallbackAt` (subito se il telefono e' il canale principale del gestore, GESTORE_CHECK_FALLBACK_MINUTES dopo altrimenti):
 * se la richiesta e' ancora `pending` accoda UNA chiamata `move.fallback_call` alla controparte, non prima della prossima finestra
 * di chiamata e solo se parte prima della scadenza. Se la richiesta si chiude prima, `retireRequestOutbox` ritira la riga.
 * Destinatario: chi non ha chiesto. Il gestore (richiesta del giocatore): finestre della struttura, telefono del gestore. Il giocatore (richiesta
 * del gestore, S7): finestra 09-21 Europe/Rome, il SUO telefono (`users.phone_e164`); la riga ha solo `userId`, `structureId` NULL, cosi' il
 * dispatcher non compone mai il numero della struttura e i tool vocali sono quelli del giocatore.
 */
export async function runChangeRequestFallback(requestId: string, now = new Date()): Promise<ChangeRequestFallbackResult> {
  if (!domainConfig.moveRequests) return { status: "skipped", reason: "disabled" }; // flag off: no call, even for a request created before
  const [req] = await db.select().from(changeRequests).where(eq(changeRequests.id, requestId));
  if (!req) return { status: "skipped", reason: "not_found" };
  if (req.status !== "pending") return { status: "skipped", reason: "not_pending" };
  if (req.phoneAttempts > 0) return { status: "skipped", reason: "already_called" };
  if (req.fallbackAt && now < req.fallbackAt) return { status: "skipped", reason: "too_early" };
  const recipientRole = req.requestedBy === "player" ? ("gestore" as const) : ("player" as const);
  if (now >= req.expiresAt) return { status: "skipped", reason: "too_late" };
  const notBefore = recipientRole === "gestore" ? await nextCallTime(req.structureId, now) : nextDefaultCallTime(now);
  if (!notBefore) return { status: "skipped", reason: "no_window" };
  if (notBefore >= req.expiresAt) return { status: "skipped", reason: "too_late" };

  const [b] = await db.select().from(bookings).where(eq(bookings.id, req.bookingId));
  if (!b) return { status: "skipped", reason: "not_found" };
  const [structureRow] = await db.select({ name: structures.name }).from(structures).where(eq(structures.id, req.structureId));
  const fieldNames = new Map(
    (await db.select({ id: fields.id, name: fields.name }).from(fields).where(inArray(fields.id, [req.fromFieldId, req.toFieldId]))).map((f) => [f.id, f.name]),
  );
  const [requester] = req.requestedByUserId ? await db.select({ name: users.name }).from(users).where(eq(users.id, req.requestedByUserId)) : [];
  // the player is called on their own number: no number, no call (nothing claimed, the request stays pending until it expires)
  const [callee] = recipientRole === "player" && b.userId ? await db.select({ name: users.name, firstName: users.firstName, phone: users.phoneE164, verifiedAt: users.phoneVerifiedAt }).from(users).where(eq(users.id, b.userId)) : [];
  if (recipientRole === "player" && (!callee?.phone || !callee.verifiedAt)) {
    // claimed once (phone_attempts = 1) with an audit: the sweep and the queue stop re-running it, the request stays pending until it expires
    const claimed = await db
      .update(changeRequests)
      .set({ phoneAttempts: 1 })
      .where(and(eq(changeRequests.id, requestId), eq(changeRequests.status, "pending"), eq(changeRequests.phoneAttempts, 0)))
      .returning({ id: changeRequests.id });
    if (claimed.length > 0) {
      await audit(db, { type: "booking.move.fallback_call.escalated", entityType: "booking", entityId: b.id, payload: { requestId, attempts: 0, reason: "no_phone" } });
    }
    return { status: "skipped", reason: "no_phone" };
  }
  const [commitOp] = await db
    .select({ id: operations.id })
    .from(operations)
    .where(and(eq(operations.type, "booking_commit"), eq(operations.bookingId, b.id)))
    .limit(1);

  const res = await runTx(async (c) => {
    const claimed = await c.tx
      .update(changeRequests)
      .set({ phoneAttempts: 1 })
      .where(
        and(
          eq(changeRequests.id, requestId),
          eq(changeRequests.status, "pending"),
          eq(changeRequests.phoneAttempts, 0),
          or(isNull(changeRequests.fallbackAt), lte(changeRequests.fallbackAt, now)),
        ),
      )
      .returning({ id: changeRequests.id });
    if (claimed.length === 0) return false;
    const send = () =>
      enqueueNotification(c.tx, {
        kind: "move.fallback_call",
        // the player's row has NO structureId: with it the dispatcher would dial the structure's phone and the tools would be the gestore's
        ...(recipientRole === "gestore" ? { structureId: req.structureId } : { userId: b.userId }),
        bookingId: b.id,
        channel: "phone",
        notBefore,
        payload: {
          requestId,
          recipientRole,
          bookingId: b.id,
          code: b.code,
          structureName: structureRow?.name,
          fieldName: fieldNames.get(req.fromFieldId),
          newFieldName: fieldNames.get(req.toFieldId),
          fromFieldId: req.fromFieldId,
          toFieldId: req.toFieldId,
          startAt: req.fromStartAt.toISOString(),
          endAt: req.fromEndAt.toISOString(),
          toStartAt: req.toStartAt.toISOString(),
          toEndAt: req.toEndAt.toISOString(),
          expiresAt: req.expiresAt.toISOString(),
          // who is asked, and who asks: the gestore is told the player's name; the player hears the structure's
          calleeName: recipientRole === "player" ? (callee ? firstNameOf(callee) : "") || null : null,
          counterpartName: recipientRole === "player" ? (structureRow?.name ?? null) : (requester?.name ?? null),
          priceCents: b.priceCents,
          toPriceCents: req.toPriceCents,
          // Trello #111: al giocatore la chiamata dice che un «no» annulla la prenotazione (testo nella fase b)
          ...(req.requestedBy === "gestore" ? { onDecline: req.onDecline } : {}),
          phoneAttempt: 1,
        },
      });
    if (commitOp) await runInOperation({ operationId: commitOp.id, type: "booking_commit" }, send);
    else await send();
    await audit(c.tx, {
      type: "booking.move.fallback_call.requested",
      entityType: "booking",
      entityId: b.id,
      payload: { requestId, recipientRole, notBefore, deferred: notBefore.getTime() > now.getTime() },
    });
    return true;
  });
  if (!res) return { status: "skipped", reason: "already_called" };
  return { status: "enqueued", notBefore, recipientRole };
}

/** Safety net for restarts: fire the fallback of every pending move request whose time has come. `only` (test) limits the sweep. */
export async function sweepDueChangeRequestFallbacks(now = new Date(), only?: { requestIds?: string[] }): Promise<number> {
  const due = await db
    .select({ id: changeRequests.id })
    .from(changeRequests)
    .where(
      and(
        eq(changeRequests.status, "pending"),
        eq(changeRequests.phoneAttempts, 0),
        lte(changeRequests.fallbackAt, now),
        gt(changeRequests.expiresAt, now),
        only?.requestIds ? inArray(changeRequests.id, only.requestIds) : undefined,
      ),
    );
  let n = 0;
  for (const d of due) {
    try {
      const r = await runChangeRequestFallback(d.id, now);
      if (r.status === "enqueued") n++;
    } catch (err) {
      console.error("[phone] move-request fallback sweep failed for", d.id, err);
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
    c.events.push({ type: "check.updated", structureId: ch.structureId, checkId });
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
    c.after.push(() => publishCheckProgress(checkId, { anyState: true })); // la card mostra «nessuna risposta» anche se la ricerca resta aperta
    c.after.push(() => finishCheckOp(checkId, "not_completed"));
  });
}

/** A fallback call row retired by the dispatcher (no enabled call window): audited escalation, then the check expires. */
export async function expireFallbackNoWindow(input: { outboxId: string }): Promise<void> {
  const [row] = await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.id, input.outboxId));
  if (row && INFO_CALL_AUDIT[row.kind]) {
    // informational call with no enabled window: nothing to expire, only the audited escalation
    await db.insert(schema.eventsAudit).values({
      type: `${INFO_CALL_AUDIT[row.kind]}.escalated`,
      entityType: "booking",
      entityId: row.bookingId ?? undefined,
      actorRole: "system",
      payload: { attempts: 1, reason: "no_window" },
    });
    return;
  }
  if (row?.kind === "move.fallback_call") {
    // no enabled window: no call can be placed, the request stays pending until it expires (audited only while it is still pending)
    const mp = (row.payload ?? {}) as Record<string, unknown>;
    const rid = typeof mp.requestId === "string" ? mp.requestId : undefined;
    if (!rid) return;
    const [rq] = await db.select({ status: changeRequests.status }).from(changeRequests).where(eq(changeRequests.id, rid));
    if (rq?.status !== "pending") return;
    await db.insert(schema.eventsAudit).values({
      type: "booking.move.fallback_call.escalated",
      entityType: "booking",
      entityId: row.bookingId ?? undefined,
      actorRole: "system",
      payload: { requestId: rid, attempts: typeof mp.phoneAttempt === "number" ? mp.phoneAttempt : 1, reason: "no_window" },
      operationId: typeof mp.operationId === "string" ? mp.operationId : null,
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
  // informational calls (no tools): the booking notice, «annullata dal giocatore» and the outcome of a move request share the retry policy; only the audit names differ
  const isNotice = isBookingNotice || row.kind in INFO_CALL_AUDIT;
  const isFallback = row.kind === "check.fallback_call";
  const isMove = row.kind === "move.fallback_call";
  if (!isNotice && !isFallback && !isMove) return;
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const attempt = typeof payload.phoneAttempt === "number" ? payload.phoneAttempt : 1;
  const operationId = typeof payload.operationId === "string" ? payload.operationId : undefined;
  const entity = isNotice || isMove
    ? { entityType: "booking", entityId: row.bookingId ?? undefined }
    : { entityType: "check", entityId: typeof payload.checkId === "string" ? payload.checkId : undefined };
  const prefix = isBookingNotice ? "booking.notice" : isNotice ? INFO_CALL_AUDIT[row.kind]! : isMove ? "booking.move.fallback_call" : "availability.check.fallback_call";
  const requestId = isMove && typeof payload.requestId === "string" ? payload.requestId : undefined;
  if (isMove && !requestId) return; // a move call row always names its request
  const withRequest = (p: Record<string, unknown>) => (requestId ? { requestId, ...p } : p);

  // the field question was answered without naming a field: the gestore is still choosing, so it counts as unanswered
  // (bounded retry inside the call windows, then the check expires); a bare yes is never turned into a guess
  let outcome = input.outcome;
  if (outcome === "answered" && isFallback && typeof payload.checkId === "string" && payload.phase === "choose_field") {
    const [ch] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, payload.checkId));
    if (ch && ch.status === "CHECKING" && ch.yesAt) outcome = "no_answer";
  }

  // the move request is still pending after the call: the counterpart did not decide (no tool answer), so it counts as unanswered
  // (bounded retry inside the call windows until the request expires); a spoken «va bene» without the tool is never turned into an answer
  if (outcome === "answered" && isMove && requestId) {
    const [rq] = await db.select({ status: changeRequests.status }).from(changeRequests).where(eq(changeRequests.id, requestId));
    if (rq?.status === "pending") outcome = "no_answer";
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
      payload: withRequest({ attempt, channel: "phone", providerRef: input.providerRef ?? null }),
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
    if (isFallback && typeof payload.checkId === "string") await publishCheckProgress(payload.checkId);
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
    payload: withRequest({ attempt, channel: "phone" }),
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

  let moveExpiresAt: number | undefined;
  if (isMove && requestId) {
    const [rq] = await db.select().from(changeRequests).where(eq(changeRequests.id, requestId));
    if (!rq || rq.status !== "pending") return; // decided meanwhile: no more calls
    if (!domainConfig.moveRequests) return; // flag off: no retry
    moveExpiresAt = rq.expiresAt.getTime();
    await db.update(changeRequests).set({ phoneAttempts: budget }).where(eq(changeRequests.id, requestId));
  }

  const retriesDone = budget - 1;
  if (retriesDone >= domainConfig.phoneRetryMax) {
    await db.insert(schema.eventsAudit).values({
      type: isNotice ? `${prefix}${isBookingNotice ? ".call" : ""}.escalated` : `${prefix}.escalated`,
      ...entity,
      actorRole: "system",
      payload: withRequest({ attempts: attempt, reason: "unreachable" }),
      operationId: operationId ?? null,
    });
    if (isBookingNotice && operationId) await completeOperation(operationId, "not_completed");
    if (isFallback && checkId) await settleThenExpire(checkId);
    return; // the booking stays BOOKED; a move request stays pending until it expires
  }

  let notBefore = new Date(now.getTime() + domainConfig.phoneRetryIntervalMin * 60_000);
  // the player's call row has no structureId: its windows are the default ones
  const playerCall = isMove && payload.recipientRole === "player";
  if ((isFallback || isMove || (row.kind in INFO_CALL_AUDIT)) && (row.structureId || playerCall)) {
    // retries of a fallback question (and of the informational calls to the gestore) stay inside the allowed call windows
    const inWindow = playerCall ? nextDefaultCallTime(notBefore) : await nextCallTime(row.structureId!, notBefore);
    if (!inWindow) {
      // no enabled window: no retry can be placed, so the check expires like when the retries run out
      await db.insert(schema.eventsAudit).values({
        type: `${prefix}.escalated`,
        ...entity,
        actorRole: "system",
        payload: withRequest({ attempts: attempt, reason: "no_window" }),
        operationId: operationId ?? null,
      });
      if (checkId) await settleThenExpire(checkId);
      return;
    }
    notBefore = inWindow;
  }
  // move request: a call at or after the request's expiry is pointless
  if (isMove && moveExpiresAt !== undefined && notBefore.getTime() >= moveExpiresAt) {
    await db.insert(schema.eventsAudit).values({
      type: "booking.move.fallback_call.expired",
      ...entity,
      actorRole: "system",
      payload: withRequest({ attempts: attempt, reason: "request_expired" }),
      operationId: operationId ?? null,
    });
    return;
  }
  // «annullata dal giocatore» / esito dello spostamento: a call after the game's start time is pointless
  if (row.kind in INFO_CALL_AUDIT) {
    const startAt = typeof payload.startAt === "string" ? Date.parse(payload.startAt) : NaN;
    if (Number.isFinite(startAt) && notBefore.getTime() >= startAt) {
      await db.insert(schema.eventsAudit).values({
        type: `${INFO_CALL_AUDIT[row.kind]}.expired`,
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
  const insertRetry = (tx: Pick<typeof db, "insert">) => tx.insert(notificationsOutbox).values({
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
  if (!isMove || !requestId) {
    await insertRetry(db);
    if (isFallback && checkId) await publishCheckProgress(checkId); // «nessuna risposta · nuovo tentativo alle…»
    return;
  }
  // a move retry is inserted under the request's row lock: an answer committed meanwhile leaves no orphan call row
  // (answerMoveRequest locks the same row before it retires the pending rows)
  await db.transaction(async (tx) => {
    const [rq] = await tx.select({ status: changeRequests.status }).from(changeRequests).where(eq(changeRequests.id, requestId)).for("update");
    if (rq?.status !== "pending") return;
    await insertRetry(tx as unknown as typeof db);
  });
}

