/**
 * Availability evaluation: calendar first, then single-flight anonymous checks (docs/01 §4, docs/03 §2).
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { domainConfig } from "./config";
import { arbitrateSlot, slotLabels } from "./arbitration";
import { enqueueNotification } from "./ports";
import { openOp } from "./metering";
import { scheduler } from "./scheduler";
import { refreshSearch } from "./searchState";
import { ACTIVE_SEARCH, slotInfo, upsertSlot, type CheckRow, type OptionRow } from "./slots";
import { audit, lockField, runTx, type Ctx } from "./tx";

const { availabilityChecks, searchOptions, searches } = schema;

export interface EnsureCheckResult {
  check: CheckRow;
  created: boolean;
}

/**
 * Single-flight: one CHECKING check per (field, start). The caller holds the field lock; the partial
 * unique index is the safety net (on conflict we join the existing one).
 * The request carries NO player data (docs/01 §1, §10).
 */
export async function ensureCheck(
  c: Ctx,
  fieldId: string,
  start: Date,
  end: Date,
  /** The search that opens the check: the whole cost of a shared check goes to its cycle (docs/07 §11.1). */
  openerSearchId: string | null,
): Promise<EnsureCheckResult> {
  const { tx } = c;
  const existing = await tx
    .select()
    .from(availabilityChecks)
    .where(sql`${availabilityChecks.fieldId} = ${fieldId} and ${availabilityChecks.startAt} = ${start} and ${availabilityChecks.status} = 'CHECKING'`);
  if (existing[0]) return { check: existing[0], created: false };

  const label = await slotLabels(c, fieldId);
  const slot = await upsertSlot(tx, fieldId, start, end, { state: "CHECKING", source: "check" });
  const id = randomUUID();
  const fallbackAt = new Date(Date.now() + domainConfig.gestoreCheckFallbackMinutes * 60_000);
  const ins = await tx.execute(
    sql`insert into availability_checks (id, structure_id, field_id, start_at, end_at, status, slot_version, fallback_at)
        values (${id}, ${label.structureId}, ${fieldId}, ${start}, ${end}, 'CHECKING', ${slot.version}, ${fallbackAt})
        on conflict (field_id, start_at) where status = 'CHECKING' do nothing returning id`,
  );
  if (ins.rows.length === 0) {
    const [joined] = await tx
      .select()
      .from(availabilityChecks)
      .where(sql`${availabilityChecks.fieldId} = ${fieldId} and ${availabilityChecks.startAt} = ${start} and ${availabilityChecks.status} = 'CHECKING'`);
    if (!joined) throw new Error("single-flight conflict without a CHECKING row");
    return { check: joined, created: false };
  }
  const [check] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, id));

  const op = await openOp("availability_check", {
    structureId: label.structureId,
    checkId: id,
    searchId: openerSearchId,
    actor: { userId: null, role: "system", channel: "system" },
  }, tx);
  const send = () =>
    enqueueNotification(tx, {
      kind: "check.request",
      structureId: label.structureId,
      payload: {
        // anonymous: ids, names of the place and the slot only
        checkId: id,
        structureId: label.structureId,
        structureName: label.structureName,
        fieldId,
        fieldName: label.fieldName,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        phoneAttempt: 0,
      },
    });
  if (op) await runInOperation(op, send);
  else await send();
  await audit(tx, {
    type: "availability.check.requested",
    entityType: "check",
    entityId: id,
    payload: { fieldId, structureId: label.structureId, startAt: start, endAt: end, slotVersion: slot.version },
  });
  c.events.push({ type: "check.created", structureId: label.structureId, checkId: id });
  c.after.push(() => scheduler.scheduleCheckFallback(id, fallbackAt));
  return { check: check!, created: true };
}

/** Evaluate one pending option against the calendar. The caller holds the field lock. */
export async function evaluateOption(c: Ctx, optionId: string): Promise<void> {
  const { tx } = c;
  const [o] = await tx.select().from(searchOptions).where(eq(searchOptions.id, optionId));
  if (!o || o.state !== "pending") return;
  const [s] = await tx.select().from(searches).where(eq(searches.id, o.searchId));
  if (!s || !(ACTIVE_SEARCH as readonly string[]).includes(s.status)) return;

  const info = await slotInfo(tx, o.fieldId, o.startAt, o.endAt);
  const setState = async (state: OptionRow["state"]) => {
    await tx
      .update(searchOptions)
      .set({ state, updatedAt: new Date() })
      .where(eq(searchOptions.id, optionId));
    c.events.push({ type: "option.updated", userId: s.userId, searchId: s.id, optionId });
  };

  switch (info.kind) {
    case "booked":
    case "closed":
      await setState("unavailable");
      break;
    case "external":
      await setState("external");
      break;
    case "delegated":
    case "verified":
      await arbitrateSlot(c, o.fieldId, o.startAt, o.endAt);
      break;
    case "checking":
      await tx
        .update(searchOptions)
        .set({ checkId: info.check!.id, slotVersion: info.check!.slotVersion, updatedAt: new Date() })
        .where(eq(searchOptions.id, optionId));
      break;
    case "unknown": {
      const { check } = await ensureCheck(c, o.fieldId, o.startAt, o.endAt, s.id);
      await tx
        .update(searchOptions)
        .set({ checkId: check.id, slotVersion: check.slotVersion, updatedAt: new Date() })
        .where(eq(searchOptions.id, optionId));
      break;
    }
  }
  await refreshSearch(c, s.id);
}

export async function evaluateOptionTx(optionId: string): Promise<void> {
  const [o] = await db.select().from(searchOptions).where(eq(searchOptions.id, optionId));
  if (!o) return;
  await runTx(async (c) => {
    await lockField(c.tx, o.fieldId);
    await evaluateOption(c, optionId);
  });
}

/** Evaluate every pending option of a search in rank order (one short transaction per field: no lock cycles). */
export async function evaluateSearch(searchId: string): Promise<void> {
  const opts = await db.select().from(searchOptions).where(eq(searchOptions.searchId, searchId));
  opts.sort((a, b) => a.rank - b.rank);
  for (const o of opts) {
    const [s] = await db.select({ status: searches.status }).from(searches).where(eq(searches.id, searchId));
    if (!s || !(ACTIVE_SEARCH as readonly string[]).includes(s.status)) return;
    await evaluateOptionTx(o.id);
  }
}
