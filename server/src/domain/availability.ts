/**
 * Availability evaluation: calendar first, then single-flight anonymous checks (docs/01 §4, docs/03 §2).
 * A check belongs to (structure, football type, slot): the gestore is asked once «is a field of this format free?»;
 * every active field of that format whose slot is unknown is a candidate (availability_check_fields).
 * A search still keeps one option ("leg") per field; the legs of (search, structure) are evaluated together.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FootballType } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { domainConfig } from "./config";
import { arbitrateSlot } from "./arbitration";
import { resolvePreferredChannel } from "./channels";
import { enqueueNotification } from "./ports";
import { openOp } from "./metering";
import { scheduler } from "./scheduler";
import { refreshSearch } from "./searchState";
import { ACTIVE_SEARCH, slotInfo, upsertSlot, type CheckRow, type OptionRow } from "./slots";
import { audit, lockFields, runTx, type Ctx } from "./tx";

const { availabilityChecks, availabilityCheckFields, searchOptions, searches, fields, structures } = schema;

export interface EnsureCheckResult {
  check: CheckRow;
  created: boolean;
}

const liveCheckWhere = (structureId: string, footballType: FootballType, start: Date) =>
  and(
    eq(availabilityChecks.structureId, structureId),
    eq(availabilityChecks.footballType, footballType),
    eq(availabilityChecks.startAt, start),
    eq(availabilityChecks.status, "CHECKING"),
  );

/**
 * Single-flight: one CHECKING check per (structure, football type, start). The caller holds the lock of every
 * active field of that format at the structure; the partial unique index is the safety net (on conflict we join the
 * existing one). `candidateFieldIds` are the fields of the format whose slot is unknown: each goes to CHECKING with
 * `source_ref = checkId`. The request carries NO player data and no field (docs/01 §1, §10).
 */
export async function ensureCheck(
  c: Ctx,
  structureId: string,
  footballType: FootballType,
  start: Date,
  end: Date,
  candidateFieldIds: string[],
  /** The search that opens the check: the whole cost of a shared check goes to its cycle (docs/07 §11.1). */
  openerSearchId: string | null,
): Promise<EnsureCheckResult> {
  const { tx } = c;
  const candidates = candidateFieldIds.length
    ? await tx
        .select({ id: fields.id })
        .from(fields)
        .where(inArray(fields.id, candidateFieldIds))
        .orderBy(asc(fields.name), asc(fields.id))
    : [];

  const join = async (existing: CheckRow): Promise<EnsureCheckResult> => {
    // the check row is locked (after the field locks, like cancelChecks): it may have ended meanwhile
    const [locked] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, existing.id)).for("update");
    if (!locked || locked.status !== "CHECKING") {
      return ensureCheck(c, structureId, footballType, start, end, candidateFieldIds, openerSearchId);
    }
    // a field that became unknown after the check opened joins it (its ord is new and stable); a gestore who already
    // said yes is asked again with the choices recomputed
    await addCandidates(c, locked, candidates.map((x) => x.id));
    return { check: locked, created: false };
  };

  const [existing] = await tx.select().from(availabilityChecks).where(liveCheckWhere(structureId, footballType, start));
  if (existing) return join(existing);

  const [st] = await tx.select({ name: structures.name }).from(structures).where(eq(structures.id, structureId));
  const id = randomUUID();
  // Telefono come canale principale del gestore: la chiamata parte subito (runCheckFallback la porta comunque dentro
  // la prossima fascia consentita). Altrimenti e' il ripiego dopo GESTORE_CHECK_FALLBACK_MINUTES senza risposta (D2).
  const phonePrimary = (await resolvePreferredChannel({ structureId }, tx as unknown as typeof db)).channel === "phone";
  const fallbackAt = new Date(Date.now() + (phonePrimary ? 0 : domainConfig.gestoreCheckFallbackMinutes * 60_000));
  const ins = await tx.execute(
    sql`insert into availability_checks (id, structure_id, football_type, start_at, end_at, status, fallback_at)
        values (${id}, ${structureId}, ${footballType}, ${start}, ${end}, 'CHECKING', ${fallbackAt})
        on conflict (structure_id, football_type, start_at) where status = 'CHECKING' do nothing returning id`,
  );
  if (ins.rows.length === 0) {
    const [joined] = await tx.select().from(availabilityChecks).where(liveCheckWhere(structureId, footballType, start));
    if (!joined) throw new Error("single-flight conflict without a CHECKING row");
    return join(joined);
  }

  const slotVersions: Record<string, number> = {};
  let ord = 0;
  for (const f of candidates) {
    const slot = await upsertSlot(tx, f.id, start, end, { state: "CHECKING", source: "check", sourceRef: id });
    slotVersions[f.id] = slot.version;
    await tx.insert(availabilityCheckFields).values({ checkId: id, fieldId: f.id, ord: ++ord, slotVersion: slot.version });
  }
  const [check] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, id));

  const op = await openOp("availability_check", {
    structureId,
    checkId: id,
    searchId: openerSearchId,
    actor: { userId: null, role: "system", channel: "system" },
  }, tx);
  const send = () =>
    enqueueNotification(tx, {
      kind: "check.request",
      structureId,
      payload: {
        // anonymous: ids, names of the place, the format and the slot only
        checkId: id,
        structureId,
        structureName: st?.name,
        footballType,
        candidateCount: candidates.length,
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
    payload: { structureId, footballType, fieldIds: candidates.map((x) => x.id), startAt: start, endAt: end, slotVersions },
  });
  c.events.push({ type: "check.created", structureId, checkId: id });
  c.after.push(() => scheduler.scheduleCheckFallback(id, fallbackAt));
  return { check: check!, created: true };
}

