/** Trello #112: API delle ricorrenze di occupazione e di chiusura, rilascio di una serie, seriesId nel calendario. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dayRange } from "../../src/domain";
import { eq } from "drizzle-orm";
import { db, insertBooking, migrateOnce, schema } from "../domain/helpers";
import { World, as, closeDb } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
const SAT = { weekdays: [6], fromTime: "18:00", toTime: "22:30", periodFrom: "2037-06-01", periodTo: "2037-06-27" };
async function setup() {
  const s = await w.structure();
  const f1 = await w.field(s.id);
  const f2 = await w.field(s.id);
  return { s, f1, f2, g: s.gestoreId };
}
const calendar = (g: string, fieldId: string, from: string, to: string) => as(g).get(`/api/gestore/calendar?fieldId=${fieldId}&from=${from}&to=${to}`);

describe("/api/gestore/recurring-events", () => {
  it("403 su un'altra struttura o su un campo non suo, 400 su corpo errato", async () => {
    const x = await setup();
    const o = await setup();
    const body = { kind: "busy", fieldId: x.f1.id, ...SAT };
    for (const path of ["/preview", ""]) {
      expect((await as(o.g).post(`/api/gestore/recurring-events${path}`).send(body)).status).toBe(403);
      expect((await as(o.g).post(`/api/gestore/recurring-events${path}`).send({ ...body, structureId: x.s.id })).status).toBe(403);
      // il campo non e' della struttura indicata
      expect((await as(x.g).post(`/api/gestore/recurring-events${path}`).send({ ...body, fieldId: o.f1.id, structureId: x.s.id })).status).toBe(403);
      expect((await as(x.g).post(`/api/gestore/recurring-events${path}`).send({ ...body, weekdays: [] })).status).toBe(400);
    }
  });

  it("anteprima, creazione con Idempotency-Key, ripetizione, calendario con seriesId", async () => {
    const x = await setup();
    const body = { kind: "busy", fieldId: x.f1.id, ...SAT, note: "Scuola calcio" };
    const prev = await as(x.g).post("/api/gestore/recurring-events/preview").send(body);
    expect(prev.status).toBe(200);
    expect(prev.body).toEqual({ days: 4, total: 4, included: 4, skipped: { exception: 0, past: 0, taken: 0, held: 0, booked: 0 }, bookings: [] });
    const key = `k-${randomUUID()}`;
    const first = await as(x.g).post("/api/gestore/recurring-events").set("Idempotency-Key", key).send(body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: "applied", created: 4, cancelledBookingIds: [], preview: { included: 4 } });
    const seriesId = first.body.seriesId as string;
    const again = await as(x.g).post("/api/gestore/recurring-events").set("Idempotency-Key", key).send(body);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ status: "duplicate", seriesId, created: 4 });
    const reused = await as(x.g).post("/api/gestore/recurring-events").set("Idempotency-Key", key).send({ ...body, note: "altro" });
    expect(reused.status).toBe(409);
    expect(reused.body.error).toBe("key_reused");

    const cal = await calendar(x.g, x.f1.id, "2037-06-01", "2037-06-30");
    expect(cal.body.externalEvents).toHaveLength(4);
    for (const e of cal.body.externalEvents) expect(e).toMatchObject({ seriesId, kind: "busy", note: "Scuola calcio" });
    // un evento normale: seriesId null
    const one = await as(x.g).post("/api/gestore/external-events").send({ fieldId: x.f2.id, from: "2037-06-02T10:00:00.000Z", to: "2037-06-02T11:00:00.000Z" });
    expect(one.status).toBe(201);
    expect((await calendar(x.g, x.f2.id, "2037-06-02", "2037-06-02")).body.externalEvents[0].seriesId).toBeNull();

    // già occupato: tutto saltato -> 422 nothing_to_set
    const none = await as(x.g).post("/api/gestore/recurring-events").send(body);
    expect(none.status).toBe(422);
    expect(none.body).toMatchObject({ error: "nothing_to_set", preview: { included: 0, skipped: { taken: 4 } } });
  });

  it("fine 00:00 (Trello #122): occupazione e chiusura finiscono a mezzanotte del giorno stesso; 01:00 resta invalid_interval", async () => {
    const x = await setup();
    await db.update(schema.structures).set({ closingTime: "00:00" }).where(eq(schema.structures.id, x.s.id));
    const rule = { ...SAT, fromTime: "22:00", toTime: "00:00" };
    const busy = await as(x.g).post("/api/gestore/recurring-events").send({ kind: "busy", fieldId: x.f1.id, ...rule });
    expect(busy.status).toBe(201);
    const closed = await as(x.g).post("/api/gestore/recurring-events").send({ kind: "closed", fieldId: x.f2.id, ...rule });
    expect(closed.status).toBe(201);
    for (const [fid, kind] of [[x.f1.id, "busy"], [x.f2.id, "closed"]] as const) {
      const evs = (await calendar(x.g, fid, "2037-06-01", "2037-06-30")).body.externalEvents as Array<{ kind: string; startAt: string; endAt: string }>;
      expect(evs.length).toBeGreaterThan(0);
      for (const e of evs) {
        expect(e.kind).toBe(kind);
        expect(+new Date(e.endAt) - +new Date(e.startAt)).toBe(2 * 3600_000);
        expect(new Date(e.endAt).toISOString().slice(11, 16)).toBe("22:00"); // 00:00 a Roma (estate) = 22:00 UTC
      }
    }
    const bad = await as(x.g).post("/api/gestore/recurring-events/preview").send({ kind: "busy", fieldId: x.f1.id, ...SAT, fromTime: "22:00", toTime: "01:00" });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe("invalid_interval");
  });

  it("422 period_too_long e invalid_interval; anteprima 422 sugli stessi errori", async () => {
    const x = await setup();
    const long = { kind: "busy", fieldId: x.f1.id, ...SAT, periodTo: "2038-07-07" };
    for (const path of ["/preview", ""]) {
      const r = await as(x.g).post(`/api/gestore/recurring-events${path}`).send(long);
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("period_too_long");
    }
    const inv = await as(x.g).post("/api/gestore/recurring-events/preview").send({ kind: "busy", fieldId: x.f1.id, ...SAT, fromTime: "22:00", toTime: "18:00" });
    expect(inv.status).toBe(422);
    expect(inv.body.error).toBe("invalid_interval");
  });

  it("prenotazioni: senza overwrite saltate; con overwrite 409 preview_required / preview_changed, poi 201 con l'annullamento", async () => {
    const x = await setup();
    const b = await insertBooking(w, x.s, x.f1.id, new Date("2037-06-06T17:00:00.000Z")); // 19:00 locali
    const body = { kind: "closed", scope: "structure", fieldId: x.f1.id, ...SAT, note: "Ferie" };
    const prev = await as(x.g).post("/api/gestore/recurring-events/preview").send(body);
    expect(prev.body.bookings).toEqual([{ id: b.id, code: b.code, fieldName: x.f1.name, startAt: b.startAt.toISOString(), endAt: b.endAt.toISOString() }]);
    expect(prev.body.skipped.booked).toBe(1);
    const token = prev.body.previewToken as string;
    const noToken = await as(x.g).post("/api/gestore/recurring-events").send({ ...body, overwrite: true });
    expect(noToken.status).toBe(409);
    expect(noToken.body.error).toBe("preview_required");
    const stale = await as(x.g).post("/api/gestore/recurring-events").send({ ...body, overwrite: true, previewToken: "x".repeat(10) });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("preview_changed");
    const ok = await as(x.g).post("/api/gestore/recurring-events").send({ ...body, overwrite: true, previewToken: token });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ created: 8, cancelledBookingIds: [b.id] });
  });

  it("rilascio: DELETE ?series=from risponde released; senza series solo l'occorrenza; chiusura di struttura con reopen series", async () => {
    const x = await setup();
    const made = await as(x.g).post("/api/gestore/recurring-events").send({ kind: "busy", fieldId: x.f1.id, ...SAT });
    const ids = (await calendar(x.g, x.f1.id, "2037-06-01", "2037-06-30")).body.externalEvents.map((e: { id: string }) => e.id) as string[];
    expect(made.status).toBe(201);
    expect(ids).toHaveLength(4);
    const o = await setup();
    expect((await as(o.g).delete(`/api/gestore/external-events/${ids[1]}?series=from`)).status).toBe(403);
    const single = await as(x.g).delete(`/api/gestore/external-events/${ids[0]}`);
    expect(single.status).toBe(200);
    expect(single.body.released).toBeUndefined();
    const from = await as(x.g).delete(`/api/gestore/external-events/${ids[2]}?open=1&series=from`);
    expect(from.status).toBe(200);
    expect(from.body).toMatchObject({ status: "applied", released: 2, openedSlots: expect.any(Number) });
    expect((await calendar(x.g, x.f1.id, "2037-06-01", "2037-06-30")).body.externalEvents.map((e: { id: string }) => e.id)).toEqual([ids[1]]);

    const c = await as(x.g).post("/api/gestore/recurring-events").send({ kind: "closed", scope: "structure", fieldId: x.f1.id, ...SAT });
    expect(c.status).toBe(201);
    const day = dayRange("2037-06-13", TIMES)!;
    const re = await as(x.g).post("/api/gestore/closures/reopen").send({ structureId: x.s.id, ranges: [{ from: day.from.toISOString(), to: day.to.toISOString() }], series: "from", seriesId: c.body.seriesId });
    expect(re.status).toBe(200);
    expect(re.body).toEqual({ status: "applied", released: 3 });
    const left = (await calendar(x.g, x.f2.id, "2037-06-01", "2037-06-30")).body.externalEvents;
    expect(left).toHaveLength(1);
    expect(left[0].seriesId).toBe(c.body.seriesId);
  });
});
