/**
 * Trello #103 phase 1: an occupation never cancels a booking the gestore has not seen (`ifUnbooked`), several intervals
 * are one operation, and a «no» answer to a check with the interval widened over a booking is refused.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCheck, recordExternalEvent, recordExternalEvents, updateExternalEvent } from "../../src/domain";
import { World, bookedSlot, checkFor, closeDb, db, holdFieldLock, insertBooking, waitBlockedOn, gestoreActor, migrateOnce, plus, resetConfig, schema, search, slot } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
  resetConfig();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const oneField = async () => {
  const s = await w.structure();
  const f = await w.field(s.id);
  return { s, f, actor: gestoreActor(s.gestoreId) };
};
const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
const keyRows = (key: string) => db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key));

describe("recordExternalEvent / recordExternalEvents with ifUnbooked", () => {
  it("over a booking: slot_booked, no event, the booking stays, the key is not used up", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(2, 20));
    const key = `k-${randomUUID()}`;
    const over = { structureId: x.s.id, fieldId: x.f.id, from: slot(2, 20), to: plus(slot(2, 20), 90), ifUnbooked: true, actor: x.actor, idempotencyKey: key };
    expect(await recordExternalEvent(over)).toEqual({ status: "rejected", reason: "slot_booked" });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await statusOf(b.b.id)).toBe("BOOKED");
    expect(await keyRows(key)).toHaveLength(0);
    // the same key on a free interval works
    const free = await recordExternalEvent({ ...over, from: slot(3, 20), to: plus(slot(3, 20), 90) });
    expect(free.status).toBe("applied");
    expect(free.eventId).toBeTruthy();
  });

  it("a booking committed while the request waits for the field lock: slot_booked, no event, the key is free", async () => {
    const x = await oneField();
    const key = `k-${randomUUID()}`;
    const hold = await holdFieldLock(x.f.id);
    try {
      const pending = recordExternalEvents({ structureId: x.s.id, fieldId: x.f.id, ranges: [{ from: slot(16, 20), to: plus(slot(16, 20), 90) }], ifUnbooked: true, actor: x.actor, idempotencyKey: key });
      pending.catch(() => undefined);
      await waitBlockedOn(x.f.id);
      const b = await insertBooking(w, x.s, x.f.id, slot(16, 20));
      await hold.release();
      expect(await pending).toEqual({ status: "rejected", reason: "slot_booked" });
      expect(await eventsOf(x.f.id)).toHaveLength(0);
      expect(await statusOf(b.id)).toBe("BOOKED");
      expect(await keyRows(key)).toHaveLength(0);
    } finally {
      await hold.cleanup();
    }
  });

  it("without the flag it behaves as before: applied, the booking id in conflictBookingIds", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(4, 20));
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(4, 20), to: plus(slot(4, 20), 90), actor: x.actor });
    expect(r.status).toBe("applied");
    expect(r.conflictBookingIds).toEqual([b.b.id]);
    expect(await statusOf(b.b.id)).toBe("CANCELLED");
  });

  it("two ranges, the second over a booking: slot_booked and no event for the first either", async () => {
    const x = await oneField();
    await bookedSlot(w, x.s, x.f, slot(5, 20));
    const r = await recordExternalEvents({
      structureId: x.s.id,
      fieldId: x.f.id,
      ranges: [{ from: slot(5, 15, 30), to: slot(5, 17) }, { from: slot(5, 20), to: plus(slot(5, 20), 90) }],
      ifUnbooked: true,
      actor: x.actor,
    });
    expect(r).toEqual({ status: "rejected", reason: "slot_booked" });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
  });

  it("two free ranges: applied with two event ids; contiguous ranges merge into one; the same key again is a duplicate", async () => {
    const x = await oneField();
    const key = `k-${randomUUID()}`;
    const input = {
      structureId: x.s.id,
      fieldId: x.f.id,
      ranges: [{ from: slot(6, 15, 30), to: slot(6, 17) }, { from: slot(6, 20), to: plus(slot(6, 20), 90) }],
      ifUnbooked: true,
      actor: x.actor,
      idempotencyKey: key,
    };
    const r = await recordExternalEvents(input);
    expect(r.status).toBe("applied");
    expect(r.eventIds).toHaveLength(2);
    expect(r.conflictBookingIds).toEqual([]);
    expect((await recordExternalEvents(input)).status).toBe("duplicate");
    expect(await eventsOf(x.f.id)).toHaveLength(2);

    const y = await oneField();
    const merged = await recordExternalEvents({ structureId: y.s.id, fieldId: y.f.id, ranges: [{ from: slot(7, 15), to: slot(7, 17) }, { from: slot(7, 17), to: slot(7, 19) }], actor: y.actor });
    expect(merged.eventIds).toHaveLength(1);
    expect((await eventsOf(y.f.id))[0]).toMatchObject({ startAt: slot(7, 15), endAt: slot(7, 19) });
  });

  it("a booking already finished does not block", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(8, 20));
    const past = new Date("2020-06-01T18:00:00.000Z");
    await db.update(schema.bookings).set({ startAt: past, endAt: plus(past, 90) }).where(eq(schema.bookings.id, b.b.id));
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: past, to: plus(past, 90), ifUnbooked: true, actor: x.actor });
    expect(r.status).toBe("applied");
    expect(await statusOf(b.b.id)).toBe("BOOKED");
  });
});

describe("updateExternalEvent with ifUnbooked", () => {
  it("extended over a booking: slot_booked, the original event is untouched; without the flag it applies as before", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(9, 20));
    const made = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(9, 15, 30), to: slot(9, 17), actor: x.actor });
    const next = { eventId: made.eventId!, from: slot(9, 15, 30), to: plus(slot(9, 20), 90), kind: "busy" as const, actor: x.actor };
    expect(await updateExternalEvent({ ...next, ifUnbooked: true })).toEqual({ status: "rejected", reason: "slot_booked" });
    const evs = await eventsOf(x.f.id);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ id: made.eventId, releasedAt: null, startAt: slot(9, 15, 30), endAt: slot(9, 17) });
    expect(await statusOf(b.b.id)).toBe("BOOKED");

    const r = await updateExternalEvent(next);
    expect(r.status).toBe("applied");
    expect(r.conflictBookingIds).toEqual([b.b.id]);
    expect(await statusOf(b.b.id)).toBe("CANCELLED");
  });

  it("shortened or moved onto free time with the flag: applied", async () => {
    const x = await oneField();
    await bookedSlot(w, x.s, x.f, slot(10, 20));
    const made = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(10, 15, 30), to: slot(10, 17), actor: x.actor });
    const r = await updateExternalEvent({ eventId: made.eventId!, from: slot(10, 15, 30), to: slot(10, 18, 30), kind: "busy", ifUnbooked: true, actor: x.actor });
    expect(r.status).toBe("applied");
  });
});

describe("a «no» answer with ifUnbooked", () => {
  /** One field: a booking at 21:30, a check (not delegated, so a question) at 20:00 from another player. */
  async function checkBesideBooking(day: number) {
    const x = await oneField();
    const booked = await bookedSlot(w, x.s, x.f, slot(day, 21, 30));
    const p = await w.player({ order: [x.f.id], radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    await search(p.id, slot(day, 20), { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
    const check = (await checkFor(x.f.id, slot(day, 20)))!;
    return { ...x, booked, check };
  }
  const checkRow = async (id: string) => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, id)))[0]!;

  it("the interval widened over a booking: slot_booked, the check stays open, no event, the booking stays, the key is free", async () => {
    const x = await checkBesideBooking(11);
    const key = `k-${randomUUID()}`;
    const wide = { checkId: x.check.id, answer: "no" as const, busyFrom: slot(11, 20), busyTo: slot(11, 23), reason: "external" as const, ifUnbooked: true, actor: x.actor, idempotencyKey: key };
    expect(await answerCheck(wide)).toEqual({ status: "rejected", reason: "slot_booked" });
    expect((await checkRow(x.check.id)).status).toBe("CHECKING");
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await statusOf(x.booked.b.id)).toBe("BOOKED");
    expect(await keyRows(key)).toHaveLength(0);
    // shortened to the checked slot with the same key: applied
    const narrow = await answerCheck({ ...wide, busyTo: plus(slot(11, 20), 90) });
    expect(narrow.status).toBe("applied");
    expect(await statusOf(x.booked.b.id)).toBe("BOOKED");
  });

  it("without the flag the widened «no» behaves as before and cancels the booking", async () => {
    const x = await checkBesideBooking(12);
    const r = await answerCheck({ checkId: x.check.id, answer: "no", busyFrom: slot(12, 20), busyTo: slot(12, 23), reason: "external", actor: x.actor });
    expect(r.status).toBe("applied");
    expect(await statusOf(x.booked.b.id)).toBe("CANCELLED");
  });

  it("a «yes» ignores the flag", async () => {
    const x = await checkBesideBooking(13);
    const r = await answerCheck({ checkId: x.check.id, answer: "yes", ifUnbooked: true, actor: x.actor });
    expect(r.status).toBe("applied");
    expect((await checkRow(x.check.id)).answer).toBe("yes");
  });

  it("a booking of another field the «no» does not touch does not block", async () => {
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const f2 = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const booked = await bookedSlot(w, s, f2, slot(14, 21, 30));
    const p = await w.player({ order: [f1.id], radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    await search(p.id, slot(14, 20), { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
    const check = (await checkFor(f1.id, slot(14, 20)))!;
    // two live candidates: the interval counts as the checked slot only, so the later booking is not in it
    const r = await answerCheck({ checkId: check.id, answer: "no", busyFrom: slot(14, 20), busyTo: slot(14, 23), reason: "external", ifUnbooked: true, actor });
    expect(r.status).toBe("applied");
    expect(await statusOf(booked.b.id)).toBe("BOOKED");
    expect(await db.select().from(schema.externalEvents).where(and(eq(schema.externalEvents.fieldId, f2.id)))).toHaveLength(1);
  });
});
