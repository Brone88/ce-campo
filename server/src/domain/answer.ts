/** answerCheck: the gestore's SÌ / NO to an anonymous availability check (docs/01 §4, docs/03 §2, UC14/15). */
import { and, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { canActOnStructure } from "./access";
import type { AnswerCheckInput, AnswerCheckResult, NeedsField } from "./commands";
import { arbitrateSlot, NOTICE_SKIPPED } from "./arbitration";
import { domainConfig } from "./config";
import { markBusy } from "./external";
import { finishCheckOp } from "./metering";
import { scheduler } from "./scheduler";
import { publishCheckProgress } from "./progress";
import {
  cancelCheckOutbox,
  liveCandidates,
  queueGroupsAt,
  resetCandidateSlots,
  upsertSlot,
  wantedCandidates,
  type CheckRow,
  type LiveCandidate,
} from "./slots";
import { audit, claimKey, lockFields, queueReevaluate, runTx, type Ctx, type Tx } from "./tx";

const { availabilityChecks, availabilityCheckFields, searchOptions, structures, fields, bookings, eventsAudit } = schema;

const choicesOf = (cands: LiveCandidate[]) => cands.map((x) => ({ ord: x.ord, fieldId: x.fieldId, name: x.name }));

async function needsFieldOf(tx: Tx, check: CheckRow, cands: LiveCandidate[]): Promise<NeedsField> {
  const [st] = await tx.select({ name: structures.name }).from(structures).where(eq(structures.id, check.structureId));
  return {
    checkId: check.id,
    structureName: st?.name ?? "",
    footballType: check.footballType,
    startAt: check.startAt.toISOString(),
    endAt: check.endAt.toISOString(),
    choices: choicesOf(cands),
  };
}

/** Every field a check may touch: its candidates and the active fields of its format at the structure (same set as evaluation). */
export async function checkLockSet(check: Pick<CheckRow, "id" | "structureId" | "footballType">): Promise<string[]> {
  const cands = await db.select({ f: availabilityCheckFields.fieldId }).from(availabilityCheckFields).where(eq(availabilityCheckFields.checkId, check.id));
  const sameFormat = await db
    .select({ id: fields.id })
    .from(fields)
    .where(and(eq(fields.structureId, check.structureId), eq(fields.footballType, check.footballType), eq(fields.status, "active")));
  return [...cands.map((c) => c.f), ...sameFormat.map((f) => f.id)];
}

interface Resolver {
  userId: string | null;
  role: "player" | "gestore" | "system" | "admin";
  channel: string;
}

/**
 * The yes is final: `chosen` is VERIFIED_FREE, the other candidates go back to UNKNOWN, the slot is arbitrated.
 * `inConversation`: the gestore just said it himself (not the admin, not a later settlement), so an automatic booking
 * made by this yes sends no notice and the reply to the yes carries it. Returns that booking, if any.
 */
async function resolveYes(
  c: Ctx,
  check: CheckRow,
  chosen: LiveCandidate,
  by: Resolver,
  reason: string | null,
  inConversation: boolean,
): Promise<{ bookingId: string } | undefined> {
  const { tx } = c;
  await tx
    .update(availabilityChecks)
    .set({
      status: "ANSWERED",
      answer: "yes",
      answeredAt: new Date(),
      fieldId: chosen.fieldId,
      occupiedFrom: null,
      occupiedTo: null,
      reason,
      channel: by.channel,
    })
    .where(eq(availabilityChecks.id, check.id));
  await cancelCheckOutbox(tx, [check.id], "answered");
  await audit(tx, {
    type: "availability.check.answered",
    entityType: "check",
    entityId: check.id,
    actorUserId: by.userId,
    actorRole: by.role,
    structureId: check.structureId,
    payload: { answer: "yes", channel: by.channel, fieldId: chosen.fieldId, from: null, to: null, reason },
  });
  c.after.push(() => finishCheckOp(check.id, "completed"));
  c.events.push({ type: "check.updated", structureId: check.structureId, checkId: check.id });

  // VERIFIED_FREE: free at the moment of the answer, NOT reserved (docs/01 §0.2); the others go back to UNKNOWN
  await upsertSlot(tx, chosen.fieldId, check.startAt, check.endAt, { state: "VERIFIED_FREE", source: "check", sourceRef: check.id });
  await resetCandidateSlots(tx, check);
  // legs on the other fields lose the link: they are evaluated again (a new question if the chosen field is taken)
  const unlinked = await tx
    .update(searchOptions)
    .set({ checkId: null, slotVersion: null, updatedAt: new Date() })
    .where(and(eq(searchOptions.checkId, check.id), eq(searchOptions.state, "pending"), ne(searchOptions.fieldId, chosen.fieldId)))
    .returning({ searchId: searchOptions.searchId, structureId: searchOptions.structureId });
  for (const l of unlinked) queueReevaluate(c, l.searchId, l.structureId);
  await queueGroupsAt(c, check);
  const arb = await arbitrateSlot(c, chosen.fieldId, check.startAt, check.endAt, { gestoreAnswered: inConversation, checkId: check.id });
  return arb.committed && arb.silent && arb.bookingId ? { bookingId: arb.bookingId } : undefined;
}

/**
 * The booking that a past «sì» of this check made without sending the notice (its reply may have been lost): a BOOKED
 * booking on the answered field and slot whose `booking.committed` audit says the notice was skipped.
 */
async function silentBookingOf(tx: Tx, check: CheckRow): Promise<{ bookingId: string } | undefined> {
  if (check.status !== "ANSWERED" || check.answer !== "yes" || !check.fieldId) return undefined;
  const [row] = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(eventsAudit, and(eq(eventsAudit.entityType, "booking"), eq(eventsAudit.entityId, sql`${bookings.id}::text`), eq(eventsAudit.type, "booking.committed")))
    .where(
      and(
        eq(bookings.fieldId, check.fieldId),
        eq(bookings.startAt, check.startAt),
        eq(bookings.endAt, check.endAt),
        eq(bookings.status, "BOOKED"),
        sql`${eventsAudit.payload}->>'noticeSkipped' = ${NOTICE_SKIPPED}`,
        sql`${eventsAudit.payload}->>'checkId' = ${check.id}`,
      ),
    )
    .limit(1);
  return row ? { bookingId: row.id } : undefined;
}

/**
 * A check that already got its «sì» and waits for the field: if the wanted fields shrank to exactly one, that is the
 * answer (it is never guessed among several). Called after a drop and when the fallback fires.
 */
export async function settleYesPool(checkId: string): Promise<void> {
  const [probe] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
  if (!probe || probe.status !== "CHECKING" || !probe.yesAt) return;
  const lockSet = await checkLockSet(probe);
  await runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, lockSet);
    const [check] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId)).for("update");
    if (!check || check.status !== "CHECKING" || !check.yesAt) return;
    if (check.startAt <= new Date()) return; // the slot started while waiting for the locks: no late booking
    const live = await liveCandidates(tx, check);
    const pool = await wantedCandidates(tx, check, live);
    if (pool.length !== 1) return;
    await resolveYes(c, check, pool[0]!, { userId: null, role: "system", channel: check.channel ?? "system" }, null, false);
  });
}

