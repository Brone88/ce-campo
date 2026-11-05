/** answerCheck: the gestore's SÌ / NO to an anonymous availability check (docs/01 §4, docs/03 §2, UC14/15). */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { AnswerCheckInput, CommandResult } from "./commands";
import { arbitrateSlot } from "./arbitration";
import { markBusy } from "./external";
import { finishCheckOp } from "./metering";
import { cancelCheckOutbox, upsertSlot } from "./slots";
import { audit, claimKey, lockField, runTx } from "./tx";

const { availabilityChecks, slotStates } = schema;

export async function answerCheck(input: AnswerCheckInput): Promise<CommandResult> {
  const [probe] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, input.checkId));
  if (!probe) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, probe.structureId))) return { status: "rejected", reason: "forbidden" };

  const from = input.busyFrom ?? probe.startAt;
  const to = input.busyTo ?? probe.endAt;
  if (input.answer === "no" && (!(from < to) || !(from < probe.endAt && probe.startAt < to))) {
    return { status: "rejected", reason: "invalid_interval" };
  }

  return runTx(async (c) => {
    const { tx } = c;
    await lockField(tx, probe.fieldId);
    if (!(await claimKey(tx, input.idempotencyKey, "answerCheck"))) return { status: "duplicate" } as CommandResult;

    const [check] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, input.checkId)).for("update");
    if (!check) return { status: "rejected", reason: "not_found" } as CommandResult;
    if (check.status !== "CHECKING") {
      // repeated callback with the same answer = duplicate; anything else arrives after newer events = stale
      if (check.status === "ANSWERED" && check.answer === input.answer) return { status: "duplicate" } as CommandResult;
      return { status: "stale", reason: check.status.toLowerCase() } as CommandResult;
    }
    const [slot] = await tx
      .select()
      .from(slotStates)
      .where(
        sql`${slotStates.fieldId} = ${check.fieldId} and ${slotStates.startAt} = ${check.startAt} and ${slotStates.endAt} = ${check.endAt}`,
      );
    if (check.slotVersion != null && (!slot || slot.version !== check.slotVersion)) {
      return { status: "stale", reason: "slot_version" } as CommandResult;
    }

    const now = new Date();
    await tx
      .update(availabilityChecks)
      .set({
        status: "ANSWERED",
        answer: input.answer,
        answeredAt: now,
        occupiedFrom: input.answer === "no" ? from : null,
        occupiedTo: input.answer === "no" ? to : null,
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
      payload: { answer: input.answer, channel: input.actor.channel, from: input.answer === "no" ? from : null, to: input.answer === "no" ? to : null, reason: input.reason ?? null },
    });
    c.after.push(() => finishCheckOp(check.id, "completed"));

    if (input.answer === "yes") {
      // VERIFIED_FREE: free at the moment of the answer, NOT reserved (docs/01 §0.2)
      await upsertSlot(tx, check.fieldId, check.startAt, check.endAt, {
        state: "VERIFIED_FREE",
        source: "check",
        sourceRef: check.id,
      });
      await arbitrateSlot(c, check.fieldId, check.startAt, check.endAt);
    } else {
      await markBusy(c, {
        fieldId: check.fieldId,
        structureId: check.structureId,
        from,
        to,
        kind: input.reason === "closure" ? "closed" : "busy",
        source: "check_no",
        note: input.reason,
        createdByUserId: input.actor.userId,
        optionState: "unavailable",
        actor: input.actor,
      });
    }
    return { status: "applied" } as CommandResult;
  });
}

