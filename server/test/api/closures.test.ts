/** Chiusura di tutta la struttura via API (Trello #82, D39): proprietà, anteprima, idempotenza, riapertura, flag del calendario. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dayRange } from "../../src/domain";
import { bookedSlot, migrateOnce, slot } from "../domain/helpers";
import { World, as, closeDb } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const times = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
const range = (day: number) => {
  const r = dayRange(`2037-07-${String(day).padStart(2, "0")}`, times)!;
  return { from: r.from.toISOString(), to: r.to.toISOString() };
};

async function setup() {
  const s = await w.structure();
  const f1 = await w.field(s.id);
  const f2 = await w.field(s.id);
  return { s, f1, f2 };
}

describe("/api/gestore/closures", () => {
  it("403 su un'altra struttura, per chiusura, anteprima e riapertura", async () => {
    const x = await setup();
    const other = await setup();
    const body = { structureId: x.s.id, ranges: [range(3)] };
    expect((await as(other.s.gestoreId).post("/api/gestore/closures").send(body)).status).toBe(403);
    expect((await as(other.s.gestoreId).post("/api/gestore/closures/preview").send(body)).status).toBe(403);
    expect((await as(other.s.gestoreId).post("/api/gestore/closures/reopen").send({ structureId: x.s.id, ranges: [range(3)] })).status).toBe(403);
  });

  it("un intervallo tutto fuori dall'orario di gioco (23:30-02:00): 422 invalid_interval su chiusura, anteprima e riapertura", async () => {
    const x = await setup();
    const day = range(6);
    const night = { from: new Date(Date.parse(day.to) + 30 * 60_000).toISOString(), to: new Date(Date.parse(day.to) + 180 * 60_000).toISOString() };
    const morning = { from: new Date(Date.parse(day.from) - 5 * 3_600_000).toISOString(), to: new Date(Date.parse(day.from) - 2 * 3_600_000).toISOString() };
    for (const path of ["", "/preview", "/reopen"]) {
      const m = await as(x.s.gestoreId).post(`/api/gestore/closures${path}`).send({ structureId: x.s.id, ranges: [morning] });
      expect(m.status).toBe(422);
      expect(m.body.error).toBe("invalid_interval");
      const r = await as(x.s.gestoreId).post(`/api/gestore/closures${path}`).send({ structureId: x.s.id, ranges: [night] });
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("invalid_interval");
    }
  });

  it("validazione: 422 su intervallo invertito, sovrapposti fusi, 400 su corpo errato, nessun massimo", async () => {
    const x = await setup();
    const a = range(4);
    const bad = await as(x.s.gestoreId).post("/api/gestore/closures").send({ structureId: x.s.id, ranges: [{ from: a.to, to: a.from }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe("invalid_interval");
    expect((await as(x.s.gestoreId).post("/api/gestore/closures").send({ structureId: x.s.id, ranges: [a, a] })).status).toBe(201);
    const empty = await as(x.s.gestoreId).post("/api/gestore/closures").send({ structureId: x.s.id, ranges: [] });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("invalid_request");
    expect((await as(x.s.gestoreId).post("/api/gestore/closures").send({ structureId: x.s.id, ranges: Array.from({ length: 40 }, (_, i) => range(10 + (i % 15))) })).status).toBe(201);
    expect((await as(x.s.gestoreId).post("/api/gestore/closures/reopen").send({ structureId: x.s.id, ranges: [] })).status).toBe(400);
    // nessun campo attivo: 422 no_fields
    const bare = await w.structure();
    const none = await as(bare.gestoreId).post("/api/gestore/closures").send({ structureId: bare.id, ranges: [a] });
    expect(none.status).toBe(422);
    expect(none.body.error).toBe("no_fields");
    const noPrev = await as(bare.gestoreId).post("/api/gestore/closures/preview").send({ structureId: bare.id, ranges: [a] });
    expect(noPrev.status).toBe(422);
    expect(noPrev.body.error).toBe("no_fields");
  });

  it("anteprima, chiusura con Idempotency-Key, calendario con i flag, riapertura", async () => {
    const x = await setup();
    const g = x.s.gestoreId;
    const key = `k-${randomUUID()}`;
    const body = { structureId: x.s.id, ranges: [range(10), range(11)], note: "Ferie" };

    const prev = await as(g).post("/api/gestore/closures/preview").send(body);
    expect(prev.status).toBe(200);
    expect(prev.body).toEqual({ bookings: [], previewToken: expect.stringMatching(/^[0-9a-f]{64}$/) });

    // senza prenotazioni da annullare la chiusura non vuole il token (app vecchie)
    const first = await as(g).post("/api/gestore/closures").set("Idempotency-Key", key).send(body);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ status: "applied", conflictBookingIds: [] });
    const again = await as(g).post("/api/gestore/closures").set("Idempotency-Key", key).send(body);
    expect(again.status).toBe(201);
    expect(again.body.status).toBe("duplicate");

    const cal = await as(g).get(`/api/gestore/calendar?structureId=${x.s.id}&fieldId=${x.f1.id}&from=2037-07-10&to=2037-07-11`);
    expect(cal.status).toBe(200);
    expect(cal.body.externalEvents).toHaveLength(1); // due giorni interi consecutivi: un solo evento
    for (const e of cal.body.externalEvents) expect(e).toMatchObject({ kind: "closed", note: "Ferie", structureWide: true, wholeDay: true });

    // un evento di un solo campo: non vale per tutta la struttura
    const one = await as(g).post("/api/gestore/external-events").send({ fieldId: x.f1.id, from: new Date(Date.parse(range(12).from) + 3600_000).toISOString(), to: new Date(Date.parse(range(12).from) + 7200_000).toISOString(), kind: "closed" });
    expect(one.status).toBe(201);
    const cal2 = await as(g).get(`/api/gestore/calendar?structureId=${x.s.id}&fieldId=${x.f1.id}&from=2037-07-12&to=2037-07-12`);
    expect(cal2.body.externalEvents.map((e: { structureWide: boolean; wholeDay: boolean }) => [e.structureWide, e.wholeDay])).toEqual([[false, false]]);

    const re = await as(g).post("/api/gestore/closures/reopen").send({ structureId: x.s.id, ranges: [range(10)] });
    expect(re.status).toBe(200);
    expect(re.body).toEqual({ status: "applied" });
    const calAfter = await as(g).get(`/api/gestore/calendar?structureId=${x.s.id}&fieldId=${x.f2.id}&from=2037-07-10&to=2037-07-11`);
    expect(calAfter.body.externalEvents).toHaveLength(1);
    // niente da riaprire: 200 duplicate, non piu 404
    const missing = await as(g).post("/api/gestore/closures/reopen").send({ structureId: x.s.id, ranges: [range(10)] });
    expect(missing.status).toBe(200);
    expect(missing.body).toEqual({ status: "duplicate" });
  });

  it("con una prenotazione: senza token 409 preview_required, token sbagliato 409 preview_changed, token giusto 201 con la prenotazione", async () => {
    const x = await setup();
    const g = x.s.gestoreId;
    const b = await bookedSlot(w, x.s, x.f1, slot(20, 20));
    const day = dayRange("2037-06-21", times)!;
    const body = { structureId: x.s.id, ranges: [{ from: day.from.toISOString(), to: day.to.toISOString() }] };
    const prev = await as(g).post("/api/gestore/closures/preview").send(body);
    expect(prev.body.bookings.map((y: { id: string }) => y.id)).toEqual([b.b.id]);
    // la forma delle prenotazioni dell'anteprima non cambia
    expect(Object.keys(prev.body.bookings[0]).sort()).toEqual(["code", "endAt", "fieldName", "id", "startAt"]);
    const none = await as(g).post("/api/gestore/closures").send(body);
    expect(none.status).toBe(409);
    expect(none.body).toEqual({ error: "preview_required" });
    const wrong = await as(g).post("/api/gestore/closures").send({ ...body, previewToken: "0".repeat(64) });
    expect(wrong.status).toBe(409);
    expect(wrong.body).toEqual({ error: "preview_changed" });
    const ok = await as(g).post("/api/gestore/closures").send({ ...body, previewToken: prev.body.previewToken });
    expect(ok.status).toBe(201);
    expect(ok.body.conflictBookingIds).toEqual([b.b.id]);
  });

  it("fieldId: anteprima e chiusura di un campo solo; il campo di un'altra struttura è 404; senza fieldId tutti i campi", async () => {
    const x = await setup();
    const other = await setup();
    const g = x.s.gestoreId;
    const b = await bookedSlot(w, x.s, x.f2, slot(26, 20));
    const day = dayRange("2037-06-27", times)!;
    const body = { structureId: x.s.id, ranges: [{ from: day.from.toISOString(), to: day.to.toISOString() }] };
    // il campo senza prenotazioni: anteprima vuota; l'altro elenca la prenotazione
    expect((await as(g).post("/api/gestore/closures/preview").send({ ...body, fieldId: x.f1.id })).body.bookings).toEqual([]);
    const prev = await as(g).post("/api/gestore/closures/preview").send({ ...body, fieldId: x.f2.id });
    expect(prev.body.bookings.map((y: { id: string }) => y.id)).toEqual([b.b.id]);
    const foreignPrev = await as(g).post("/api/gestore/closures/preview").send({ ...body, fieldId: other.f1.id });
    expect(foreignPrev.status).toBe(404);
    expect((await as(g).post("/api/gestore/closures").send({ ...body, fieldId: other.f1.id })).status).toBe(404);
    expect((await as(g).post("/api/gestore/closures").send({ ...body, fieldId: "non-un-uuid" })).status).toBe(400);
    const ok = await as(g).post("/api/gestore/closures").send({ ...body, fieldId: x.f2.id, previewToken: prev.body.previewToken });
    expect(ok.status).toBe(201);
    expect(ok.body.conflictBookingIds).toEqual([b.b.id]);
    const cal1 = await as(g).get(`/api/gestore/calendar?structureId=${x.s.id}&fieldId=${x.f1.id}&from=2037-06-27&to=2037-06-27`);
    expect(cal1.body.externalEvents).toHaveLength(0);
    const cal2 = await as(g).get(`/api/gestore/calendar?structureId=${x.s.id}&fieldId=${x.f2.id}&from=2037-06-27&to=2037-06-27`);
    expect(cal2.body.externalEvents.map((e: { kind: string; structureWide: boolean }) => [e.kind, e.structureWide])).toEqual([["closed", false]]);
    // un client senza fieldId continua a chiudere tutta la struttura
    const old = await as(g).post("/api/gestore/closures").send({ structureId: x.s.id, ranges: [range(28)] });
    expect(old.status).toBe(201);
    const cal3 = await as(g).get(`/api/gestore/calendar?structureId=${x.s.id}&fieldId=${x.f1.id}&from=2037-07-28&to=2037-07-28`);
    expect(cal3.body.externalEvents).toHaveLength(1);
  });

  it("senza prenotazioni e senza token (app vecchia): 201 come prima", async () => {
    const x = await setup();
    const r = await as(x.s.gestoreId).post("/api/gestore/closures").send({ structureId: x.s.id, ranges: [range(25)] });
    expect(r.status).toBe(201);
  });
});