/** Add to a live check the fields that are not (any more) among its live candidates. */
async function addCandidates(c: Ctx, check: CheckRow, fieldIds: string[]): Promise<void> {
  const { tx } = c;
  if (fieldIds.length === 0) return;
  const rows = await tx.select().from(availabilityCheckFields).where(eq(availabilityCheckFields.checkId, check.id));
  const byField = new Map(rows.map((r) => [r.fieldId, r]));
  let ord = rows.reduce((m, r) => Math.max(m, r.ord), 0);
  for (const fieldId of fieldIds) {
    const known = byField.get(fieldId);
    if (known && !known.droppedAt) continue;
    const slot = await upsertSlot(tx, fieldId, check.startAt, check.endAt, { state: "CHECKING", source: "check", sourceRef: check.id });
    if (known) {
      await tx
        .update(availabilityCheckFields)
        .set({ droppedAt: null, droppedReason: null, slotVersion: slot.version })
        .where(and(eq(availabilityCheckFields.checkId, check.id), eq(availabilityCheckFields.fieldId, fieldId)));
    } else {
      await tx.insert(availabilityCheckFields).values({ checkId: check.id, fieldId, ord: ++ord, slotVersion: slot.version });
    }
  }
}

type Leg = { o: OptionRow; footballType: FootballType; active: boolean };

async function groupLegs(c: Ctx, searchId: string, structureId: string): Promise<Leg[]> {
  const rows = await c.tx
    .select({ o: searchOptions, footballType: fields.footballType, fieldStatus: fields.status, structureStatus: structures.status })
    .from(searchOptions)
    .innerJoin(fields, eq(fields.id, searchOptions.fieldId))
    .innerJoin(structures, eq(structures.id, searchOptions.structureId))
    .where(and(eq(searchOptions.searchId, searchId), eq(searchOptions.structureId, structureId)))
    // stable order among the fields of one structure: cheapest first, then name, then id
    .orderBy(asc(searchOptions.rank), asc(searchOptions.priceCents), asc(fields.name), asc(searchOptions.fieldId));
  return rows.map((r) => ({ o: r.o, footballType: r.footballType, active: r.fieldStatus === "active" && r.structureStatus === "active" }));
}

const settled = (legs: Leg[]) => legs.some((l) => l.o.state === "available" || l.o.state === "booked");

/** Link a pending leg to a live check (its field must be a live candidate). */
async function linkLeg(c: Ctx, leg: OptionRow, checkId: string): Promise<void> {
  const [live] = await c.tx.select({ status: availabilityChecks.status, startAt: availabilityChecks.startAt }).from(availabilityChecks).where(eq(availabilityChecks.id, checkId)).for("update");
  if (!live || live.status !== "CHECKING") return;
  // a check is about one time: a leg at another time (an alternative next to the requested one) is never linked to it
  if (+live.startAt !== +leg.startAt) return;
  const [cf] = await c.tx
    .select()
    .from(availabilityCheckFields)
    .where(and(eq(availabilityCheckFields.checkId, checkId), eq(availabilityCheckFields.fieldId, leg.fieldId), isNull(availabilityCheckFields.droppedAt)));
  if (!cf) return;
  if (leg.checkId === checkId && leg.slotVersion === cf.slotVersion) return;
  await c.tx
    .update(searchOptions)
    .set({ checkId, slotVersion: cf.slotVersion, updatedAt: new Date() })
    .where(eq(searchOptions.id, leg.id));
}

