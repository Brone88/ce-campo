/**
 * Delegation of free slots to the agent (docs/01 §7, docs/03 §6, UC28, UC31-33).
 * Never overwrites bookings, closures or external occupations; revoke only touches future, still free slots.
 */
import { and, eq, gt, inArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult } from "./commands";
import { arbitrateSlotTx } from "./arbitration";
import { evaluateOptionTx } from "./availability";
import { gridForDay } from "./calendar";
import { SLOT_MS } from "./config";
import { closeOp, openOp } from "./metering";
import { markReopened } from "./searchState";
import { ACTIVE_SEARCH, cancelCheckOutbox, overlappingBooking, setSlotRowState, slotInfo, upsertSlot } from "./slots";
import { addDays, isoWeekday, localToUtc, parseHHMM, parseYMD, utcToLocal, ymd } from "./time";
import { audit, claimKey, lockFields, runTx, type Tx } from "./tx";

const { delegations, delegationSlots, fields, structures, availabilityChecks, searches, searchOptions } = schema;

export type DelegationSpec =
  | { kind: "single"; fieldId: string; startAt: Date }
  | {
      kind: "multi" | "multiple";
      /** Either explicit slots... */
      slots?: Array<{ fieldId: string; startAt: Date }>;
      /** ...or a range on one field (the grid slots fully inside it). */
      fieldId?: string;
      from?: Date;
      to?: Date;
    }
  | {
      kind: "recurring";
      fieldId: string;
      /** ISO weekdays: 1 = Monday .. 7 = Sunday. */
      weekdays: number[];
      fromTime: string; // HH:MM local
      toTime: string; // HH:MM local
      periodFrom: string; // YYYY-MM-DD
      periodTo: string; // YYYY-MM-DD
      exceptions?: string[]; // YYYY-MM-DD
    };

export type ExclusionReason = "booked" | "external" | "closed" | "past" | "exception" | "already_delegated";

export interface PreviewSlot {
  fieldId: string;
  startAt: Date;
  endAt: Date;
  status: "included" | "excluded";
  reason?: ExclusionReason;
}

export interface DelegationPreview {
  slots: PreviewSlot[];
  included: number;
  excluded: number;
}

interface Candidate {
  fieldId: string;
  start: Date;
  end: Date;
  forcedReason?: ExclusionReason;
}

async function expand(structureId: string, spec: DelegationSpec): Promise<Candidate[] | { error: string }> {
  const [st] = await db.select().from(structures).where(eq(structures.id, structureId));
  if (!st) return { error: "structure_not_found" };
  const tz = st.timezone;
  const mine = await db.select({ id: fields.id }).from(fields).where(eq(fields.structureId, structureId));
  const own = new Set(mine.map((f) => f.id));
  const check = (id: string) => own.has(id);

  if (spec.kind === "single") {
    if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
    return [{ fieldId: spec.fieldId, start: spec.startAt, end: new Date(spec.startAt.getTime() + SLOT_MS) }];
  }
  if (spec.kind === "multi" || spec.kind === "multiple") {
    if (spec.slots) {
      for (const s of spec.slots) if (!check(s.fieldId)) return { error: "field_not_in_structure" };
      return spec.slots.map((s) => ({
        fieldId: s.fieldId,
        start: s.startAt,
        end: new Date(s.startAt.getTime() + SLOT_MS),
      }));
    }
    if (!spec.fieldId || !spec.from || !spec.to || !check(spec.fieldId)) return { error: "field_not_in_structure" };
    const { fieldId: rangeField, from: rangeFrom, to: rangeTo } = spec;
    // a range selects the grid slots fully inside it
    const out: Candidate[] = [];
    let day = { year: 0, month: 0, day: 0 };
    const startLocal = new Date(rangeFrom.getTime() - 24 * 3600_000);
    const d0 = utcToLocal(startLocal, tz);
    day = { year: d0.year, month: d0.month, day: d0.day };
    for (let i = 0; i < 400; i++) {
      for (const g of gridForDay(day, st.openingTime, st.closingTime, tz)) {
        if (g.start >= rangeFrom && g.end <= rangeTo) out.push({ fieldId: rangeField, start: g.start, end: g.end });
      }
      day = addDays(day, 1);
      if (localToUtc(day.year, day.month, day.day, 0, 0, tz) > rangeTo) break;
    }
    return out;
  }
  // recurring
  if (spec.kind !== "recurring") return { error: "invalid_spec" };
  if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
  const exceptions = new Set(spec.exceptions ?? []);
  const from = parseHHMM(spec.fromTime);
  const to = parseHHMM(spec.toTime);
  const pf = parseYMD(spec.periodFrom);
  const pt = parseYMD(spec.periodTo);
  const out: Candidate[] = [];
  let day = pf;
  for (let i = 0; i < 400 && ymd(day) <= ymd(pt); i++, day = addDays(day, 1)) {
    if (!spec.weekdays.includes(isoWeekday(day))) continue;
    const dayEnd = localToUtc(day.year, day.month, day.day, to.hour, to.minute, tz);
    let start = localToUtc(day.year, day.month, day.day, from.hour, from.minute, tz);
    while (start.getTime() + SLOT_MS <= dayEnd.getTime()) {
      const end = new Date(start.getTime() + SLOT_MS);
      out.push({
        fieldId: spec.fieldId,
        start,
        end,
        forcedReason: exceptions.has(ymd(day)) ? "exception" : undefined,
      });
      start = end;
    }
  }
  return out;
}

