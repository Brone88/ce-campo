/** Trello #103 phase 1 over HTTP: `ifUnbooked` on external events, their PATCH and the check answer; the batch route. */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bookedSlot, checkFor, migrateOnce, search } from "../domain/helpers";
import { World, as, closeDb, db, plus, slot } from "./helpers";
import { schema } from "../../src/db/client";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const oneField = async () => {
  const s = await w.structure();
  const f = await w.field(s.id);
  return { s, f, g: s.gestoreId };
};
const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
const iso = (d: Date) => d.toISOString();
const range = (day: number, h: number, m = 0, minutes = 90) => ({ from: iso(slot(day, h, m)), to: iso(plus(slot(day, h, m), minutes)) });

describe("POST /api/gestore/external-events/batch", () => {
  it("201 with the event ids; the same Idempotency-Key replays as duplicate", async () => {
    const x = await oneField();
    const key = randomUUID();
    const body = { fieldId: x.f.id, ranges: [range(2, 15, 30), range(2, 20)], ifUnbooked: true };
    const r = await as(x.g).post("/api/gestore/external-events/batch").set("Idempotency-Key", key).send(body);
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("applied");
    expect(r.body.eventIds).toHaveLength(2);
    expect(r.body.conflictBookingIds).toEqual([]);
    const again = await as(x.g).post("/api/gestore/external-events/batch").set("Idempotency-Key", key).send(body);
    expect(again.status).toBe(201);
    expect(again.body.status).toBe("duplicate");
    expect(again.body.eventIds).toEqual([]);
  });

  it("409 slot_booked over a booking, nothing recorded", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(3, 20));
    const r = await as(x.g).post("/api/gestore/external-events/batch").send({ fieldId: x.f.id, ranges: [range(3, 15, 30), range(3, 20)], ifUnbooked: true });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: "slot_booked" });
    expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, x.f.id))).toHaveLength(0);
    expect(await statusOf(b.b.id)).toBe("BOOKED");
  });

  it("403 on a field of another structure, 400 on empty ranges", async () => {
    const x = await oneField();
    const other = await oneField();
    expect((await as(other.g).post("/api/gestore/external-events/batch").send({ fieldId: x.f.id, ranges: [range(4, 20)] })).status).toBe(403);
    const empty = await as(x.g).post("/api/gestore/external-events/batch").send({ fieldId: x.f.id, ranges: [] });
    expect(empty.status).toBe(400);
  });
});

describe("ifUnbooked on the other routes", () => {
  it("POST /external-events over a booking: 409 slot_booked; without the flag it records and cancels", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(5, 20));
    const over = { fieldId: x.f.id, ...range(5, 20) };
    const refused = await as(x.g).post("/api/gestore/external-events").send({ ...over, ifUnbooked: true });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "slot_booked" });
    expect(await statusOf(b.b.id)).toBe("BOOKED");
    const old = await as(x.g).post("/api/gestore/external-events").send(over);
    expect(old.status).toBe(201);
    expect(old.body.conflictBookingIds).toEqual([b.b.id]);
  });

  it("PATCH /external-events/:id extended over a booking: 409 slot_booked and the event is unchanged", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(6, 20));
    const made = await as(x.g).post("/api/gestore/external-events").send({ fieldId: x.f.id, ...range(6, 15, 30) });
    const r = await as(x.g).patch(`/api/gestore/external-events/${made.body.eventId}`).send({ to: iso(plus(slot(6, 20), 90)), ifUnbooked: true });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: "slot_booked" });
    const ev = (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, made.body.eventId)))[0]!;
    expect(ev.releasedAt).toBeNull();
    expect(await statusOf(b.b.id)).toBe("BOOKED");
  });

  it("POST /checks/:id/answer «no» widened over a booking: 409 slot_booked and the check stays open", async () => {
    const x = await oneField();
    const b = await bookedSlot(w, x.s, x.f, slot(7, 21, 30));
    const p = await w.player({ order: [x.f.id], radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    await search(p.id, slot(7, 20), { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
    const check = (await checkFor(x.f.id, slot(7, 20)))!;
    const wide = { answer: "no", busyFrom: iso(slot(7, 20)), busyTo: iso(slot(7, 23)), reason: "external", ifUnbooked: true };
    const r = await as(x.g).post(`/api/gestore/checks/${check.id}/answer`).send(wide);
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: "slot_booked" });
    expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!.status).toBe("CHECKING");
    expect(await statusOf(b.b.id)).toBe("BOOKED");
    const narrow = await as(x.g).post(`/api/gestore/checks/${check.id}/answer`).send({ ...wide, busyTo: iso(plus(slot(7, 20), 90)) });
    expect(narrow.status).toBe(200);
  });
});