/**
 * Evaluate the pending legs of (search, structure) against the calendar. The caller holds the lock of every active
 * field of the legs' formats at the structure (sorted). Idempotent: running it again changes nothing.
 *  1. booked / closed fields -> `unavailable`, external ones -> `external`;
 *  2. a leg already available or booked ends the evaluation: the player has an offer on this structure;
 *  3. a delegated or verified field goes to arbitration;
 *  4. a leg whose field is a candidate of a live check is linked to it;
 *  5. otherwise one check is opened for the format, with every field whose slot is unknown as candidate.
 */
export async function evaluateGroup(c: Ctx, searchId: string, structureId: string): Promise<void> {
  const { tx } = c;
  const searchActive = async () => {
    const [s] = await tx.select({ status: searches.status }).from(searches).where(eq(searches.id, searchId));
    return !!s && (ACTIVE_SEARCH as readonly string[]).includes(s.status);
  };
  const [s] = await tx.select().from(searches).where(eq(searches.id, searchId));
  if (!s || !(ACTIVE_SEARCH as readonly string[]).includes(s.status)) return;

  const setState = async (id: string, state: OptionRow["state"]) => {
    await tx.update(searchOptions).set({ state, updatedAt: new Date() }).where(eq(searchOptions.id, id));
    c.events.push({ type: "option.updated", userId: s.userId, searchId, optionId: id });
  };

  // 1.
  let legs = await groupLegs(c, searchId, structureId);
  if (!legs.some((l) => l.o.state === "pending")) return;
  for (const l of legs.filter((x) => x.o.state === "pending")) {
    // a field or a structure no longer active can never be booked: the leg is closed
    if (!l.active) {
      await setState(l.o.id, "unavailable");
      continue;
    }
    const info = await slotInfo(tx, l.o.fieldId, l.o.startAt, l.o.endAt);
    if (info.kind === "booked" || info.kind === "closed") await setState(l.o.id, "unavailable");
    else if (info.kind === "external") await setState(l.o.id, "external");
  }
  legs = await groupLegs(c, searchId, structureId);
  // 2.
  if (settled(legs)) return void (await refreshSearch(c, searchId));

  // 3.
  for (const l of legs.filter((x) => x.o.state === "pending")) {
    const info = await slotInfo(tx, l.o.fieldId, l.o.startAt, l.o.endAt);
    if (info.kind !== "delegated" && info.kind !== "verified") continue;
    await arbitrateSlot(c, l.o.fieldId, l.o.startAt, l.o.endAt);
    if (!(await searchActive())) return;
    if (settled(await groupLegs(c, searchId, structureId))) return void (await refreshSearch(c, searchId));
  }

  // 4. - 5.
  legs = (await groupLegs(c, searchId, structureId)).filter((l) => l.o.state === "pending");
  const needCheck = new Map<string, { footballType: FootballType; group: Leg[] }>();
  for (const l of legs) {
    const info = await slotInfo(tx, l.o.fieldId, l.o.startAt, l.o.endAt);
    if (info.kind === "checking") await linkLeg(c, l.o, info.check!.id);
    else if (info.kind === "unknown") {
      // an alternative time the player never asked for is not worth a question to the gestore: the leg is closed
      if (l.o.alternativeTo != null) {
        await setState(l.o.id, "lost");
        continue;
      }
      // one check per (format, time): legs at different times each get their own
      const key = `${l.footballType}|${+l.o.startAt}`;
      const e = needCheck.get(key) ?? { footballType: l.footballType, group: [] };
      e.group.push(l);
      needCheck.set(key, e);
    }
  }
  for (const { footballType, group } of needCheck.values()) {
    const { startAt, endAt } = group[0]!.o;
    const formatFields = await tx
      .select({ id: fields.id })
      .from(fields)
      .where(and(eq(fields.structureId, structureId), eq(fields.footballType, footballType), eq(fields.status, "active")));
    const candidates: string[] = [];
    for (const f of formatFields) {
      if ((await slotInfo(tx, f.id, startAt, endAt)).kind === "unknown") candidates.push(f.id);
    }
    if (!group.some((l) => candidates.includes(l.o.fieldId))) continue; // legs on inactive fields: nothing to ask
    const { check } = await ensureCheck(c, structureId, footballType, startAt, endAt, candidates, searchId);
    for (const l of group) await linkLeg(c, l.o, check.id);
  }
  await refreshSearch(c, searchId);
}

