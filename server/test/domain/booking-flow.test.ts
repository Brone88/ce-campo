import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  World,
  answer,
  auditOf,
  bookingOfSearch,
  bookingsOf,
  checkFor,
  checksFor,
  closeDb,
  db,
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
} from "./helpers";
import {
  acceptOption,
  answerCheck,
  cancelSearch,
  createSearch,
  declineOption,
  getSearch,
  recordExternalEvent,
} from "../../src/domain";
import { runInOperation, startOperation } from "../../src/metering";
import { requestBookingNotice } from "../../src/domain/arbitration";
import { refreshSearch } from "../../src/domain/searchState";
import { sweepExhaustedSearches } from "../../src/domain";
import { runTx } from "../../src/domain/tx";

describe.skipIf(!hasDb)("docs/01 §10 · arbitration and booking matrix", () => {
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

  it("auto ON: the second preference answers first -> booked there; the first preference answering later makes no second booking", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const start = slot(0);
    const sr = await search(p.id, start);
    expect(sr.options.map((o) => o.state)).toEqual(["pending", "pending"]);

    expect(await answer(s2, f2.id, start, "yes")).toMatchObject({ status: "applied" });
    const b = await bookingOfSearch(sr.id);
    expect(b?.fieldId).toBe(f2.id);
    expect(b?.status).toBe("BOOKED");
    expect((await stateOf(sr.id)).status).toBe("COMPLETED");

    // the first preference now says yes: the check was dropped with the search, nothing happens
    const late = await answer(s1, f1.id, start, "yes");
    expect(late.status).toBe("stale");
    expect(await bookingsOf(f1.id)).toHaveLength(0);
    expect(await bookingOfSearch(sr.id)).toMatchObject({ id: b!.id });
  });

  it("auto OFF: a YES on the first field of the FILTERED list books automatically", async () => {
    const w = world();
    const sb = await w.structure();
    const s = await w.structure();
    const far = await w.structure();
    await db.update(schema.structures).set({ lat: w.lat + 2 }).where(eq(schema.structures.id, far.id)); // ~220 km away
    const fa = await w.field(far.id, { name: `A-${w.tag}` });
    const fb = await w.field(sb.id, { name: `B-${w.tag}` });
    const fc = await w.field(s.id, { name: `C-${w.tag}` });
    const fd = await w.field(s.id, { name: `D-${w.tag}` });
    // global A,B,C: A out of radius, B excluded -> C (two fields) is the effective first choice (UC29 state 3)
    const p = await w.player({ order: [fa.id, fb.id, fc.id], excluded: [fb.id], auto: false });
    const start = slot(1);
    const sr = await search(p.id, start);
    expect(sr.options.map((o) => o.structureId)).toEqual([s.id]);
    expect(sr.legs.map((o) => o.fieldId).sort()).toEqual([fc.id, fd.id].sort());
    expect(sr.effectiveFirstChoiceStructureId).toBe(s.id);

    // C and D are both wanted: a plain yes asks which field, the choice books the first one
    expect(await answer(s, fc.id, start, "yes")).toMatchObject({ status: "applied", needsField: { choices: [{ fieldId: fc.id }, { fieldId: fd.id }] } });
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
    await answer(s, fc.id, start, "yes", { fieldId: fc.id });
    const b = await bookingOfSearch(sr.id);
    expect(b?.fieldId).toBe(fc.id);
    expect(p.id).toBe(b?.userId);
  });

  it("tier 1 is the structure: any field of the first-choice structure auto-books (trigger auto_first_choice, snapshot carries the rank)", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    await w.field(s1.id, { name: `A-${w.tag}` });
    const f1b = await w.field(s1.id, { name: `B-${w.tag}` });
    await w.field(s2.id);
    const p = await w.player({ order: [s1.id, s2.id], auto: false });
    const start = slot(1, 18);
    const sr = await search(p.id, start);
    expect(sr.effectiveFirstChoiceStructureId).toBe(s1.id);
    // the manager picks the second field: the search books it without asking, because the structure is the first choice
    await answer(s1, f1b.id, start, "yes", { fieldId: f1b.id });
    const b = await bookingOfSearch(sr.id);
    expect(b?.fieldId).toBe(f1b.id);
    expect(b?.snapshot).toMatchObject({ trigger: "auto_first_choice", optionRank: 1 });
    const done = await getSearch(sr.id);
    expect(done!.options.find((o) => o.structureId === s1.id)).toMatchObject({ state: "booked", fieldId: f1b.id, fieldName: f1b.name, optionId: null });
    expect(done!.options.find((o) => o.structureId === s2.id)!.state).toBe("unavailable");
  });

  it("auto OFF: an alternative answers YES -> «Vuoi prenotare?»; NO occupies nothing and the slot stays open for others", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: false });
    const start = slot(2);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");

    const opt = await optionState(sr.id, f2.id);
    expect(opt?.state).toBe("available");
    expect((await stateOf(sr.id)).status).toBe("OPTIONS_AVAILABLE");
    const notes = await outbox({ kind: "player.option_available", userId: p.id });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.payload).toMatchObject({ optionId: opt!.id, notReserved: true });
    expect(await bookingsOf(f2.id)).toHaveLength(0);

    expect(await declineOption(sr.id, opt!.id, { userId: p.id })).toEqual({ status: "declined", exhausted: false });
    expect(await bookingsOf(f2.id)).toHaveLength(0);
    const after = await stateOf(sr.id);
    expect(after.status).toBe("SEARCHING"); // the search continues (f1 still pending)
    expect(after.exhausted).toBe(false);
    expect(after.options.some((o) => o.state === "declined")).toBe(true);

    // someone else with f2 as first choice still gets it: VERIFIED_FREE was not consumed
    const p2 = await w.player({ order: [f2.id], auto: false });
    const sr2 = await search(p2.id, start);
    expect((await bookingOfSearch(sr2.id))?.fieldId).toBe(f2.id);
  });

  it("two manual players click YES at the same time -> exactly one booking, the other gets not_available", async () => {
    for (let round = 0; round < 3; round++) {
      const w = world();
      const s1 = await w.structure();
      const s2 = await w.structure();
      const first = await w.field(s1.id);
      const shared = await w.field(s2.id);
      const start = slot(3 + round);
      await delegate(s2, shared.id, start); // free slot, bookable by arbitration
      const pa = await w.player({ order: [first.id, shared.id] });
      const pb = await w.player({ order: [first.id, shared.id] });
      const sa = await search(pa.id, start);
      const sb = await search(pb.id, start);
      const oa = await optionState(sa.id, shared.id);
      const ob = await optionState(sb.id, shared.id);
      expect([oa?.state, ob?.state]).toEqual(["available", "available"]);

      const [ra, rb] = await Promise.all([
        acceptOption(sa.id, oa!.id, { userId: pa.id }),
        acceptOption(sb.id, ob!.id, { userId: pb.id }),
      ]);
      const statuses = [ra.status, rb.status].sort();
      expect(statuses).toEqual(["booked", "not_available"]);
      expect(await bookingsOf(shared.id)).toHaveLength(1);
      const loserSearch = ra.status === "booked" ? sb : sa;
      expect((await optionState(loserSearch.id, shared.id))?.state).toBe("lost");
      // the loser's search is still alive (its first choice is pending)
      expect((await stateOf(loserSearch.id)).status).toBe("SEARCHING");
    }
  });

  it("several first choices on the same slot -> FIFO among active, still eligible searches", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(7);
    const u1 = await w.player({ order: [f.id], auto: false });
    const u2 = await w.player({ order: [f.id], auto: true });
    const u3 = await w.player({ order: [f.id], auto: false });
    const s1 = await search(u1.id, start);
    const s2 = await search(u2.id, start);
    const s3 = await search(u3.id, start);
    await cancelSearch(u1.id, s1.id); // u1 is no longer eligible (UC11)

    await answer(s, f.id, start, "yes");
    expect(await bookingOfSearch(s1.id)).toBeUndefined();
    expect((await bookingOfSearch(s2.id))?.userId).toBe(u2.id); // oldest eligible
    expect(await bookingOfSearch(s3.id)).toBeUndefined();
    expect((await optionState(s3.id, f.id))?.state).toBe("lost");
    expect(await bookingsOf(f.id)).toHaveLength(1);
  });

  it("FIFO: with all eligible the oldest search wins even if a later one is auto ON", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(8);
    const u1 = await w.player({ order: [f.id], auto: false });
    const u2 = await w.player({ order: [f.id], auto: true });
    const s1 = await search(u1.id, start);
    await search(u2.id, start);
    await answer(s, f.id, start, "yes");
    expect((await bookingOfSearch(s1.id))?.userId).toBe(u1.id);
  });

  it("a slot serving three active searches -> a single anonymous check; the answer reaches all of them", async () => {
    const w = world();
    const sx = await w.structure();
    const sh = await w.structure();
    const shared = await w.field(sh.id);
    const own = await Promise.all([w.field(sx.id), w.field(sx.id), w.field(sx.id)]);
    const players = await Promise.all(own.map((f) => w.player({ order: [f.id, shared.id], auto: false })));
    const start = slot(9);

    const results = await Promise.all(players.map((p) => createSearch(p.id, { startAt: start })));
    expect(results.every((r) => r.ok)).toBe(true);
    const checks = await checksFor(shared.id, start);
    expect(checks).toHaveLength(1);
    const requests = (await outbox({ kind: "check.request", structureId: sh.id })).filter(
      (r) => (r.payload as { checkId?: string }).checkId === checks[0]!.id,
    );
    expect(requests).toHaveLength(1);
    // anonymous: no player data in the request
    const raw = JSON.stringify(requests[0]!.payload);
    for (const p of players) {
      expect(raw).not.toContain(p.name);
      expect(raw).not.toContain(p.email);
      expect(raw).not.toContain(p.phoneE164 ?? "?");
    }
    expect(requests[0]!.userId).toBeNull();

    for (const r of results) {
      if (!r.ok) continue;
      const o = r.search.legs.find((x) => x.fieldId === shared.id);
      expect(o?.checkId).toBe(checks[0]!.id);
    }

    await answer(sh, shared.id, start, "yes");
    for (const r of results) {
      if (!r.ok) continue;
      expect((await optionState(r.search.id, shared.id))?.state).toBe("available");
    }
    expect(await outbox({ kind: "player.option_available" }).then((l) => l.filter((n) => players.some((p) => p.id === n.userId)))).toHaveLength(3);
    expect(await bookingsOf(shared.id)).toHaveLength(0);
  });

  it("external occupation reported after YES but BEFORE the commit -> the slot is no longer selectable", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id] });
    const start = slot(10);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");
    const opt = await optionState(sr.id, f2.id);
    expect(opt?.state).toBe("available");

    const ev = await recordExternalEvent({
      structureId: s2.id,
      fieldId: f2.id,
      from: plus(start, 30),
      to: plus(start, 120),
      actor: gestoreActor(s2.gestoreId),
    });
    expect(ev.status).toBe("applied");
    expect((await optionState(sr.id, f2.id))?.state).toBe("external");
    expect(await acceptOption(sr.id, opt!.id, { userId: p.id })).toMatchObject({ status: "not_available" });
    expect(await bookingsOf(f2.id)).toHaveLength(0);
    // the player had a live CTA: told it is gone
    expect(await outbox({ kind: "player.option_lost", userId: p.id })).toHaveLength(1);
  });

  it("stale answer: a YES arriving after an external occupation never reopens the slot", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(11);
    const sr = await search(p.id, start);
    const check = await checkFor(f.id, start);
    await recordExternalEvent({
      structureId: s.id,
      fieldId: f.id,
      from: start,
      to: plus(start, 90),
      actor: gestoreActor(s.gestoreId),
    });
    const res = await answerCheck({ checkId: check!.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    expect(res.status).toBe("stale");
    expect(await bookingsOf(f.id)).toHaveLength(0);
    expect((await optionState(sr.id, f.id))?.state).toBe("external");
  });

  it("external occupation reported AFTER the commit -> booking cancelled at once (S3b), player told with the reason and a new-search offer", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    // con un'alternativa il conflitto resta aperto (senza, si chiude subito: gestore.test.ts)
    const s2 = await w.structure();
    const f2 = await w.field(s2.id);
    const start = slot(12);
    await delegate(s, f.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    expect(b?.status).toBe("BOOKED");

    const ev = await recordExternalEvent({
      structureId: s.id,
      fieldId: f.id,
      from: start,
      to: plus(start, 90),
      actor: gestoreActor(s.gestoreId),
    });
    expect(ev).toMatchObject({ status: "applied", conflictBookingIds: [b!.id] });
    const [after] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b!.id));
    expect(after).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b!.id));
    expect(cf?.status).toBe("declined");
    const told = await outbox({ kind: "player.conflict", userId: p.id });
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({ stage: "cancelled", reason: "already_busy", alternatives: 0, retryOffer: true });
    expect((await auditOf(b!.id, "booking.conflict.reported")).length).toBe(1);
    expect((await optionState(sr.id, f.id))?.state).toBe("conflict");

    // incompatible assignments are blocked: another player cannot get the slot
    const p2 = await w.player({ order: [f.id], excluded: [f2.id], auto: true });
    const sr2 = await search(p2.id, start);
    expect(await bookingOfSearch(sr2.id)).toBeUndefined();
    expect((await optionState(sr2.id, f.id))?.state).toBe("external");
  });

  it("late click after thirty minutes -> no choice timer: it books if the calendar still allows it", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id] });
    const start = slot(13);
    const sr = await search(p.id, start);
    await answer(s2, f2.id, start, "yes");
    const opt = await optionState(sr.id, f2.id);
    const old = new Date(Date.now() - 31 * 60_000);
    await db.update(schema.searchOptions).set({ updatedAt: old }).where(eq(schema.searchOptions.id, opt!.id));
    await db
      .update(schema.availabilityChecks)
      .set({ answeredAt: old })
      .where(eq(schema.availabilityChecks.structureId, s2.id));
    const r = await acceptOption(sr.id, opt!.id, { userId: p.id });
    expect(r.status).toBe("booked");
  });

  it("delegated free slot -> booking without contacting the gestore; the notice is informational", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(14);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: false });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    expect(b?.status).toBe("BOOKED");
    expect(await checksFor(f.id, start)).toHaveLength(0);
    expect(await outbox({ kind: "check.request", structureId: s.id })).toHaveLength(0);
    const notice = await outbox({ kind: "booking.notice", bookingId: b!.id });
    expect(notice).toHaveLength(1);
    expect(notice[0]!.structureId).toBe(s.id);
    expect(notice[0]!.payload).toMatchObject({ informational: false, code: b!.code });
  });

  it("gestore notice (manual booking): only the winning structure, only after the player's accept, personal data minimal, no cascade", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: false });
    const start = slot(15);
    const sr = await search(p.id, start);
    // before any YES: no notice at all
    expect(await outbox({ kind: "booking.notice", structureId: s1.id })).toHaveLength(0);
    expect(await outbox({ kind: "booking.notice", structureId: s2.id })).toHaveLength(0);
    // the gestore's yes only offers the option: nothing to notice yet
    const yes = await answer(s2, f2.id, start, "yes");
    expect(yes.booked).toBeUndefined();
    expect(await outbox({ kind: "booking.notice", structureId: s2.id })).toHaveLength(0);
    const opt = await optionState(sr.id, f2.id);
    const acc = await acceptOption(sr.id, opt!.id, { userId: p.id });
    expect(acc.status).toBe("booked");
    expect(await outbox({ kind: "booking.notice", structureId: s1.id })).toHaveLength(0);
    const n = await outbox({ kind: "booking.notice", structureId: s2.id });
    expect(n).toHaveLength(1);
    expect(n[0]!.channel).toBeNull(); // preferred channel is resolved by the dispatcher
    expect(Object.keys(n[0]!.payload as object)).not.toContain("email");
    expect(n[0]!.payload).toMatchObject({ player: { name: p.name, phoneE164: p.phoneE164 } });
    // the manual commit keeps the notice audit and is not marked silent
    expect(await auditOf(n[0]!.bookingId!, "booking.notice.requested")).toHaveLength(1);
    expect((await auditOf(n[0]!.bookingId!, "booking.committed"))[0]!.payload).not.toHaveProperty("noticeSkipped");
    // silence from the gestore changes nothing: no reminder, no phone call, one booking
    expect(await outbox({ kind: "check.fallback_call", structureId: s2.id })).toHaveLength(0);
    expect((await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.bookingId, n[0]!.bookingId!))).filter((r) => r.channel === "phone")).toHaveLength(0);
  });

  it("a silent booking whose reply is lost falls back to the regular notice, once", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const p = await w.player({ order: [f1.id], auto: false });
    const start = slot(35);
    const sr = await search(p.id, start);
    const r = await answer(s1, f1.id, start, "yes");
    const b = (await bookingOfSearch(sr.id))!;
    expect(r.booked?.bookingId).toBe(b.id);
    expect((await auditOf(b.id, "booking.committed"))[0]!.payload).toMatchObject({ checkId: expect.any(String) });
    expect(await requestBookingNotice(b.id, "reply_failed")).toBe(true);
    expect(await requestBookingNotice(b.id, "reply_failed")).toBe(false);
    const n = await outbox({ kind: "booking.notice", bookingId: b.id });
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ structureId: s1.id });
    expect(n[0]!.payload).toMatchObject({ code: b.code, player: { name: p.name } });
    expect(await auditOf(b.id, "booking.notice.requested")).toHaveLength(1);
    const ops = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "booking_notice"), eq(schema.operations.bookingId, b.id)));
    expect(ops).toHaveLength(1);
    expect(ops[0]!.parentOperationId).toBeTruthy();
  });

  const noticeOps = async (bookingId: string) =>
    db.select().from(schema.operations).where(and(eq(schema.operations.type, "booking_notice"), eq(schema.operations.bookingId, bookingId)));

  it("the gestore's yes books the first choice (tier 1): no notice, no notice op, audit says why, the answer carries the booking", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const p = await w.player({ order: [f1.id], auto: false });
    const start = slot(30);
    const sr = await search(p.id, start);
    const r = await answer(s1, f1.id, start, "yes");
    const b = await bookingOfSearch(sr.id);
    expect(b?.status).toBe("BOOKED");
    expect(r).toMatchObject({ status: "applied", booked: { bookingId: b!.id } });
    expect(await outbox({ kind: "booking.notice", bookingId: b!.id })).toHaveLength(0);
    expect(await noticeOps(b!.id)).toHaveLength(0);
    expect(await auditOf(b!.id, "booking.notice.requested")).toHaveLength(0);
    expect((await auditOf(b!.id, "booking.committed"))[0]!.payload).toMatchObject({ trigger: "auto_first_choice", noticeSkipped: "gestore_answered" });
    // the player is told as ever
    expect(await outbox({ kind: "player.booked", userId: p.id, bookingId: b!.id })).toHaveLength(1);
  });

  it("the gestore's yes books an auto search on its second choice (tier 2): same silent result", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const start = slot(31);
    const sr = await search(p.id, start);
    const r = await answer(s2, f2.id, start, "yes");
    const b = await bookingOfSearch(sr.id);
    expect(r).toMatchObject({ status: "applied", booked: { bookingId: b!.id } });
    expect(await outbox({ kind: "booking.notice", bookingId: b!.id })).toHaveLength(0);
    expect((await auditOf(b!.id, "booking.committed"))[0]!.payload).toMatchObject({ trigger: "auto_mode", noticeSkipped: "gestore_answered" });
  });

  it("a yes given by an admin on the gestore's behalf keeps the notice", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const p = await w.player({ order: [f1.id], auto: false });
    const start = slot(32);
    const sr = await search(p.id, start);
    const c = (await checkFor(f1.id, start))!;
    const r = await answerCheck({ checkId: c.id, answer: "yes", actor: { userId: null, role: "admin", channel: "pwa" } });
    const b = await bookingOfSearch(sr.id);
    expect(b?.status).toBe("BOOKED");
    expect(r.booked).toBeUndefined();
    expect(await outbox({ kind: "booking.notice", bookingId: b!.id })).toHaveLength(1);
    expect(await auditOf(b!.id, "booking.notice.requested")).toHaveLength(1);
  });

  it("a replayed yes (same key, or none) on a check that booked silently gets the booking again", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const p = await w.player({ order: [f1.id], auto: false });
    const start = slot(33);
    const sr = await search(p.id, start);
    const key = `k-silent-${randomUUID()}`;
    const first = await answer(s1, f1.id, start, "yes", { idempotencyKey: key });
    const b = await bookingOfSearch(sr.id);
    expect(first.booked?.bookingId).toBe(b!.id);
    expect(await answer(s1, f1.id, start, "yes", { idempotencyKey: key })).toMatchObject({ status: "duplicate", booked: { bookingId: b!.id } });
    expect(await answer(s1, f1.id, start, "yes", { idempotencyKey: `${key}-2` })).toMatchObject({ status: "duplicate", booked: { bookingId: b!.id } });
    expect(await outbox({ kind: "booking.notice", bookingId: b!.id })).toHaveLength(0);
    expect(await bookingsOf(f1.id)).toHaveLength(1);
  });

  it("a slot verified free earlier and booked later by a new auto search keeps the notice", async () => {
    const w = world();
    const s0 = await w.structure();
    const s1 = await w.structure();
    const f0 = await w.field(s0.id);
    const f1 = await w.field(s1.id);
    // p1 prefers another structure and is manual: the yes on s1 only offers the slot, it stays VERIFIED_FREE
    const p1 = await w.player({ order: [f0.id, f1.id], auto: false });
    const p2 = await w.player({ order: [f1.id], auto: true });
    const start = slot(34);
    const sr1 = await search(p1.id, start);
    const yes = await answer(s1, f1.id, start, "yes");
    expect(yes.booked).toBeUndefined();
    expect(await bookingOfSearch(sr1.id)).toBeUndefined();
    const [slotRow] = await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, f1.id), eq(schema.slotStates.startAt, start)));
    expect(slotRow?.state).toBe("VERIFIED_FREE");
    const sr2 = await search(p2.id, start);
    const b = await bookingOfSearch(sr2.id);
    expect(b?.status).toBe("BOOKED");
    expect(await outbox({ kind: "booking.notice", bookingId: b!.id })).toHaveLength(1);
    expect(await auditOf(b!.id, "booking.notice.requested")).toHaveLength(1);
  });

  it("overlapping intervals: 21:30-23:00 is unavailable on a field assigned 21:00-22:30 (UC23)", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const t2100 = slot(16, 20, 0);
    const t2130 = slot(16, 21, 0);
    await delegate(s, f.id, t2100);
    const p1 = await w.player({ order: [f.id], auto: true });
    const sr1 = await search(p1.id, t2100);
    expect(await bookingOfSearch(sr1.id)).toBeDefined();

    const p2 = await w.player({ order: [f.id], auto: true });
    const sr2 = await search(p2.id, t2130);
    expect((await optionState(sr2.id, f.id))?.state).toBe("unavailable");
    expect(await bookingOfSearch(sr2.id)).toBeUndefined();
    expect(sr2.exhausted).toBe(true);
    expect(sr2.status).toBe("NO_AVAILABILITY");
    expect(await checksFor(f.id, t2130)).toHaveLength(0);
  });

  it("overlapping slots clicked concurrently -> the field lock + EXCLUDE allow one booking", async () => {
    const w = world();
    const s = await w.structure();
    const sx = await w.structure();
    const fx = await w.field(sx.id);
    const f = await w.field(s.id);
    const a = slot(17, 20, 0);
    const b = slot(17, 21, 0);
    await delegate(s, f.id, a);
    // lo slot sovrapposto fuori griglia non si puo' aprire: la riga «Aperto» si scrive come farebbe una verifica positiva
    await db.insert(schema.slotStates).values({ fieldId: f.id, startAt: b, endAt: plus(b, 90), state: "VERIFIED_FREE", source: "test" });
    const pa = await w.player({ order: [fx.id, f.id] });
    const pb = await w.player({ order: [fx.id, f.id] });
    const sa = await search(pa.id, a);
    const sb = await search(pb.id, b);
    const oa = await optionState(sa.id, f.id);
    const ob = await optionState(sb.id, f.id);
    expect([oa?.state, ob?.state]).toEqual(["available", "available"]);
    const res = await Promise.all([
      acceptOption(sa.id, oa!.id, { userId: pa.id }),
      acceptOption(sb.id, ob!.id, { userId: pb.id }),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual(["booked", "not_available"]);
    expect(await bookingsOf(f.id)).toHaveLength(1);
  });

  it("duplicate callbacks and late answers -> one booking, coherent states", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(18);
    const sr = await search(p.id, start);
    const check = await checkFor(f.id, start);
    const actor = gestoreActor(s.gestoreId);
    const k1 = `k-${randomUUID()}`;

    expect(await answerCheck({ checkId: check!.id, answer: "yes", actor, idempotencyKey: k1 })).toMatchObject({ status: "applied" });
    expect(await answerCheck({ checkId: check!.id, answer: "yes", actor, idempotencyKey: k1 })).toMatchObject({ status: "duplicate" });
    expect(await answerCheck({ checkId: check!.id, answer: "yes", actor, idempotencyKey: `${k1}-b` })).toMatchObject({ status: "duplicate" });
    expect(await answerCheck({ checkId: check!.id, answer: "no", actor, idempotencyKey: `${k1}-c` })).toMatchObject({ status: "stale" });
    expect(await bookingsOf(f.id)).toHaveLength(1);
    expect((await bookingOfSearch(sr.id))?.status).toBe("BOOKED");

    // a double click on the same option is idempotent, not a second booking
    const w2 = world();
    const s2 = await w2.structure();
    const sh = await w2.structure();
    const first = await w2.field(s2.id);
    const shared = await w2.field(sh.id);
    const start2 = slot(19);
    await delegate(sh, shared.id, start2);
    const p2 = await w2.player({ order: [first.id, shared.id] });
    const sr2 = await search(p2.id, start2);
    const opt = await optionState(sr2.id, shared.id);
    const click = `click-${randomUUID()}`;
    const r1 = await acceptOption(sr2.id, opt!.id, { userId: p2.id, idempotencyKey: click });
    const r2 = await acceptOption(sr2.id, opt!.id, { userId: p2.id, idempotencyKey: click });
    const r3 = await acceptOption(sr2.id, opt!.id, { userId: p2.id });
    expect(r1.status).toBe("booked");
    expect(r2.status).toBe("duplicate");
    expect(r3).toMatchObject({ status: "booked", duplicate: true });
    expect(await bookingsOf(shared.id)).toHaveLength(1);
  });

  it("all options answered NO -> the search closes as NO_AVAILABILITY with one «nessuna disponibilità» notice", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id] });
    const start = slot(20);
    const sr = await search(p.id, start);
    await answer(s1, f1.id, start, "no");
    expect((await stateOf(sr.id)).exhausted).toBe(false);
    await answer(s2, f2.id, start, "no");
    const view = await stateOf(sr.id);
    expect(view.exhausted).toBe(true);
    expect(view.status).toBe("NO_AVAILABILITY");
    expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
    // closed: the one-active-search slot is free and a second refresh does not notify again
    await runTx((c) => refreshSearch(c, sr.id));
    expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
    expect((await search(p.id, slot(21))).status).toBe("SEARCHING");
    // a NO registered an external occupation the gestore can later release
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f1.id));
    expect(evs).toHaveLength(1);
    expect(evs[0]!.source).toBe("check_no");
  });

  it("single alternative says no -> NO_AVAILABILITY, one notice, a new search can start right away", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f.id], auto: false });
    const start = slot(22);
    await recordExternalEvent({ structureId: s1.id, fieldId: f1.id, from: start, to: plus(start, 90), actor: gestoreActor(s1.gestoreId) });
    await delegate(s2, f.id, start);
    const sr = await search(p.id, start);
    const opt = await optionState(sr.id, f.id);
    expect(opt?.state).toBe("available");
    expect(await declineOption(sr.id, opt!.id, { userId: p.id })).toEqual({ status: "declined", exhausted: true });
    const view = await stateOf(sr.id);
    expect(view).toMatchObject({ status: "NO_AVAILABILITY", exhausted: true });
    expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
    // the one-active-search slot is free again
    const again = await createSearch(p.id, { startAt: slot(23) });
    expect(again.ok).toBe(true);
  });

  it("two refusals racing on the last live options of two structures close the search exactly once", async () => {
    for (let i = 0; i < 4; i++) {
      const w = world();
      const s1 = await w.structure();
      const s2 = await w.structure();
      const f1 = await w.field(s1.id);
      const f2 = await w.field(s2.id);
      const p = await w.player({ order: [f1.id, f2.id] });
      const start = slot(30 + i);
      const sr = await search(p.id, start);
      await Promise.all([answer(s1, f1.id, start, "no"), answer(s2, f2.id, start, "no")]);
      expect((await stateOf(sr.id)).status).toBe("NO_AVAILABILITY");
      expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
    }
  });

  it("the sweep closes an active search left with all options dead (lost race, crash)", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const sr = await search(p.id, slot(35));
    // simulate the lost close: options dead while the search is still SEARCHING
    await db.update(schema.searchOptions).set({ state: "unavailable" }).where(eq(schema.searchOptions.searchId, sr.id));
    expect((await stateOf(sr.id)).status).toBe("SEARCHING");
    expect(await sweepExhaustedSearches()).toBeGreaterThanOrEqual(1);
    expect((await stateOf(sr.id)).status).toBe("NO_AVAILABILITY");
    expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
    await sweepExhaustedSearches();
    expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
  });

  it("a failed «Sì» that kills the last live option closes the search and says so", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id] });
    const other = await w.player({});
    const start = slot(36);
    const sr = await search(p.id, start);
    await answer(s1, f1.id, start, "no");
    await answer(s2, f2.id, start, "yes");
    const opt = (await optionState(sr.id, f2.id))!;
    expect(opt.state).toBe("available");
    // the slot is taken behind the system's back: the click loses the race at the commit
    await db.insert(schema.bookings).values({ code: `CC-X${Date.now() % 100000}`, userId: other.id, structureId: s2.id, fieldId: f2.id, startAt: start, endAt: plus(start, 90), priceCents: 1000, origin: "cecampo", status: "BOOKED" });
    const r = await acceptOption(sr.id, opt.id, { userId: p.id });
    expect(r).toMatchObject({ status: "not_available", exhausted: true });
    expect((await stateOf(sr.id)).status).toBe("NO_AVAILABILITY");
    expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
  });

  it("every option unavailable at creation -> the search is born closed with one notice", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const start = slot(24);
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: start, to: plus(start, 90), actor });
    const p = await w.player({ order: [f.id], auto: false });
    const sr = await search(p.id, start);
    expect(sr).toMatchObject({ status: "NO_AVAILABILITY", exhausted: true });
    expect(await outbox({ kind: "player.search_exhausted", userId: p.id })).toHaveLength(1);
    const [op] = await db.select().from(schema.operations).where(and(eq(schema.operations.searchId, sr.id), eq(schema.operations.type, "search")));
    expect(op?.outcome).toBe("not_completed");
  });

  it("cancelled search (UC11) can no longer produce a booking", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(21);
    const sr = await search(p.id, start);
    expect(await cancelSearch(p.id, sr.id)).toEqual({ status: "cancelled" });
    expect((await answer(s, f.id, start, "yes")).status).toBe("stale");
    expect(await bookingsOf(f.id)).toHaveLength(0);
    expect((await stateOf(sr.id)).status).toBe("CANCELLED");
    // a new search is allowed straight away
    const again = await createSearch(p.id, { startAt: slot(22) });
    expect(again.ok).toBe(true);
  });

  it("metering: check attributed to the verified structure; the winning search is linked to the structure and completed", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const start = slot(23);
    const sr = await search(p.id, start);
    const ops0 = await db.select().from(schema.operations).where(eq(schema.operations.searchId, sr.id));
    const searchOp = ops0.find((o) => o.type === "search");
    expect(searchOp?.structureId).toBeNull();
    expect(searchOp?.outcome).toBe("open");

    const check2 = await checkFor(f2.id, start);
    await answer(s2, f2.id, start, "yes");
    const [op2] = await db
      .select()
      .from(schema.operations)
      .where(and(eq(schema.operations.type, "availability_check"), eq(schema.operations.checkId, check2!.id)));
    expect(op2?.structureId).toBe(s2.id);
    expect(op2?.outcome).toBe("completed");

    const b = await bookingOfSearch(sr.id);
    const [sop] = await db.select().from(schema.operations).where(eq(schema.operations.id, searchOp!.id));
    expect(sop).toMatchObject({ structureId: s2.id, bookingId: b!.id, outcome: "completed" });
    const commitOps = await db.select().from(schema.operations).where(and(eq(schema.operations.type, "booking_commit"), eq(schema.operations.bookingId, b!.id)));
    expect(commitOps).toHaveLength(1);
    expect(commitOps[0]!.outcome).toBe("completed");
    // the gestore's own yes made the booking: the reply to it is the notice, no booking_notice operation is opened
    expect(await noticeOps(b!.id)).toHaveLength(0);
    // the dropped check of the other structure is closed as not completed
    const check1 = await checkFor(f1.id, start);
    const [op1] = await db
      .select()
      .from(schema.operations)
      .where(and(eq(schema.operations.type, "availability_check"), eq(schema.operations.checkId, check1!.id)));
    expect(op1?.outcome).toBe("not_completed");
  });

  it("metering: player notifications are billed to their search / booking commit, not to the caller's ambient operation", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: false });
    const start = slot(9);
    const sr = await search(p.id, start);
    // e.g. the gestore answering from a chat turn: the answer runs inside the gestore's own operation
    const ambient = await startOperation({ type: "conversation_free", userId: s2.gestoreId, actorRole: "gestore", channel: "pwa" });
    const opOf = async (type: "search" | "booking_commit", col: "searchId" | "bookingId", id: string) =>
      (await db.select().from(schema.operations).where(and(eq(schema.operations.type, type), eq(schema.operations[col], id))))[0]?.id;

    await runInOperation(ambient, () => answer(s2, f2.id, start, "yes"));
    const [avail] = await outbox({ kind: "player.option_available", userId: p.id });
    expect((avail!.payload as { operationId?: string }).operationId).toBe(await opOf("search", "searchId", sr.id));

    await runInOperation(ambient, () => answer(s1, f1.id, start, "yes"));
    const b = await bookingOfSearch(sr.id);
    const [booked] = await outbox({ kind: "player.booked", userId: p.id });
    expect((booked!.payload as { operationId?: string }).operationId).toBe(await opOf("booking_commit", "bookingId", b!.id));
    expect([avail, booked].map((n) => (n!.payload as { operationId?: string }).operationId)).not.toContain(ambient.operationId);
  });

  it("metering: «ricerca esaurita» after a NO from a gestore chat turn is billed to the search, not to the gestore", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const p = await w.player({ order: [f1.id], auto: false });
    const start = slot(10);
    const sr = await search(p.id, start);
    const ambient = await startOperation({ type: "gestore_command", userId: s1.gestoreId, structureId: s1.id, actorRole: "gestore", channel: "pwa" });
    await runInOperation(ambient, () => answer(s1, f1.id, start, "no"));
    const [exhausted] = await outbox({ kind: "player.search_exhausted", userId: p.id });
    const [searchOp] = await db
      .select()
      .from(schema.operations)
      .where(and(eq(schema.operations.type, "search"), eq(schema.operations.searchId, sr.id)));
    expect((exhausted!.payload as { operationId?: string }).operationId).toBe(searchOp!.id);
  });
});
