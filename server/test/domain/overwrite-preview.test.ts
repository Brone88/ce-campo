/**
 * Trello #103 phase 1, channels: an occupation, a closure or a «no» over bookings is written only with the token of the
 * bookings it lists (`requirePreview`), and «sì, ma lascia le prenotazioni» (`skipBooked`) records everything but their times.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCheck, bookingsToken, closeStructure, dayRange, previewCheckNo, previewClosure, previewExternalEvents, recordExternalEvent } from "../../src/domain";
import { World, bookedSlot, checkFor, closeDb, db, gestoreActor, holdFieldLock, insertBooking, migrateOnce, outbox, plus, resetConfig, schema, search, slot, waitBlockedOn } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
  resetConfig();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
const oneField = async () => {
  const s = await w.structure();
  const f = await w.field(s.id);
  return { s, f, actor: gestoreActor(s.gestoreId) };
};
const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
const keyRows = (key: string) => db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key));
const checkRow = async (id: string) => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, id)))[0]!;
const noticesOf = (b: { p: { id: string }; b: { id: string } }) => outbox({ kind: "player.conflict", userId: b.p.id, bookingId: b.b.id });

describe("occupation of one field: recordExternalEvent with requirePreview / skipBooked", () => {
  it("1. a free interval: applied without any token", async () => {
    const x = await oneField();
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(1, 20), to: plus(slot(1, 20), 90), requirePreview: true, actor: x.actor });
    expect(r.status).toBe("applied");
    expect(await eventsOf(x.f.id)).toHaveLength(1);
  });

  it("2. over a booking without a token: preview_required, nothing written, the key stays free", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(2, 20));
    const key = `k-${randomUUID()}`;
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(2, 20), to: plus(slot(2, 20), 90), requirePreview: true, actor: x.actor, idempotencyKey: key });
    expect(r).toEqual({ status: "rejected", reason: "preview_required" });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await statusOf(b.b.id)).toBe("BOOKED");
    expect(await keyRows(key)).toHaveLength(0);
  });

  it("3. with the preview token: applied, the booking is cancelled and the player is notified", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(3, 20));
    const from = slot(3, 20);
    const to = plus(from, 90);
    const p = await previewExternalEvents({ structureId: x.s.id, fieldId: x.f.id, ranges: [{ from, to }], actor: x.actor });
    expect(p.bookings?.map((q) => q.id)).toEqual([b.b.id]);
    expect(p.bookings?.[0]).toMatchObject({ code: b.b.code, fieldName: x.f.name });
    expect(p.leftAfterSkip).toBe(false);
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from, to, requirePreview: true, previewToken: p.previewToken, actor: x.actor });
    expect(r.status).toBe("applied");
    expect(r.conflictBookingIds).toEqual([b.b.id]);
    expect(await statusOf(b.b.id)).toBe("CANCELLED");
    expect(await noticesOf(b)).not.toHaveLength(0);
  });

  it("4. a second booking after the preview: preview_changed, also with skipBooked; a booking gone: applied with the old token", async () => {
    const x = await oneField();
    const b1 = await bookedSlot(w, x.s, x.f, slot(4, 18, 30));
    const from = slot(4, 18, 30);
    const to = slot(4, 23);
    const p = await previewExternalEvents({ structureId: x.s.id, fieldId: x.f.id, ranges: [{ from, to }], actor: x.actor });
    await bookedSlot(w, x.s, x.f, slot(4, 21, 30));
    const base = { structureId: x.s.id, fieldId: x.f.id, from, to, requirePreview: true, previewToken: p.previewToken, actor: x.actor };
    expect(await recordExternalEvent(base)).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await recordExternalEvent({ ...base, skipBooked: true })).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await statusOf(b1.b.id)).toBe("BOOKED");

    // the booking is gone before the confirmation: nothing to cancel, the old token is ignored (with and without skipBooked)
    const y = await oneField();
    const g = await bookedSlot(w, y.s, y.f, slot(5, 20));
    const py = await previewExternalEvents({ structureId: y.s.id, fieldId: y.f.id, ranges: [{ from: slot(5, 20), to: plus(slot(5, 20), 90) }], actor: y.actor });
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, g.b.id));
    const r = await recordExternalEvent({ structureId: y.s.id, fieldId: y.f.id, from: slot(5, 20), to: plus(slot(5, 20), 90), requirePreview: true, previewToken: py.previewToken, skipBooked: true, actor: y.actor });
    expect(r.status).toBe("applied");
    expect(r.skippedBookingIds).toBeUndefined();
    const z = await oneField();
    const r2 = await recordExternalEvent({ structureId: z.s.id, fieldId: z.f.id, from: slot(5, 20), to: plus(slot(5, 20), 90), requirePreview: true, previewToken: "stale", actor: z.actor });
    expect(r2.status).toBe("applied");
  });

  it("5. skipBooked + token: two events around the booking, the booking stays BOOKED, no conflict, no player notice", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(6, 20));
    const from = slot(6, 18);
    const to = slot(6, 22);
    const p = await previewExternalEvents({ structureId: x.s.id, fieldId: x.f.id, ranges: [{ from, to }], actor: x.actor });
    expect(p.leftAfterSkip).toBe(true);
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from, to, requirePreview: true, previewToken: p.previewToken, skipBooked: true, actor: x.actor });
    expect(r.status).toBe("applied");
    expect(r.skippedBookingIds).toEqual([b.b.id]);
    expect(r.conflictBookingIds).toEqual([]);
    const evs = (await eventsOf(x.f.id)).sort((a, c) => a.startAt.getTime() - c.startAt.getTime());
    expect(evs.map((e) => [e.startAt, e.endAt])).toEqual([
      [slot(6, 18), slot(6, 20)],
      [plus(slot(6, 20), 90), slot(6, 22)],
    ]);
    expect(await statusOf(b.b.id)).toBe("BOOKED");
    expect(await noticesOf(b)).toHaveLength(0);
  });

  it("6. skipBooked when the interval is exactly the booking: nothing_left, nothing written, the key stays free", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(7, 20));
    const from = slot(7, 20);
    const to = plus(from, 90);
    const p = await previewExternalEvents({ structureId: x.s.id, fieldId: x.f.id, ranges: [{ from, to }], actor: x.actor });
    const key = `k-${randomUUID()}`;
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from, to, requirePreview: true, previewToken: p.previewToken, skipBooked: true, actor: x.actor, idempotencyKey: key });
    expect(r).toEqual({ status: "rejected", reason: "nothing_left" });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await keyRows(key)).toHaveLength(0);
    expect(await statusOf(b.b.id)).toBe("BOOKED");
  });

  it("7. kind closed + skipBooked: pieces normalised on the opening hours, minus the booking", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(8, 20));
    // 12:00-23:30 is clipped to the playing hours (14:00-23:00), then the booking's time is left out
    const from = slot(8, 12);
    const to = slot(8, 23, 30);
    const p = await previewExternalEvents({ structureId: x.s.id, fieldId: x.f.id, ranges: [{ from, to }], kind: "closed", actor: x.actor });
    expect(p.bookings?.map((q) => q.id)).toEqual([b.b.id]);
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from, to, kind: "closed", requirePreview: true, previewToken: p.previewToken, skipBooked: true, actor: x.actor });
    expect(r.status).toBe("applied");
    const evs = (await eventsOf(x.f.id)).sort((a, c) => a.startAt.getTime() - c.startAt.getTime());
    expect(evs.map((e) => [e.kind, e.startAt, e.endAt])).toEqual([
      ["closed", slot(8, 14), slot(8, 20)],
      ["closed", plus(slot(8, 20), 90), slot(8, 23)],
    ]);
    expect(await statusOf(b.b.id)).toBe("BOOKED");
  });

  it("10. ifUnbooked wins over requirePreview: slot_booked", async () => {
    const x = await oneField();
    await bookedSlot(w, x.s, x.f, slot(9, 20));
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(9, 20), to: plus(slot(9, 20), 90), ifUnbooked: true, requirePreview: true, actor: x.actor });
    expect(r).toEqual({ status: "rejected", reason: "slot_booked" });
  });

  it("11. a booking committed between the preview and the confirmation is never cancelled and never silently skipped", async () => {
    for (const skipBooked of [false, true]) {
      const x = await oneField();
      const from = slot(skipBooked ? 12 : 10, 18);
      const to = slot(skipBooked ? 12 : 10, 23);
      const p = await previewExternalEvents({ structureId: x.s.id, fieldId: x.f.id, ranges: [{ from, to }], actor: x.actor });
      expect(p.bookings).toEqual([]);
      const hold = await holdFieldLock(x.f.id);
      try {
        const pending = recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from, to, requirePreview: true, previewToken: p.previewToken, skipBooked, actor: x.actor });
        pending.catch(() => undefined);
        await waitBlockedOn(x.f.id);
        const b = await insertBooking(w, x.s, x.f.id, plus(from, 120));
        await hold.release();
        expect(await pending).toEqual({ status: "rejected", reason: "preview_changed" });
        expect(await statusOf(b.id)).toBe("BOOKED");
      } finally {
        await hold.cleanup();
      }
      expect(await eventsOf(x.f.id)).toHaveLength(0);
    }
  });
});

describe("closeStructure with skipBooked", () => {
  it("8. two fields, a booking on A: A is closed except the booking's time, B whole; wrong token: preview_changed", async () => {
    const s = await w.structure();
    const a = await w.field(s.id);
    const bField = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const bk = await bookedSlot(w, s, a, slot(11, 20));
    const day = dayRange("2037-06-12", TIMES)!;
    const ranges = [day];
    const p = await previewClosure({ structureId: s.id, ranges, actor });
    expect(p.bookings?.map((q) => q.id)).toEqual([bk.b.id]);
    expect(p.leftAfterSkip).toBe(true);

    expect(await closeStructure({ structureId: s.id, ranges, previewToken: bookingsToken([]), skipBooked: true, actor })).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await eventsOf(a.id)).toHaveLength(0);

    const r = await closeStructure({ structureId: s.id, ranges, previewToken: p.previewToken, skipBooked: true, actor });
    expect(r.status).toBe("applied");
    expect(r.skippedBookingIds).toEqual([bk.b.id]);
    expect(r.conflictBookingIds).toEqual([]);
    const evsA = (await eventsOf(a.id)).sort((x, y) => x.startAt.getTime() - y.startAt.getTime());
    expect(evsA.map((e) => [e.startAt, e.endAt])).toEqual([
      [day.from, slot(11, 20)],
      [plus(slot(11, 20), 90), day.to],
    ]);
    const evsB = await eventsOf(bField.id);
    expect(evsB.map((e) => [e.startAt, e.endAt])).toEqual([[day.from, day.to]]);
    expect(await statusOf(bk.b.id)).toBe("BOOKED");
  });

  it("8b. nothing_left when the booking covers all that would be closed (one field)", async () => {
    const x = await oneField();
    await bookedSlot(w, x.s, x.f, slot(13, 20));
    // closure of exactly the booking's time
    const ranges = [{ from: slot(13, 20), to: plus(slot(13, 20), 90) }];
    const p = await previewClosure({ structureId: x.s.id, ranges, actor: x.actor });
    expect(p.leftAfterSkip).toBe(false);
    expect(await closeStructure({ structureId: x.s.id, ranges, previewToken: p.previewToken, skipBooked: true, actor: x.actor })).toEqual({ status: "rejected", reason: "nothing_left" });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
  });
});

describe("a «no» to a check with requirePreview / skipBooked", () => {
  /** One field: a booking at 21:30, a check (not delegated, so a question) at 20:00. */
  async function checkBesideBooking(day: number) {
    const x = await oneField();
    const booked = await bookedSlot(w, x.s, x.f, slot(day, 21, 30));
    const p = await w.player({ order: [x.f.id], radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    await search(p.id, slot(day, 20), { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
    const check = (await checkFor(x.f.id, slot(day, 20)))!;
    return { ...x, booked, check };
  }

  it("9. free: applied; over a booking: preview_required (check still CHECKING); token: cancelled; token + skipBooked: partial", async () => {
    const free = await checkBesideBooking(14);
    const narrow = await answerCheck({ checkId: free.check.id, answer: "no", busyFrom: slot(14, 20), busyTo: plus(slot(14, 20), 90), requirePreview: true, actor: free.actor });
    expect(narrow.status).toBe("applied");
    expect(await statusOf(free.booked.b.id)).toBe("BOOKED");

    const x = await checkBesideBooking(15);
    const wide = { checkId: x.check.id, answer: "no" as const, busyFrom: slot(15, 19), busyTo: slot(15, 23), reason: "external" as const, requirePreview: true, actor: x.actor };
    const key = `k-${randomUUID()}`;
    expect(await answerCheck({ ...wide, idempotencyKey: key })).toEqual({ status: "rejected", reason: "preview_required" });
    expect((await checkRow(x.check.id)).status).toBe("CHECKING");
    expect(await keyRows(key)).toHaveLength(0);
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    const p = await previewCheckNo({ checkId: x.check.id, busyFrom: slot(15, 19), busyTo: slot(15, 23), actor: x.actor });
    expect(p.bookings?.map((q) => q.id)).toEqual([x.booked.b.id]);
    expect(p.leftAfterSkip).toBe(true);
    expect(await answerCheck({ ...wide, previewToken: "no" })).toEqual({ status: "rejected", reason: "preview_changed" });

    const part = await answerCheck({ ...wide, previewToken: p.previewToken, skipBooked: true });
    expect(part.status).toBe("applied");
    expect(part.skippedBookingIds).toEqual([x.booked.b.id]);
    const row = await checkRow(x.check.id);
    expect(row).toMatchObject({ status: "ANSWERED", answer: "no", occupiedFrom: slot(15, 19), occupiedTo: slot(15, 21, 30) });
    expect(await statusOf(x.booked.b.id)).toBe("BOOKED");
    const evs = await eventsOf(x.f.id);
    expect(evs.map((e) => [e.startAt, e.endAt])).toEqual([[slot(15, 19), slot(15, 21, 30)]]);

    // with the token and no skip: the booking is cancelled
    const y = await checkBesideBooking(16);
    const py = await previewCheckNo({ checkId: y.check.id, busyFrom: slot(16, 20), busyTo: slot(16, 23), actor: y.actor });
    const full = await answerCheck({ checkId: y.check.id, answer: "no", busyFrom: slot(16, 20), busyTo: slot(16, 23), requirePreview: true, previewToken: py.previewToken, actor: y.actor });
    expect(full.status).toBe("applied");
    expect(await statusOf(y.booked.b.id)).toBe("CANCELLED");
  });

  it("10b. ifUnbooked + requirePreview: slot_booked", async () => {
    const x = await checkBesideBooking(17);
    const r = await answerCheck({ checkId: x.check.id, answer: "no", busyFrom: slot(17, 20), busyTo: slot(17, 23), ifUnbooked: true, requirePreview: true, actor: x.actor });
    expect(r).toEqual({ status: "rejected", reason: "slot_booked" });
  });

  it("12. invariant: a booking on the checked slot's field is not a live candidate; a bare «no» with requirePreview is always applied", async () => {
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const f2 = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const booked = await bookedSlot(w, s, f1, slot(18, 20));
    const p = await w.player({ order: [f2.id], radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    await search(p.id, slot(18, 20), { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
    const check = (await checkFor(f2.id, slot(18, 20)))!;
    expect(await checkFor(f1.id, slot(18, 20))).toBeUndefined();
    const r = await answerCheck({ checkId: check.id, answer: "no", requirePreview: true, actor });
    expect(r.status).toBe("applied");
    expect(await statusOf(booked.b.id)).toBe("BOOKED");
    expect((await checkRow(check.id)).status).toBe("ANSWERED");
  });

  it("12b. guard: if a booking ever sits on the checked slot of a live candidate, nothing is written (slot_booked)", async () => {
    const x = await checkBesideBooking(19);
    // the broken invariant, made by hand: a booking on the checked slot itself
    await insertBooking(w, x.s, x.f.id, slot(19, 20));
    const r = await answerCheck({ checkId: x.check.id, answer: "no", requirePreview: true, actor: x.actor });
    expect(r).toEqual({ status: "rejected", reason: "slot_booked" });
    expect((await checkRow(x.check.id)).status).toBe("CHECKING");
    expect(await eventsOf(x.f.id)).toHaveLength(0);
  });

  it("13. previewCheckNo on an answered or started check: stale", async () => {
    const x = await checkBesideBooking(20);
    await answerCheck({ checkId: x.check.id, answer: "no", actor: x.actor });
    expect((await previewCheckNo({ checkId: x.check.id, actor: x.actor })).status).toBe("stale");
    const y = await checkBesideBooking(21);
    await db.update(schema.availabilityChecks).set({ startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 60_000) }).where(eq(schema.availabilityChecks.id, y.check.id));
    expect((await previewCheckNo({ checkId: y.check.id, actor: y.actor })).status).toBe("stale");
  });
});
