/**
 * Trello #103 phase 1: the closure confirmation carries the token of the preview (the list of bookings it would cancel).
 * A refused confirmation writes nothing and does not use the idempotency key up.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeStructure, closurePreviewToken, dayRange, previewClosure } from "../../src/domain";
import { World, bookedSlot, closeDb, insertBooking, db, gestoreActor, holdFieldLock, migrateOnce, outbox, resetConfig, schema, search, slot, waitBlockedOn, delegate } from "./helpers";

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
const dayOf = (day: number) => dayRange(`2037-06-${String(1 + day).padStart(2, "0")}`, TIMES)!;

async function twoFields() {
  const s = await w.structure();
  const f1 = await w.field(s.id);
  const f2 = await w.field(s.id);
  return { s, f1, f2, actor: gestoreActor(s.gestoreId) };
}
const preview = async (x: { s: { id: string }; actor: ReturnType<typeof gestoreActor> }, day: number) => {
  const p = await previewClosure({ structureId: x.s.id, ranges: [dayOf(day)], actor: x.actor });
  return { token: p.previewToken!, ids: (p.bookings ?? []).map((b) => b.id) };
};
const eventsOf = (structureId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, structureId));
const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;

describe("closure preview token", () => {
  it("the preview returns a token: stable for the same bookings, different when one arrives, present for an empty list", async () => {
    const x = await twoFields();
    const empty = await preview(x, 2);
    expect(empty.token).toMatch(/^[0-9a-f]{64}$/);
    expect(empty.token).toBe(closurePreviewToken([]));
    const b1 = await bookedSlot(w, x.s, x.f1, slot(3, 20));
    const one = await preview(x, 3);
    expect(one.ids).toEqual([b1.b.id]);
    expect((await preview(x, 3)).token).toBe(one.token);
    expect(one.token).not.toBe(empty.token);
    await bookedSlot(w, x.s, x.f1, slot(3, 18, 30));
    expect((await preview(x, 3)).token).not.toBe(one.token);
  });

  it("bookings and the matching token: the closure is applied and cancels exactly the previewed bookings", async () => {
    const x = await twoFields();
    const b1 = await bookedSlot(w, x.s, x.f1, slot(4, 20));
    const p = await preview(x, 4);
    const r = await closeStructure({ structureId: x.s.id, ranges: [dayOf(4)], previewToken: p.token, actor: x.actor });
    expect(r.status).toBe("applied");
    expect(r.conflictBookingIds).toEqual(p.ids);
    expect(p.ids).toEqual([b1.b.id]);
    expect(await statusOf(b1.b.id)).toBe("CANCELLED");
  });

  it("bookings and no token: preview_required, nothing written, the key is not used up", async () => {
    const x = await twoFields();
    const b1 = await bookedSlot(w, x.s, x.f1, slot(5, 20));
    const key = `c-${randomUUID()}`;
    const input = { structureId: x.s.id, ranges: [dayOf(5)], actor: x.actor, idempotencyKey: key };
    expect(await closeStructure(input)).toEqual({ status: "rejected", reason: "preview_required" });
    expect(await eventsOf(x.s.id)).toHaveLength(0);
    expect(await statusOf(b1.b.id)).toBe("BOOKED");
    expect(await outbox({ kind: "player.conflict", userId: b1.p.id, bookingId: b1.b.id })).toHaveLength(0);
    const p = await preview(x, 5);
    expect((await closeStructure({ ...input, previewToken: p.token })).status).toBe("applied");
  });

  it("a booking arrives after the preview: preview_changed, nothing written, neither booking cancelled", async () => {
    const x = await twoFields();
    const b1 = await bookedSlot(w, x.s, x.f1, slot(6, 20));
    const p = await preview(x, 6);
    const b2 = await bookedSlot(w, x.s, x.f1, slot(6, 18, 30));
    const key = `c-${randomUUID()}`;
    expect(await closeStructure({ structureId: x.s.id, ranges: [dayOf(6)], previewToken: p.token, actor: x.actor, idempotencyKey: key })).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await eventsOf(x.s.id)).toHaveLength(0);
    expect(await statusOf(b1.b.id)).toBe("BOOKED");
    expect(await statusOf(b2.b.id)).toBe("BOOKED");
    expect(await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key))).toHaveLength(0);
  });

  it("the previewed booking is cancelled by the player and none is left: the old token still closes", async () => {
    const x = await twoFields();
    const b1 = await bookedSlot(w, x.s, x.f1, slot(7, 20));
    const p = await preview(x, 7);
    await db.update(schema.bookings).set({ status: "CANCELLED", cancelledAt: new Date(), cancelledBy: "player" }).where(eq(schema.bookings.id, b1.b.id));
    const r = await closeStructure({ structureId: x.s.id, ranges: [dayOf(7)], previewToken: p.token, actor: x.actor });
    expect(r.status).toBe("applied");
    expect(r.conflictBookingIds).toEqual([]);
  });

  it("one booking replaced by another on a different slot of the range: preview_changed", async () => {
    const x = await twoFields();
    const b1 = await bookedSlot(w, x.s, x.f1, slot(8, 20));
    const p = await preview(x, 8);
    await db.update(schema.bookings).set({ status: "CANCELLED", cancelledAt: new Date(), cancelledBy: "player" }).where(eq(schema.bookings.id, b1.b.id));
    const b2 = await bookedSlot(w, x.s, x.f1, slot(8, 18, 30));
    expect(await closeStructure({ structureId: x.s.id, ranges: [dayOf(8)], previewToken: p.token, actor: x.actor })).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await eventsOf(x.s.id)).toHaveLength(0);
    expect(await statusOf(b2.b.id)).toBe("BOOKED");
  });

  it("a closure over only part of an off-grid booking: the booking is cancelled whole, one notice", async () => {
    const x = await twoFields();
    const bk = await insertBooking(w, x.s, x.f1.id, slot(25, 16, 15));
    // 15:30-17:00 copre solo i primi 45 minuti della prenotazione 16:15-17:45
    const ranges = [{ from: slot(25, 15, 30), to: slot(25, 17) }];
    const p = await previewClosure({ structureId: x.s.id, ranges, actor: x.actor });
    expect((p.bookings ?? []).map((b) => b.id)).toEqual([bk.id]);
    const r = await closeStructure({ structureId: x.s.id, ranges, previewToken: p.previewToken, actor: x.actor });
    expect(r.status).toBe("applied");
    expect(r.conflictBookingIds).toEqual([bk.id]);
    expect(await statusOf(bk.id)).toBe("CANCELLED");
    expect(await outbox({ kind: "player.conflict", userId: bk.userId, bookingId: bk.id })).toHaveLength(1);
  });

  it("no bookings: a missing token and a random token both close", async () => {
    const x = await twoFields();
    expect((await closeStructure({ structureId: x.s.id, ranges: [dayOf(9)], actor: x.actor })).status).toBe("applied");
    expect((await closeStructure({ structureId: x.s.id, ranges: [dayOf(10)], previewToken: "not-the-token", actor: x.actor })).status).toBe("applied");
  });

  it("the same key after a successful closure is a duplicate", async () => {
    const x = await twoFields();
    const key = `c-${randomUUID()}`;
    const p = await preview(x, 11);
    const input = { structureId: x.s.id, ranges: [dayOf(11)], previewToken: p.token, actor: x.actor, idempotencyKey: key };
    expect((await closeStructure(input)).status).toBe("applied");
    expect((await closeStructure(input)).status).toBe("duplicate");
  });

  it("a field activated after the preview: preview_changed, nothing written", async () => {
    const x = await twoFields();
    const b = await bookedSlot(w, x.s, x.f2, slot(12, 20));
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, x.f2.id));
    const p = await preview(x, 12);
    expect(p.ids).toEqual([]);
    await db.update(schema.fields).set({ status: "active" }).where(eq(schema.fields.id, x.f2.id));
    expect(await closeStructure({ structureId: x.s.id, ranges: [dayOf(12)], previewToken: p.token, actor: x.actor })).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await eventsOf(x.s.id)).toHaveLength(0);
    expect(await statusOf(b.b.id)).toBe("BOOKED");
  });

  it("a field activated while the closure waits for the locks: the whole body runs again with the new field list", async () => {
    const x = await twoFields();
    const b = await bookedSlot(w, x.s, x.f2, slot(13, 20));
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, x.f2.id));
    // the token of the preview the gestore would see once f2 is active
    const token = closurePreviewToken([{ id: b.b.id, fieldId: x.f2.id, startAt: b.b.startAt, endAt: b.b.endAt }]);
    const hold = await holdFieldLock(x.f1.id);
    try {
      const pending = closeStructure({ structureId: x.s.id, ranges: [dayOf(13)], previewToken: token, actor: x.actor });
      pending.catch(() => undefined);
      await waitBlockedOn(x.f1.id);
      await db.update(schema.fields).set({ status: "active" }).where(eq(schema.fields.id, x.f2.id));
      await hold.release();
      const r = await pending;
      expect(r.status).toBe("applied");
      expect(r.conflictBookingIds).toEqual([b.b.id]);
      expect(await statusOf(b.b.id)).toBe("CANCELLED");
      expect(new Set((await eventsOf(x.s.id)).map((e) => e.fieldId))).toEqual(new Set([x.f1.id, x.f2.id]));
    } finally {
      await hold.cleanup();
    }
  });

  it("a booking committed at the same time as the closure: every booking the closure cancels was in the preview", async () => {
    const x = await twoFields();
    const b1 = await bookedSlot(w, x.s, x.f1, slot(14, 20));
    const p = await preview(x, 14);
    const start2 = slot(14, 18, 30);
    await delegate(x.s, x.f1.id, start2);
    const player = await w.player({ order: [x.f1.id], auto: true, radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const [res] = await Promise.all([
      closeStructure({ structureId: x.s.id, ranges: [dayOf(14)], previewToken: p.token, actor: x.actor }),
      search(player.id, start2, { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) }),
    ]);
    const all = await db.select().from(schema.bookings).where(inArray(schema.bookings.fieldId, [x.f1.id, x.f2.id]));
    const cancelled = all.filter((b) => b.status === "CANCELLED").map((b) => b.id);
    for (const id of cancelled) expect(p.ids).toContain(id);
    const second = all.find((b) => b.id !== b1.b.id);
    if (res.status === "applied") {
      expect(res.conflictBookingIds).toEqual([b1.b.id]);
    } else {
      // the booking won: the closure was refused and nothing was cancelled
      expect(res).toEqual({ status: "rejected", reason: "preview_changed" });
      expect(second?.status).toBe("BOOKED");
      expect(cancelled).toEqual([]);
    }
  });

  it("a booking committed while the closure waits for the field lock: preview_changed, nothing written, both bookings stay", async () => {
    const x = await twoFields();
    const b1 = await bookedSlot(w, x.s, x.f1, slot(15, 20));
    const p = await preview(x, 15);
    const hold = await holdFieldLock(x.f1.id);
    try {
      const pending = closeStructure({ structureId: x.s.id, ranges: [dayOf(15)], previewToken: p.token, actor: x.actor });
      pending.catch(() => undefined);
      await waitBlockedOn(x.f1.id);
      const b2 = await insertBooking(w, x.s, x.f1.id, slot(15, 18, 30));
      await hold.release();
      expect(await pending).toEqual({ status: "rejected", reason: "preview_changed" });
      expect(await eventsOf(x.s.id)).toHaveLength(0);
      expect(await statusOf(b1.b.id)).toBe("BOOKED");
      expect(await statusOf(b2.id)).toBe("BOOKED");
    } finally {
      await hold.cleanup();
    }
  });
});
