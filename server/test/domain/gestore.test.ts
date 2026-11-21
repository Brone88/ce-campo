import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  World,
  auditOf,
  bookingOfSearch,
  bookingsOf,
  checkFor,
  checksFor,
  closeDb,
  db,
  pool,
  delegate,
  gestoreActor,
  hasDb,
  migrateOnce,
  optionState,
  outbox,
  plus,
  resetConfig,
  schema,
  search,
  slot,
  stateOf,
  answer,
} from "./helpers";
import {
  acceptAlternative,
  acceptOption,
  createDelegation,
  declineConflict,
  getCalendar,
  sweepExpiredConflicts,
  previewDelegation,
  proposeAlternatives,
  recordExternalEvent,
  removeExternalEvent,
  reportConflict,
  revokeDelegation,
} from "../../src/domain";
import { utcToLocal } from "../../src/domain/time";
import { legacyReportConflict } from "./legacy-conflict";

describe.skipIf(!hasDb)("gestore: delegation, external events, conflicts, calendar", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => resetConfig());
  afterAll(async () => {
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  it("delegation preview lists included/excluded slots with reasons (booked, external, closed, exception)", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const first = slot(0, 18, 0); // Monday 2037-06-01 18:00
    await delegate(s, f.id, first);
    const p = await w.player({ order: [f.id], auto: true });
    await search(p.id, first); // booked on the delegated slot
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(2, 19, 30), to: slot(2, 21, 0), actor });
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(2, 21, 0), to: slot(2, 22, 30), kind: "closed", actor });

    const prev = await previewDelegation(s.id, {
      kind: "recurring",
      fieldId: f.id,
      weekdays: [1, 2, 3],
      fromTime: "18:00",
      toTime: "22:30",
      periodFrom: "2037-06-01",
      periodTo: "2037-06-03",
      exceptions: ["2037-06-02"],
    });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.slots).toHaveLength(9);
    const reason = (day: number, h: number, m: number) =>
      prev.slots.find((x) => x.startAt.getTime() === slot(day, h, m).getTime());
    expect(reason(0, 18, 0)).toMatchObject({ status: "excluded", reason: "booked" });
    expect(reason(0, 19, 30)).toMatchObject({ status: "included" });
    expect(reason(1, 18, 0)).toMatchObject({ status: "excluded", reason: "exception" });
    expect(reason(2, 18, 0)).toMatchObject({ status: "included" });
    expect(reason(2, 19, 30)).toMatchObject({ status: "excluded", reason: "external" });
    expect(reason(2, 21, 0)).toMatchObject({ status: "excluded", reason: "closed" });
    expect(prev.included).toBe(3);
    expect(prev.excluded).toBe(6);

    // previewing changes nothing
    const rows = await db.select().from(schema.delegations).where(eq(schema.delegations.structureId, s.id));
    expect(rows).toHaveLength(1);
  });

  it("recurring/partial delegation never overwrites a booking; revoke only frees future free slots and keeps bookings", async () => {
    const w = world();
    const s = await w.structure();
    const sx = await w.structure();
    const fx = await w.field(sx.id);
    const f = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const spec = {
      kind: "recurring" as const,
      fieldId: f.id,
      weekdays: [1, 2],
      fromTime: "18:00",
      toTime: "21:00",
      periodFrom: "2037-06-01",
      periodTo: "2037-06-02",
    };
    const r = await createDelegation(s.id, spec, actor);
    if (r.status !== "applied") throw new Error(JSON.stringify(r));
    expect(r.preview.included).toBe(4);

    // a player books the Monday 18:00 slot (delegated -> no check)
    const p = await w.player({ order: [fx.id, f.id], auto: false });
    const sr = await search(p.id, slot(0, 18, 0));
    const opt = await optionState(sr.id, f.id);
    expect(opt?.state).toBe("available");
    expect((await acceptOption(sr.id, opt!.id, { userId: p.id })).status).toBe("booked");
    const booking = await bookingOfSearch(sr.id);

    // delegating again over the same area: the booked slot is excluded, the others "already delegated"
    const again = await createDelegation(s.id, spec, actor);
    expect(again).toMatchObject({ status: "rejected", reason: "nothing_to_delegate" });
    expect((await bookingOfSearch(sr.id))?.status).toBe("BOOKED");

    const rev = await revokeDelegation(r.delegationId, actor);
    expect(rev).toMatchObject({ status: "applied", revoked: 3, keptBooked: 1 });
    expect((await bookingOfSearch(sr.id))?.id).toBe(booking!.id);
    expect((await bookingOfSearch(sr.id))?.status).toBe("BOOKED");
    const slots = await db.select().from(schema.delegationSlots).where(eq(schema.delegationSlots.delegationId, r.delegationId));
    expect(slots.filter((x) => x.status === "revoked")).toHaveLength(3);
    expect(slots.filter((x) => x.status === "excluded" && x.exclusionReason === "booked")).toHaveLength(1);
    // freed slots are UNKNOWN again: a new search must ask the gestore
    const q = await w.player({ order: [f.id], auto: true });
    const sq = await search(q.id, slot(1, 18, 0));
    expect(await bookingOfSearch(sq.id)).toBeUndefined();
    expect(await checkFor(f.id, slot(1, 18, 0))).toBeDefined();
    expect(await revokeDelegation(r.delegationId, actor)).toMatchObject({ status: "duplicate" });
  });

  it("revoke leaves past occurrences alone (only future ones are touched)", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const r = await createDelegation(
      s.id,
      { kind: "multi", slots: [{ fieldId: f.id, startAt: slot(0, 18) }, { fieldId: f.id, startAt: slot(5, 18) }] },
      actor,
    );
    if (r.status !== "applied") throw new Error(JSON.stringify(r));
    const rev = await revokeDelegation(r.delegationId, actor, { now: slot(2, 12) });
    expect(rev).toMatchObject({ status: "applied", revoked: 1 });
    const rows = await db.select().from(schema.delegationSlots).where(eq(schema.delegationSlots.delegationId, r.delegationId));
    expect(rows.find((x) => x.startAt.getTime() === slot(0, 18).getTime())?.status).toBe("included");
    expect(rows.find((x) => x.startAt.getTime() === slot(5, 18).getTime())?.status).toBe("revoked");
  });

  it("a delegated slot later occupied externally is no longer bookable; releasing it restores the delegation", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const start = slot(3, 20);
    await delegate(s, f.id, start);
    const ev = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: start, to: plus(start, 90), actor });
    if (!ev.eventId) throw new Error("no event");
    const [ds] = await db.select().from(schema.delegationSlots).where(eq(schema.delegationSlots.fieldId, f.id));
    expect(ds).toMatchObject({ status: "excluded" });
    expect(ds!.exclusionReason).toContain("external:");
    expect((await auditOf(ev.eventId, "external.booking.recorded")).length).toBe(1);

    const p = await w.player({ order: [f.id], auto: true });
    const sr = await search(p.id, start);
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
    expect((await optionState(sr.id, f.id))?.state).toBe("external");

    // the search closed at creation (its only option was external): releasing the event does not reopen it
    expect((await stateOf(sr.id)).status).toBe("NO_AVAILABILITY");
    // UC19: release -> previous known state (delegated); closed searches are left alone
    expect(await removeExternalEvent(ev.eventId, actor)).toMatchObject({ status: "applied", reopenedOptions: 0 });
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
    expect((await optionState(sr.id, f.id))?.state).toBe("external");
    const [row] = await db.select().from(schema.delegationSlots).where(eq(schema.delegationSlots.fieldId, f.id));
    expect(row).toMatchObject({ status: "included" });
    expect(await removeExternalEvent(ev.eventId, actor)).toMatchObject({ status: "duplicate" });
  });

  it("releasing an external event does not reopen a search already closed for no availability", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(4, 20);
    const sr = await search(p.id, start);
    await answer(s, f.id, start, "no");
    expect(await stateOf(sr.id)).toMatchObject({ exhausted: true, status: "NO_AVAILABILITY" });
    const [ev] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id));

    expect(await removeExternalEvent(ev!.id, actor)).toMatchObject({ status: "applied", reopenedOptions: 0 });
    const view = await stateOf(sr.id);
    expect(view).toMatchObject({ exhausted: true, status: "NO_AVAILABILITY" });
    expect((await optionState(sr.id, f.id))?.state).toBe("unavailable");
    const checks = await checksFor(f.id, start);
    expect(checks.filter((c) => c.status === "CHECKING")).toHaveLength(0); // no new check
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
  });

  it("conflict report (S3b): the booking is CANCELLED at once, player told, duplicates and foreign gestori rejected", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    // un'alternativa nella ricerca: senza, il conflitto si chiude subito (0 alternative)
    const f2 = await w.field(s2.id);
    const start = slot(5, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);

    expect(
      await reportConflict({ bookingId: b!.id, reason: "already_busy", actor: gestoreActor(s2.gestoreId) }),
    ).toMatchObject({ status: "rejected", reason: "forbidden" });
    const rc = `rc-${randomUUID()}`;
    const ok = await reportConflict({
      bookingId: b!.id,
      reason: "already_busy",
      details: "occupato da Stefano",
      actor: gestoreActor(s1.gestoreId),
      idempotencyKey: rc,
    });
    expect(ok.status).toBe("applied");
    expect(ok.conflictId).toBeDefined();
    expect(await reportConflict({ bookingId: b!.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId), idempotencyKey: rc })).toMatchObject({ status: "duplicate" });
    expect(await reportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) })).toMatchObject({ status: "duplicate" });
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id));
    expect(after!.status).toBe("CANCELLED");
    expect(after).toMatchObject({ cancelledBy: "gestore", cancelReason: "structure" });
    const [cfRow] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id));
    expect(cfRow).toMatchObject({ status: "declined", reasonCode: "already_busy", details: "occupato da Stefano" });
    const notes = await outbox({ kind: "player.conflict", userId: p.id });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.bookingId).toBe(b!.id);
    // la ricerca d'origine ha un'altra struttura: si offre «cerca un altro campo»
    expect(notes[0]!.payload).toMatchObject({ stage: "cancelled", alternatives: 0, retryOffer: true });
    expect(await outbox({ kind: "gestore.conflict_ack", structureId: s1.id })).toHaveLength(1);
    // the interval is now an external occupation: nobody else can be assigned
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f1.id));
    expect(evs.map((e) => e.source)).toEqual(["conflict_report"]);
    // operation `conflict` opened on the booking's structure
    const [op] = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, b!.id)));
    expect(op?.structureId).toBe(s1.id);
    expect(op?.outcome).toBe("not_completed");
  });

  it("alternatives need explicit player authorization; the replacement is atomic and leaves a record", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id, { priceCents: 10000 });
    const f2 = await w.field(s2.id, { priceCents: 9000 });
    const start = slot(6, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    expect(b?.fieldId).toBe(f1.id);

    expect(await proposeAlternatives(b!.id)).toEqual({ status: "not_in_conflict" });
    await legacyReportConflict({ bookingId: b!.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId) });
    const prop = await proposeAlternatives(b!.id, { userId: p.id });
    if (prop.status !== "ok") throw new Error(prop.status);
    expect(prop.options).toHaveLength(1);
    expect(prop.options[0]).toMatchObject({ fieldId: f2.id, availability: "available", priceDiffCents: -1000 });
    expect((await auditOf(b!.id, "booking.replacement.offered")).length).toBe(1);
    // reading the alternatives again (page refetch) must not message the player again
    await proposeAlternatives(b!.id, { userId: p.id });
    expect(await outbox({ kind: "player.conflict", bookingId: b!.id })).toHaveLength(1);
    expect((await auditOf(b!.id, "booking.replacement.offered")).length).toBe(1);

    expect(await acceptAlternative({ bookingId: b!.id, fieldId: f2.id, userId: p.id, authorized: false })).toEqual({ status: "authorization_required" });
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id)))[0]!.status).toBe("CONFLICT_REPORTED");

    const done = await acceptAlternative({ bookingId: b!.id, fieldId: f2.id, userId: p.id, authorized: true });
    if (done.status !== "replaced") throw new Error(done.status);
    const [old] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id));
    const [neu] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, done.newBookingId));
    expect(old!.status).toBe("CANCELLED");
    expect(old).toMatchObject({ cancelledBy: "player", cancelReason: "replaced" });
    expect(old!.cancelledAt).toBeInstanceOf(Date);
    expect(neu).toMatchObject({ status: "BOOKED", fieldId: f2.id, priceCents: 9000, userId: p.id });
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id));
    expect(cf).toMatchObject({ status: "replaced", replacementBookingId: done.newBookingId });
    expect((await auditOf(b!.id, "booking.replaced")).length).toBe(1);
    expect(await outbox({ kind: "booking.notice", bookingId: done.newBookingId })).toHaveLength(1);
    // metering: the replacement is a new commit for the new structure, child of the conflict; notifications follow it
    const opsOf = async (type: "conflict" | "booking_commit" | "booking_notice", bookingId: string) =>
      db.select().from(schema.operations).where(and(eq(schema.operations.type, type), eq(schema.operations.bookingId, bookingId)));
    const [conflictOp] = await opsOf("conflict", b!.id);
    const [newCommit] = await opsOf("booking_commit", done.newBookingId);
    expect(newCommit).toMatchObject({ structureId: s2.id, outcome: "completed", parentOperationId: conflictOp!.id });
    expect((await opsOf("booking_notice", done.newBookingId))[0]?.parentOperationId).toBe(newCommit!.id);
    const opIdOf = (n: { payload: unknown }) => (n.payload as { operationId?: string }).operationId;
    const [booked] = await outbox({ kind: "player.booked", bookingId: done.newBookingId });
    expect(opIdOf(booked!)).toBe(newCommit!.id);
    const acks = await outbox({ kind: "gestore.conflict_ack", structureId: s1.id });
    expect(acks.map(opIdOf)).toContain(conflictOp!.id);
    const alt = await outbox({ kind: "player.conflict", bookingId: b!.id });
    expect(alt).toHaveLength(1);
    for (const n of alt) expect(opIdOf(n)).toBe(conflictOp!.id);
    expect(await bookingsOf(f1.id)).toHaveLength(1); // the record is kept
    expect(await acceptAlternative({ bookingId: b!.id, fieldId: f2.id, userId: p.id, authorized: true })).toEqual({ status: "not_in_conflict" });
  });

  it("declineConflict: the booking is CANCELLED, the conflict `declined`, audit and op closed, the slot free; idempotent; rejected outside a conflict", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const start = slot(8, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    const actor = { userId: p.id, role: "player" as const, channel: "pwa" as const };

    // not in conflict yet, and somebody else's booking
    expect(await declineConflict(b!.id, actor, { userId: p.id })).toEqual({ status: "not_in_conflict" });
    await legacyReportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    const stranger = await w.player({ order: [f1.id] });
    expect(await declineConflict(b!.id, { userId: stranger.id, role: "player", channel: "pwa" }, { userId: stranger.id })).toEqual({ status: "forbidden" });

    expect(await declineConflict(b!.id, actor, { userId: p.id })).toEqual({ status: "declined" });
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id));
    expect(after!.status).toBe("CANCELLED");
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id));
    expect(cf!.status).toBe("declined");
    expect(cf!.resolvedAt).not.toBeNull();
    expect((await auditOf(b!.id, "booking.conflict.declined")).length).toBe(1);
    const [op] = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, b!.id)));
    expect(op?.outcome).toBe("not_completed");
    // the gestore is not told, nothing is charged
    expect(await outbox({ kind: "gestore.conflict_ack", structureId: s1.id })).toHaveLength(1); // only the «reported» one

    // idempotent
    expect(await declineConflict(b!.id, actor, { userId: p.id })).toEqual({ status: "already_declined" });
    expect((await auditOf(b!.id, "booking.conflict.declined")).length).toBe(1);

    // the slot is free again: someone else books it
    const p2 = await w.player({ order: [f1.id], auto: true });
    const sr2 = await search(p2.id, start);
    expect((await bookingOfSearch(sr2.id))?.fieldId).toBe(f1.id);
  });

  it("sweepExpiredConflicts: a conflict past its start closes like a decline, silently; a future one is left alone; idempotent", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const start = slot(10, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const b = await bookingOfSearch((await search(p.id, start)).id);
    await legacyReportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    const notices = async () => (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.bookingId, b!.id))).length;
    const before = await notices();

    // future: left alone (the sweep looks at this moment, before the slot)
    await sweepExpiredConflicts(5000, new Date(start.getTime() - 60_000), { bookingIds: [b!.id] });
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id)))[0]!.status).toBe("CONFLICT_REPORTED");

    // start reached: closed
    expect((await sweepExpiredConflicts(5000, new Date(start.getTime() + 60_000), { bookingIds: [b!.id] })).map((c) => c.bookingId)).toContain(b!.id);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id)))[0]!.status).toBe("CANCELLED");
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id));
    expect(cf!.status).toBe("declined");
    expect((await auditOf(b!.id, "booking.conflict.declined")).length).toBe(1);
    const [op] = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, b!.id)));
    expect(op?.outcome).toBe("not_completed");
    expect(await notices()).toBe(before);
    // idempotent
    await sweepExpiredConflicts(5000, new Date(start.getTime() + 120_000), { bookingIds: [b!.id] });
    expect((await auditOf(b!.id, "booking.conflict.declined")).length).toBe(1);
  });

  it("a report on a booking whose search had one structure: CANCELLED, `declined`, the player is told with no new-search offer", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const start = slot(9, 20);
    await delegate(s1, f1.id, start);
    const p = await w.player({ order: [f1.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    await reportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id));
    expect(after!.status).toBe("CANCELLED");
    // audit: the written reason travels with the conflict even when the booking closes in the same transaction
    expect(after).toMatchObject({ cancelledBy: "gestore", cancelReason: "structure" });
    expect(after!.cancelledAt).toBeInstanceOf(Date);
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id));
    expect(cf!.status).toBe("declined");
    expect(cf).toMatchObject({ reasonCode: "other", details: "Campo non disponibile", reason: "other: Campo non disponibile" });
    expect((await auditOf(b!.id, "booking.conflict.reported")).length).toBe(1);
    const [op] = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, b!.id)));
    expect(op?.outcome).toBe("not_completed");
    const notes = await outbox({ kind: "player.conflict", userId: p.id });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.payload).toMatchObject({ stage: "cancelled", alternatives: 0, retryOffer: false });
  });

  it("migration 0014 backfill: legacy rows get reason_code/details (first «: » only) and the cancel audit", async () => {
    // one dedicated connection with TEMP copies of the tables: the unqualified UPDATEs of the migration resolve to them
    // (pg_temp comes first in search_path) and never touch the shared test database
    const client = await pool.connect();
    try {
      await client.query("CREATE TEMP TABLE conflicts (LIKE public.conflicts INCLUDING DEFAULTS)");
      await client.query("CREATE TEMP TABLE bookings (LIKE public.bookings INCLUDING DEFAULTS)");
      const mk = async (status: string, code: string) =>
        (await client.query(
          `INSERT INTO pg_temp.bookings (id, code, structure_id, field_id, start_at, end_at, price_cents, status, updated_at)
           VALUES (gen_random_uuid(), $1, gen_random_uuid(), gen_random_uuid(), now(), now() + interval '90 minutes', 1000, $2, '2026-01-02T10:00:00Z') RETURNING id`,
          [code, status],
        )).rows[0].id as string;
      const cf = (bookingId: string, reason: string | null, status: string) =>
        client.query("INSERT INTO pg_temp.conflicts (id, booking_id, reason, status) VALUES (gen_random_uuid(), $1, $2, $3)", [bookingId, reason, status]);
      const declined = await mk("CANCELLED", "CC-D1");
      const replaced = await mk("CANCELLED", "CC-R1");
      const plain = await mk("CANCELLED", "CC-P1");
      const active = await mk("CONFLICT_REPORTED", "CC-A1");
      await cf(declined, "other: Torneo: finale", "declined");
      await cf(replaced, "closure", "replaced");
      await cf(active, "already_busy: ", "open");

      const sqlText = readFileSync(join(__dirname, "../../src/db/migrations/0014_cancel_audit.sql"), "utf8");
      const backfill = sqlText.split("--> statement-breakpoint").filter((x) => /UPDATE/.test(x));
      expect(backfill.length).toBeGreaterThanOrEqual(3);
      for (const stmt of backfill) await client.query(stmt);

      const conflictOf = async (b: string) => (await client.query("SELECT reason_code, details FROM pg_temp.conflicts WHERE booking_id = $1", [b])).rows[0];
      expect(await conflictOf(declined)).toEqual({ reason_code: "other", details: "Torneo: finale" });
      expect(await conflictOf(replaced)).toEqual({ reason_code: "closure", details: null });
      expect(await conflictOf(active)).toEqual({ reason_code: "already_busy", details: null });
      const bookingOf = async (b: string) => (await client.query("SELECT cancelled_by, cancel_reason, cancelled_at, updated_at FROM pg_temp.bookings WHERE id = $1", [b])).rows[0];
      expect(await bookingOf(declined)).toMatchObject({ cancelled_by: "system", cancel_reason: "conflict" });
      expect(await bookingOf(replaced)).toMatchObject({ cancelled_by: "player", cancel_reason: "replaced" });
      expect(await bookingOf(plain)).toMatchObject({ cancelled_by: "system", cancel_reason: null });
      const d = await bookingOf(declined);
      expect(d.cancelled_at.getTime()).toBe(d.updated_at.getTime());
      expect(await bookingOf(active)).toMatchObject({ cancelled_by: null, cancel_reason: null, cancelled_at: null });
    } finally {
      await client.query("DROP TABLE IF EXISTS pg_temp.conflicts; DROP TABLE IF EXISTS pg_temp.bookings").catch(() => undefined);
      client.release();
    }
  });

  it("«Altro» without a written reason is rejected before any write; with one it goes through", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const start = slot(9, 21);
    await delegate(s1, f1.id, start);
    const p = await w.player({ order: [f1.id], auto: true });
    const b = await bookingOfSearch((await search(p.id, start)).id);
    const actor = gestoreActor(s1.gestoreId);
    for (const details of [undefined, "", "  ", "ab", "  a ", "Altro", " ALTRO. ", "altro motivo", "Nessun motivo!", "motivo non specificato"]) {
      expect(await reportConflict({ bookingId: b!.id, reason: "other", details, actor })).toEqual({ status: "rejected", reason: "details_required" });
    }
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id)))[0]!.status).toBe("BOOKED");
    expect(await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id))).toHaveLength(0);
    expect(await outbox({ kind: "player.conflict", userId: p.id })).toHaveLength(0);
    // closure / already_busy keep the optional details
    expect(await reportConflict({ bookingId: b!.id, reason: "closure", actor })).toMatchObject({ status: "applied" });
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id));
    expect(cf).toMatchObject({ reasonCode: "closure", details: null });
  });

  it("calendar read model: 90-minute grid with the seven display states and overlays", async () => {
    const w = world();
    const s = await w.structure();
    const sx = await w.structure();
    const fx = await w.field(sx.id);
    const f = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const day = 7;
    const t = (h: number, m = 0) => slot(day, h, m);

    // 14:00 delegated, 15:30 verified, 17:00 booked, 18:30 external, 20:00 closed, 21:30 conflict
    await delegate(s, f.id, t(14));
    const pv = await w.player({ order: [fx.id, f.id] });
    await search(pv.id, t(15, 30));
    await answer(s, f.id, t(15, 30), "yes");
    await delegate(s, f.id, t(17));
    const pb = await w.player({ order: [f.id], auto: true });
    await search(pb.id, t(17));
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: t(18, 30), to: t(19, 15), actor });
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: t(20), to: t(21), kind: "closed", actor });
    await delegate(s, f.id, t(21, 30));
    const pc = await w.player({ order: [f.id], auto: true });
    const src = await search(pc.id, t(21, 30));
    const bc = await bookingOfSearch(src.id);
    await legacyReportConflict({ bookingId: bc!.id, reason: "other", details: "Campo non disponibile", actor });

    const cal = await getCalendar(s.id, f.id, t(0), t(23, 59));
    expect(cal.slots).toHaveLength(6);
    expect(cal.slots.map((x) => x.state)).toEqual([
      "DELEGATED_FREE",
      "VERIFIED_FREE",
      "BOOKED",
      "EXTERNAL_BUSY",
      "CLOSED",
      "CONFLICT_REPORTED",
    ]);
    expect(cal.slots.map((x) => x.symbol)).toEqual(["✦", "✓", "●", "↗", "×", "!"]);
    expect(cal.slots[2]).toMatchObject({ bookingOrigin: "cecampo" });
    expect(cal.slots[3]!.externalEventIds).toHaveLength(1);
    expect(utcToLocal(cal.slots[0]!.startAt)).toMatchObject({ hour: 14, minute: 0 });
    expect(cal.bookings).toHaveLength(2);
    expect(cal.externalEvents).toHaveLength(2);

    // a slot nobody touched is UNKNOWN; one with a check in flight says so
    const fresh = await w.field(s.id);
    const cal2 = await getCalendar(s.id, fresh.id, t(0), t(23, 59));
    expect(cal2.slots.every((x) => x.state === "UNKNOWN")).toBe(true);
    const pw = await w.player({ order: [fresh.id] });
    await search(pw.id, t(20));
    const cal3 = await getCalendar(s.id, fresh.id, t(0), t(23, 59));
    expect(cal3.slots.find((x) => x.startAt.getTime() === t(20).getTime())).toMatchObject({ state: "UNKNOWN", checking: true });
  });
});