async function classify(tx: Tx, cands: Candidate[], now: Date): Promise<PreviewSlot[]> {
  const out: PreviewSlot[] = [];
  for (const c of cands) {
    const base = { fieldId: c.fieldId, startAt: c.start, endAt: c.end };
    if (c.forcedReason) {
      out.push({ ...base, status: "excluded", reason: c.forcedReason });
      continue;
    }
    if (c.start.getTime() <= now.getTime()) {
      out.push({ ...base, status: "excluded", reason: "past" });
      continue;
    }
    const info = await slotInfo(tx, c.fieldId, c.start, c.end);
    if (info.kind === "booked") out.push({ ...base, status: "excluded", reason: "booked" });
    else if (info.kind === "closed") out.push({ ...base, status: "excluded", reason: "closed" });
    else if (info.kind === "external") out.push({ ...base, status: "excluded", reason: "external" });
    else if (info.kind === "delegated") out.push({ ...base, status: "excluded", reason: "already_delegated" });
    else out.push({ ...base, status: "included" });
  }
  return out;
}

const summarize = (slots: PreviewSlot[]): DelegationPreview => ({
  slots,
  included: slots.filter((s) => s.status === "included").length,
  excluded: slots.filter((s) => s.status === "excluded").length,
});

/** UC31-33 «Controlla le occorrenze»: lists included/excluded slots without changing anything. */
export async function previewDelegation(
  structureId: string,
  spec: DelegationSpec,
  now = new Date(),
): Promise<DelegationPreview | { error: string }> {
  const cands = await expand(structureId, spec);
  if ("error" in cands) return cands;
  return summarize(await classify(db as unknown as Tx, cands, now));
}

export type CreateDelegationResult =
  | { status: "applied"; delegationId: string; preview: DelegationPreview }
  | { status: "duplicate" }
  | { status: "rejected"; reason: string; preview?: DelegationPreview };

export async function createDelegation(
  structureId: string,
  spec: DelegationSpec,
  actor: Actor,
  opts: { idempotencyKey?: string; now?: Date } = {},
): Promise<CreateDelegationResult> {
  const now = opts.now ?? new Date();
  if (!(await canActOnStructure(actor, structureId))) return { status: "rejected", reason: "forbidden" };
  const cands = await expand(structureId, spec);
  if ("error" in cands) return { status: "rejected", reason: cands.error };
  if (cands.length === 0) return { status: "rejected", reason: "nothing_to_delegate" };

  const op = await openOp("delegation", { structureId, actor });
  const run = () =>
    runTx(async (c) => {
      const { tx } = c;
      await lockFields(tx, cands.map((x) => x.fieldId));
      if (!(await claimKey(tx, opts.idempotencyKey, "createDelegation"))) return { status: "duplicate" } as CreateDelegationResult;
      // classify inside the transaction, under the field locks: never overwrite what changed meanwhile
      const preview = summarize(await classify(tx, cands, now));
      if (preview.included === 0) return { status: "rejected", reason: "nothing_to_delegate", preview } as CreateDelegationResult;

      const [d] = await tx
        .insert(delegations)
        .values({
          structureId,
          createdByUserId: actor.userId,
          kind: spec.kind === "multi" ? "multiple" : spec.kind,
          rule: JSON.parse(JSON.stringify(spec)),
          status: "active",
        })
        .returning();
      await tx.insert(delegationSlots).values(
        preview.slots.map((s) => ({
          delegationId: d!.id,
          fieldId: s.fieldId,
          startAt: s.startAt,
          endAt: s.endAt,
          status: s.status,
          exclusionReason: s.reason ?? null,
        })),
      );
      for (const s of preview.slots.filter((x) => x.status === "included")) {
        // an open verification of exactly this slot is moot: the slot is already free for the agent
        const cancelled = await tx
          .update(availabilityChecks)
          .set({ status: "CANCELLED", reason: "delegated" })
          .where(
            and(
              eq(availabilityChecks.fieldId, s.fieldId),
              eq(availabilityChecks.startAt, s.startAt),
              eq(availabilityChecks.endAt, s.endAt),
              eq(availabilityChecks.status, "CHECKING"),
            ),
          )
          .returning();
        await cancelCheckOutbox(tx, cancelled.map((x) => x.id), "delegated");
        await upsertSlot(tx, s.fieldId, s.startAt, s.endAt, {
          state: "DELEGATED_FREE",
          source: "delegation",
          sourceRef: d!.id,
        });
      }
      await audit(tx, {
        type: "delegation.created",
        entityType: "delegation",
        entityId: d!.id,
        actorUserId: actor.userId,
        actorRole: actor.role,
        payload: { kind: spec.kind, included: preview.included, excluded: preview.excluded },
      });
      for (const fid of new Set(preview.slots.map((s) => s.fieldId))) {
        c.events.push({ type: "calendar.updated", structureId, fieldId: fid });
      }
      return { status: "applied", delegationId: d!.id, preview } as CreateDelegationResult;
    });
  const result = op ? await runInOperation(op, run) : await run();

  if (result.status === "applied") {
    // delegated slots are bookable immediately: positive availability event for each included slot
    for (const s of result.preview.slots.filter((x) => x.status === "included")) {
      await arbitrateSlotTx(s.fieldId, s.startAt, s.endAt);
    }
  }
  await closeOp(op, "completed", { delegationId: result.status === "applied" ? result.delegationId : undefined });
  return result;
}