/** The interval a «no» busies: the one the gestore gave counts only when the question is effectively about one field (a single live candidate). */
const intervalOf = (check: CheckRow, live: LiveCandidate[], from: Date, to: Date): [Date, Date] => (live.length === 1 ? [from, to] : [check.startAt, check.endAt]);

export async function answerCheck(input: AnswerCheckInput): Promise<AnswerCheckResult> {
  const [probe] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, input.checkId));
  if (!probe) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, probe.structureId))) return { status: "rejected", reason: "forbidden" };

  const from = input.busyFrom ?? probe.startAt;
  const to = input.busyTo ?? probe.endAt;
  if (input.answer === "no" && (!(from < to) || !(from < probe.endAt && probe.startAt < to))) {
    return { status: "rejected", reason: "invalid_interval" };
  }

  const lockSet = await checkLockSet(probe);
  const choosing = input.fieldId != null || input.fieldOrd != null;
  // the choice step has its own key: «yes» and the choice may share the caller's base key, a stale choice never blocks another
  const key = input.idempotencyKey && choosing ? `${input.idempotencyKey}:f${input.fieldOrd ?? input.fieldId}` : input.idempotencyKey;

  // only the gestore himself (any structure member, on any channel) or the voice assistant on his call is a conversation;
  // an admin answering for him, or any other system actor, is not: the notice stays
  const inConversation = input.actor.role === "gestore" || (input.actor.role === "system" && input.actor.channel === "voice");

  return runTx(async (c) => {
    const { tx } = c;
    // every candidate and every active field of the format is locked (sorted), like the evaluation does
    await lockFields(tx, lockSet);
    const candidateRows = await tx.select().from(availabilityCheckFields).where(eq(availabilityCheckFields.checkId, probe.id));

    /** A repeated answer while the field is still to choose gives the choices again, so the surface can re-prompt. */
    const duplicate = async (check: CheckRow): Promise<AnswerCheckResult> => {
      if (check.status === "CHECKING" && check.yesAt) {
        const live = await liveCandidates(tx, check);
        const pool = await wantedCandidates(tx, check, live);
        if (pool.length === 1) {
          // the wanted fields shrank to one since the yes: that field is the answer, no need to ask again
          // `check` is the row locked by the caller: nothing else moves it here
          const booked = await resolveYes(c, check, pool[0]!, { userId: input.actor.userId, role: input.actor.role, channel: input.actor.channel }, null, inConversation);
          return { status: "applied", ...(booked ? { booked } : {}) };
        }
        const choices = pool.length ? pool : live;
        // never an empty picker: nothing left to choose among means the yes no longer holds
        if (choices.length === 0) return { status: "stale", reason: "field_unavailable" };
        return { status: "duplicate", needsField: await needsFieldOf(tx, check, choices) };
      }
      // a replayed «sì» that had booked silently brings the confirmation again, in case the first reply was lost
      const booked = await silentBookingOf(tx, check);
      return { status: "duplicate", ...(booked ? { booked } : {}) };
    };

    // the check row comes right after the field locks (never the other way round) and BEFORE the idempotency key:
    // a refusal below must not use the key up, and the replay branch sees the locked row
    const [check] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, input.checkId)).for("update");
    if (!check) {
      return (await claimKey(tx, key, "answerCheck")) ? ({ status: "rejected", reason: "not_found" } as AnswerCheckResult) : ({ status: "duplicate" } as AnswerCheckResult);
    }
    if (check.status === "CHECKING") {
      // the clock is read after the locks: the slot may have started while this answer waited for them
      if (check.startAt <= new Date()) return { status: "stale", reason: "slot_started" } as AnswerCheckResult;
      // a «no» from a screen that never saw the yes does not retract it
      if (input.answer === "no" && input.ifUnanswered && check.yesAt) return { status: "stale", reason: "yes_given" } as AnswerCheckResult;
      // a «no» that would busy a booking (a widened interval) is refused before the key: nothing changes, the key stays free
      if (input.answer === "no" && input.ifUnbooked && !choosing) {
        const liveNow = await liveCandidates(tx, check);
        if (liveNow.length > 0) {
          const [f, t] = intervalOf(check, liveNow, from, to);
          const hit = await tx
            .select({ id: bookings.id })
            .from(bookings)
            .where(
              and(
                inArray(bookings.fieldId, liveNow.map((l) => l.fieldId)),
                eq(bookings.status, "BOOKED"),
                lt(bookings.startAt, t),
                gt(bookings.endAt, f),
                // a finished booking is not touched by a later calendar event
                gt(bookings.endAt, new Date()),
              ),
            )
            .limit(1);
          if (hit.length > 0) return { status: "rejected", reason: "slot_booked" } as AnswerCheckResult;
        }
      }
    }

    if (!(await claimKey(tx, key, "answerCheck"))) return duplicate(check);

    if (check.status !== "CHECKING") {
      // repeated callback with the same answer = duplicate; anything else arrives after newer events = stale
      if (check.status === "ANSWERED" && check.answer === input.answer) {
        // a choice tapped on an old prompt after the check was answered with ANOTHER field is not the same answer
        if (choosing && input.answer === "yes" && check.fieldId) {
          const row = input.fieldId ? candidateRows.find((r) => r.fieldId === input.fieldId) : candidateRows.find((r) => r.ord === input.fieldOrd);
          if (row && row.fieldId !== check.fieldId) return { status: "stale", reason: "answered_other_field" } as AnswerCheckResult;
        }
        const booked = input.answer === "yes" ? await silentBookingOf(tx, check) : undefined;
        return { status: "duplicate", ...(booked ? { booked } : {}) } as AnswerCheckResult;
      }
      return { status: "stale", reason: check.status.toLowerCase() } as AnswerCheckResult;
    }
    if (check.yesAt) {
      // the gestore already said yes and is choosing the field: a repeated «yes» is a duplicate; a «no» retracts
      // the yes and is a real NO (below)
      if (input.answer === "yes" && !choosing) return duplicate(check);
    }
    if (input.answer === "no" && choosing) return { status: "rejected", reason: "field_not_allowed" } as AnswerCheckResult;

    const live = await liveCandidates(tx, check);
    if (live.length === 0) return { status: "stale", reason: "slot_version" } as AnswerCheckResult;
    const wanted = await wantedCandidates(tx, check, live);
    const pool = wanted.length > 0 ? wanted : live;
    const now = new Date();
    const by: Resolver = { userId: input.actor.userId, role: input.actor.role, channel: input.actor.channel };

    if (input.answer === "no") {
      // no field of the format is free: every live candidate is busy for the requested slot; the interval the gestore
      // gave counts only when the question is effectively about one field (a single live candidate)
      const [applyFrom, applyTo] = intervalOf(check, live, from, to);
      await tx
        .update(availabilityChecks)
        .set({
          status: "ANSWERED",
          answer: "no",
          answeredAt: now,
          occupiedFrom: applyFrom,
          occupiedTo: applyTo,
          reason: input.reason ?? null,
          channel: input.actor.channel,
        })
        .where(eq(availabilityChecks.id, check.id));
      await cancelCheckOutbox(tx, [check.id], "answered");
      await audit(tx, {
        type: "availability.check.answered",
        entityType: "check",
        entityId: check.id,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        structureId: check.structureId,
        payload: { answer: "no", channel: input.actor.channel, from: applyFrom, to: applyTo, reason: input.reason ?? null, fieldIds: live.map((l) => l.fieldId) },
      });
      c.after.push(() => finishCheckOp(check.id, "completed"));
      c.events.push({ type: "check.updated", structureId: check.structureId, checkId: check.id });
      for (const cand of live) {
        await markBusy(c, {
          fieldId: cand.fieldId,
          structureId: check.structureId,
          from: applyFrom,
          to: applyTo,
          kind: input.reason === "closure" ? "closed" : "busy",
          source: "check_no",
          // il codice del motivo non e' una nota: solo «Manutenzione» ha un testo da mostrare
          note: input.reason === "maintenance" ? "Manutenzione" : undefined,
          createdByUserId: input.actor.userId,
          optionState: "unavailable",
          actor: input.actor,
        });
      }
      await queueGroupsAt(c, check);
      return { status: "applied" } as AnswerCheckResult;
    }

    // yes: which field?
    let chosen: LiveCandidate | undefined;
    if (choosing) {
      const row = input.fieldId
        ? candidateRows.find((r) => r.fieldId === input.fieldId)
        : candidateRows.find((r) => r.ord === input.fieldOrd);
      if (!row) return { status: "rejected", reason: "invalid_field" } as AnswerCheckResult;
      chosen = pool.find((l) => l.fieldId === row.fieldId);
      if (!chosen) {
        // dropped, taken or nobody waits for it any more: the gestore chooses again among the wanted ones
        return { status: "stale", reason: "field_unavailable", needsField: await needsFieldOf(tx, check, pool) } as AnswerCheckResult;
      }
    } else if (pool.length === 1) {
      chosen = pool[0];
    }

    if (!chosen) {
      // several fields are wanted: remember the yes and ask which one (the fallback call asks only that, later)
      const fallbackAt = new Date(now.getTime() + domainConfig.gestoreFieldChoiceMinutes * 60_000);
      const inFlight = await tx.execute(
        sql`select 1 from notifications_outbox
            where kind = 'check.fallback_call' and status = 'pending' and payload->>'checkId' = ${check.id} limit 1`,
      );
      await tx
        .update(availabilityChecks)
        .set({
          yesAt: now,
          fallbackAt,
          channel: input.actor.channel,
          ...(inFlight.rows.length === 0 ? { phoneAttempts: 0 } : {}),
        })
        .where(eq(availabilityChecks.id, check.id));
      // a call still waiting for its window will now ask only which field
      if (inFlight.rows.length > 0) {
        await tx.execute(
          sql`update notifications_outbox
              set payload = payload || ${JSON.stringify({ phase: "choose_field", phoneAttempt: 1, fieldsList: pool.map((p) => p.name).join(", ") })}::jsonb
              where kind = 'check.fallback_call' and status = 'pending' and payload->>'checkId' = ${check.id}`,
        );
      }
      await audit(tx, {
        type: "availability.check.yes_pending_field",
        entityType: "check",
        entityId: check.id,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        payload: { channel: input.actor.channel, fieldIds: pool.map((p) => p.fieldId) },
      });
      c.after.push(() => scheduler.scheduleCheckFallback(check.id, fallbackAt));
      c.after.push(() => publishCheckProgress(check.id)); // «campo libero · in attesa di sapere quale»
      c.events.push({ type: "check.updated", structureId: check.structureId, checkId: check.id });
      return { status: "applied", needsField: await needsFieldOf(tx, check, pool) } as AnswerCheckResult;
    }

    const booked = await resolveYes(c, check, chosen, by, input.reason ?? null, inConversation);
    return { status: "applied", ...(booked ? { booked } : {}) } as AnswerCheckResult;
  });
}