/** Evaluate the legs of (search, structure) in their own transaction, locking every active field of their formats. */
export async function evaluateGroupTx(searchId: string, structureId: string): Promise<void> {
  const legs = await db
    .select({ fieldId: searchOptions.fieldId, footballType: fields.footballType })
    .from(searchOptions)
    .innerJoin(fields, eq(fields.id, searchOptions.fieldId))
    .where(and(eq(searchOptions.searchId, searchId), eq(searchOptions.structureId, structureId)));
  if (legs.length === 0) return;
  const sameFormat = await db
    .select({ id: fields.id })
    .from(fields)
    .where(
      and(
        eq(fields.structureId, structureId),
        eq(fields.status, "active"),
        inArray(fields.footballType, [...new Set(legs.map((l) => l.footballType))]),
      ),
    );
  await runTx(async (c) => {
    await lockFields(c.tx, [...legs.map((l) => l.fieldId), ...sameFormat.map((f) => f.id)]);
    await evaluateGroup(c, searchId, structureId);
  });
}

export async function evaluateOptionTx(optionId: string): Promise<void> {
  const [o] = await db.select().from(searchOptions).where(eq(searchOptions.id, optionId));
  if (!o) return;
  await evaluateGroupTx(o.searchId, o.structureId);
}

/** Evaluate every structure of a search in rank order (one short transaction per structure: no lock cycles). */
export async function evaluateSearch(searchId: string): Promise<void> {
  const opts = await db.select().from(searchOptions).where(eq(searchOptions.searchId, searchId));
  opts.sort((a, b) => a.rank - b.rank);
  const structureIds = [...new Set(opts.map((o) => o.structureId))];
  for (const structureId of structureIds) {
    const [s] = await db.select({ status: searches.status }).from(searches).where(eq(searches.id, searchId));
    if (!s || !(ACTIVE_SEARCH as readonly string[]).includes(s.status)) return;
    await evaluateGroupTx(searchId, structureId);
  }
}

/**
 * Safety net (runs with the fallback sweep): pending legs of active searches that no live check covers — no link, or a
 * link to a check that is no longer CHECKING — are evaluated again. Catches a lost post-commit drain or a crash.
 */
export async function sweepOrphanLegs(now = new Date(), limit = 200): Promise<number> {
  const settledBefore = new Date(now.getTime() - 2 * 60_000); // legs just written are still being evaluated by their creator
  const rows = await db
    .select({ searchId: searchOptions.searchId, structureId: searchOptions.structureId, oldest: sql<Date>`min(${searchOptions.updatedAt})` })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .leftJoin(availabilityChecks, eq(availabilityChecks.id, searchOptions.checkId))
    .where(
      and(
        eq(searchOptions.state, "pending"),
        inArray(searches.status, [...ACTIVE_SEARCH]),
        sql`${searchOptions.updatedAt} < ${settledBefore}`,
        sql`(${searchOptions.checkId} is null or ${availabilityChecks.status} <> 'CHECKING')`,
        // a slot held by a move request has no check to open until the request resolves: those legs would only hog the limit
        sql`not exists (select 1 from external_events e where e.field_id = ${searchOptions.fieldId} and e.source = 'move_hold' and e.released_at is null and e.start_at < ${searchOptions.endAt} and e.end_at > ${searchOptions.startAt})`,
        // a group that already has an offer or a booking has nothing left to ask
        sql`not exists (select 1 from search_options s2 where s2.search_id = ${searchOptions.searchId}
              and s2.structure_id = ${searchOptions.structureId} and s2.state in ('available', 'booked'))`,
      ),
    )
    .groupBy(searchOptions.searchId, searchOptions.structureId)
    .orderBy(sql`min(${searchOptions.updatedAt})`)
    .limit(limit);
  let n = 0;
  for (const r of rows) {
    try {
      await evaluateGroupTx(r.searchId, r.structureId);
      n++;
    } catch (err) {
      console.error("[domain] orphan-leg sweep failed for", r.searchId, r.structureId, err);
    }
  }
  return n;
}

/**
 * Safety net (runs with the fallback sweep): an active search that has options but none pending or available is
 * exhausted whatever happened before (a lost race, a crash between the last answer and the refresh): close it.
 */
export async function sweepExhaustedSearches(limit = 200): Promise<number> {
  const rows = await db
    .select({ id: searches.id })
    .from(searches)
    .where(
      and(
        inArray(searches.status, [...ACTIVE_SEARCH]),
        sql`exists (select 1 from search_options o where o.search_id = ${searches.id})`,
        sql`not exists (select 1 from search_options o where o.search_id = ${searches.id} and o.state in ('pending', 'available'))`,
      ),
    )
    .limit(limit);
  let n = 0;
  for (const r of rows) {
    try {
      await runTx((c) => refreshSearch(c, r.id));
      n++;
    } catch (err) {
      console.error("[domain] exhausted-search sweep failed for", r.id, err);
    }
  }
  return n;
}
