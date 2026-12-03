/**
 * Trello #103 fase 2: API «Segna aperto». Le rotte /delegations restano (nomi invariati), ora aprono gli slot; con `overwrite` e il
 * codice dell'anteprima annullano le prenotazioni coperte.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { World, bookingOfSearch, delegate, migrateOnce, plus, search, slot } from "../domain/helpers";
import { as, closeDb } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

async function booked(day: number) {
  const s = await w.structure();
  const f = await w.field(s.id);
  const start = slot(day, 20);
  await delegate(s, f.id, start);
  const p = await w.player({ order: [f.id], auto: true });
  const b = (await bookingOfSearch((await search(p.id, start)).id))!;
  return { s, f, p, b, start, g: s.gestoreId, day: start.toISOString().slice(0, 10) };
}
const target = (x: Awaited<ReturnType<typeof booked>>, extra: object = {}) => ({ kind: "single", fieldId: x.f.id, startAt: x.start.toISOString(), ...extra });
const stateOf = async (x: Awaited<ReturnType<typeof booked>>) =>
  (await as(x.g).get(`/api/gestore/calendar?fieldId=${x.f.id}&from=${x.day}&to=${x.day}`)).body.slots.find((s: { startAt: string }) => s.startAt === x.start.toISOString()).state;

describe("API: segna aperto", () => {
  it("anteprima con overwrite: prenotazioni e codice; senza il codice 409 preview_required e niente cambia", async () => {
    const x = await booked(300);
    const pv = await as(x.g).post("/api/gestore/delegations/preview").send(target(x, { overwrite: true }));
    expect(pv.status).toBe(200);
    expect(pv.body).toMatchObject({ included: 1, bookings: 1, previewToken: expect.any(String) });
    const no = await as(x.g).post("/api/gestore/delegations").send(target(x, { overwrite: true }));
    expect([no.status, no.body.error]).toEqual([409, "preview_required"]);
    expect((await as(x.p.id).get("/api/bookings")).body.bookings.find((b: { id: string }) => b.id === x.b.id).status).toBe("BOOKED");
  });

  it("con il codice: 201, prenotazione annullata, risposta ripetuta con la stessa chiave, chiave con altro corpo key_reused", async () => {
    const x = await booked(301);
    const pv = await as(x.g).post("/api/gestore/delegations/preview").send(target(x, { overwrite: true }));
    const key = randomUUID();
    const body = target(x, { overwrite: true, previewToken: pv.body.previewToken });
    const ok = await as(x.g).post("/api/gestore/delegations").set("Idempotency-Key", key).send(body);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ status: "applied", cancelledBookingIds: [x.b.id] });
    const again = await as(x.g).post("/api/gestore/delegations").set("Idempotency-Key", key).send(body);
    expect(again.status).toBe(201);
    expect(again.body.status).toBe("duplicate");
    const other = await as(x.g).post("/api/gestore/delegations").set("Idempotency-Key", key).send(target(x, { overwrite: true, startAt: plus(x.start, 90).toISOString(), previewToken: pv.body.previewToken }));
    expect([other.status, other.body.error]).toEqual([409, "key_reused"]);
    expect(await stateOf(x)).toBe("VERIFIED_FREE");
  });

  it("un altro gestore non apre; il passato e' respinto", async () => {
    const x = await booked(302);
    const y = await booked(303);
    expect((await as(y.g).post("/api/gestore/delegations").send(target(x))).status).toBe(403);
    const past = await as(x.g).post("/api/gestore/delegations").send(target(x, { startAt: plus(new Date(), -86400_000 * 3).toISOString() }));
    expect(past.status).toBeGreaterThanOrEqual(400);
  });

  it("DELETE ?open=1 su un'occupazione la lascia aperta; senza, torna «Da verificare»", async () => {
    const x = await booked(304);
    const ev = async () => (await as(x.g).post("/api/gestore/external-events").send({ fieldId: x.f.id, from: plus(x.start, 90).toISOString(), to: plus(x.start, 180).toISOString() })).body.eventId as string;
    const nextState = async () => {
      const n = plus(x.start, 90).toISOString();
      return (await as(x.g).get(`/api/gestore/calendar?fieldId=${x.f.id}&from=${x.day}&to=${x.day}`)).body.slots.find((s: { startAt: string }) => s.startAt === n).state;
    };
    expect((await as(x.g).delete(`/api/gestore/external-events/${await ev()}?open=1`)).status).toBe(200);
    expect(await nextState()).toBe("VERIFIED_FREE");
    expect((await as(x.g).delete(`/api/gestore/external-events/${await ev()}`)).status).toBe(200);
    expect(await nextState()).toBe("UNKNOWN");
  });
});