export interface RevokeResult extends CommandResult {
  revoked?: number;
  keptBooked?: number;
}

/** UC28 «Riprendi controllo»: future, still-free occurrences go back to UNKNOWN; bookings are untouched. */
export async function revokeDelegation(delegationId: string, actor: Actor, opts: { now?: Date } = {}): Promise<RevokeResult> {
  const now = opts.now ?? new Date();
  const [d] = await db.select().from(delegations).where(eq(delegations.id, delegationId));
  if (!d) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(actor, d.structureId))) return { status: "rejected", reason: "forbidden" };
  if (d.status === "revoked") return { status: "duplicate" };

  const op = await openOp("delegation", { structureId: d.structureId, delegationId, actor });
  const reopen: string[] = [];
  const res = await runTx(async (c) => {
    const { tx } = c;
    const slots = await tx
      .select()
      .from(delegationSlots)
      .where(and(eq(delegationSlots.delegationId, delegationId), eq(delegationSlots.status, "included"), gt(delegationSlots.startAt, now)));
    await lockFields(tx, slots.map((s) => s.fieldId));
    let revoked = 0;
    let keptBooked = 0;
    for (const s of slots) {
      const booking = await overlappingBooking(tx, s.fieldId, s.startAt, s.endAt);
      if (booking) {
        await tx
          .update(delegationSlots)
          .set({ status: "excluded", exclusionReason: "booked" })
          .where(eq(delegationSlots.id, s.id));
        keptBooked++;
      } else {
        await tx.update(delegationSlots).set({ status: "revoked" }).where(eq(delegationSlots.id, s.id));
        revoked++;
      }
      // the slot is no longer delegated either way; a booked one is re-verified if it is ever released
      const info = await slotInfo(tx, s.fieldId, s.startAt, s.endAt);
      if (info.row?.state === "DELEGATED_FREE") await setSlotRowState(tx, info.row.id, "UNKNOWN", "delegation_revoked", delegationId);
    }
    await tx.update(delegations).set({ status: "revoked", revokedAt: now }).where(eq(delegations.id, delegationId));

    // live proposals built on the delegation are withdrawn and re-verified (a check goes to the gestore)
    for (const s of slots) {
      const live = await tx
        .select({ id: searchOptions.id, searchId: searchOptions.searchId })
        .from(searchOptions)
        .innerJoin(searches, eq(searches.id, searchOptions.searchId))
        .where(
          and(
            eq(searchOptions.fieldId, s.fieldId),
            eq(searchOptions.startAt, s.startAt),
            eq(searchOptions.state, "available"),
            inArray(searches.status, [...ACTIVE_SEARCH]),
          ),
        );
      if (live.length > 0) {
        await tx
          .update(searchOptions)
          .set({ state: "pending", updatedAt: new Date() })
          .where(inArray(searchOptions.id, live.map((l) => l.id)));
        for (const l of live) await markReopened(c, l.searchId);
        reopen.push(...live.map((l) => l.id));
      }
    }
    await audit(tx, {
      type: "delegation.revoked",
      entityType: "delegation",
      entityId: delegationId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      payload: { revoked, keptBooked },
    });
    for (const fid of new Set(slots.map((s) => s.fieldId))) {
      c.events.push({ type: "calendar.updated", structureId: d.structureId, fieldId: fid });
    }
    return { status: "applied" as const, revoked, keptBooked };
  });
  for (const id of reopen) await evaluateOptionTx(id);
  await closeOp(op, "completed");
  return res;
}
