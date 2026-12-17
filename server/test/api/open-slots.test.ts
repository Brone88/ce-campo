/**
 * Trello #103 fase 2: API «Segna aperto». Le rotte /delegations restano (nomi invariati), ora aprono gli slot; con `overwrite` e il
 * codice dell'anteprima annullano le prenotazioni coperte.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setDomainConfig } from "../../src/domain/config";
import { db, schema } from "../../src/db/client";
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

  it("mezz'ore (Trello #123): una cella sola si apre, un estremo non allineato e' 422 not_half_hour, il calendario porta gli orari veri della prenotazione", async () => {
    const x = await booked(320);
    const t = (m: number) => new Date(x.start.getTime() + m * 60_000).toISOString();
    const bad = await as(x.g).post("/api/gestore/delegations").send({ kind: "multi", slots: [{ fieldId: x.f.id, startAt: t(-120), endAt: t(-100) }] });
    expect([bad.status, bad.body.error]).toEqual([422, "not_half_hour"]);
    const badPrev = await as(x.g).post("/api/gestore/delegations/preview").send({ kind: "multi", slots: [{ fieldId: x.f.id, startAt: t(-135), endAt: t(-120) }] });
    expect([badPrev.status, badPrev.body.error]).toEqual([422, "not_half_hour"]);
    const one = await as(x.g).post("/api/gestore/delegations").send({ kind: "multi", slots: [{ fieldId: x.f.id, startAt: t(-120), endAt: t(-90) }] });
    expect(one.status).toBe(201);
    expect(one.body.preview).toMatchObject({ included: 1, includedMinutes: 30 });
    const cal = (await as(x.g).get(`/api/gestore/calendar?fieldId=${x.f.id}&from=${x.day}&to=${x.day}`)).body;
    const cell = (iso: string) => cal.slots.find((c: { startAt: string }) => c.startAt === iso);
    expect(cell(t(-120))).toMatchObject({ state: "VERIFIED_FREE" });
    expect(cell(t(-90))).toMatchObject({ state: "UNKNOWN" });
    expect(cell(t(0))).toMatchObject({ state: "BOOKED", bookingStartAt: t(0), bookingEndAt: t(90) });
    expect(cell(t(0))).not.toHaveProperty("remnant");
  });
  it("anteprima con overwrite: prenotazioni e codice; senza il codice 409 preview_required e niente cambia", async () => {
    const x = await booked(300);
    const pv = await as(x.g).post("/api/gestore/delegations/preview").send(target(x, { overwrite: true }));
    expect(pv.status).toBe(200);
    expect(pv.body).toMatchObject({ included: 3, bookings: 1, previewToken: expect.any(String) });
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

describe("API: segna aperto, copertura aggiunta in fase 4", () => {
  it("PATCH di un'occupazione accorciata con `open: true` apre gli slot liberati (openedSlots nel corpo); senza, restano «Da verificare»", async () => {
    // griglia 14:00, 15:30, 17:00, 18:30, 20:00, 21:30: l'occupazione 17:00-20:00 (n = -2 .. 0) si accorcia a 17:00-18:30 e libera lo slot delle 18:30
    const run = async (day: number, open: boolean) => {
      const x = await booked(day);
      const at = (n: number) => plus(x.start, n * 90);
      const ev = (await as(x.g).post("/api/gestore/external-events").send({ fieldId: x.f.id, from: at(-2).toISOString(), to: at(0).toISOString() })).body.eventId as string;
      const r = await as(x.g).patch(`/api/gestore/external-events/${ev}`).send({ to: at(-1).toISOString(), ...(open ? { open: true } : {}) });
      expect(r.status).toBe(200);
      const freed = (await as(x.g).get(`/api/gestore/calendar?fieldId=${x.f.id}&from=${x.day}&to=${x.day}`)).body.slots.find((s: { startAt: string }) => s.startAt === at(-1).toISOString());
      return { r, freed };
    };
    const withOpen = await run(305, true);
    expect(withOpen.r.body.openedSlots).toBe(3);
    expect(withOpen.freed.state).toBe("VERIFIED_FREE");
    const without = await run(306, false);
    expect(without.r.body.openedSlots).toBeUndefined();
    expect(without.freed.state).not.toBe("VERIFIED_FREE");
  });

  it("l'anteprima HTTP con overwrite non manda l'elenco delle prenotazioni (bookingList, leftAfterSkip): solo conteggio e codice", async () => {
    const x = await booked(307);
    const pv = await as(x.g).post("/api/gestore/delegations/preview").send(target(x, { overwrite: true }));
    expect(pv.status).toBe(200);
    expect(pv.body).toMatchObject({ bookings: 1, previewToken: expect.any(String) });
    expect(pv.body).not.toHaveProperty("bookingList");
    expect(pv.body).not.toHaveProperty("leftAfterSkip");
  });

  it("il calendario legge «Aperto» (VERIFIED_FREE) anche per una riga DELEGATED_FREE di prima di #103", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(308, 20);
    await db.insert(schema.slotStates).values({ fieldId: f.id, startAt: start, endAt: plus(start, 90), state: "DELEGATED_FREE", source: "delegation" } as never);
    const day = start.toISOString().slice(0, 10);
    const row = (await as(s.gestoreId).get(`/api/gestore/calendar?fieldId=${f.id}&from=${day}&to=${day}`)).body.slots.find((q: { startAt: string }) => q.startAt === start.toISOString());
    expect(row.state).toBe("VERIFIED_FREE");
  });

  it("il giocatore non vede mai l'esito del vecchio orario di uno spostamento proposto dal gestore (lista e dettaglio)", async () => {
    setDomainConfig({ moveRequests: true });
    // (D65) the new start must be inside the opening window (14:00-23:00): +90 min, not +180
    const x = await booked(309);
    const r = await as(x.g).post(`/api/gestore/bookings/${x.b.id}/move-requests`).send({ startAt: plus(x.start, 90).toISOString(), oldSlot: { outcome: "closed", note: "Torneo interno" } });
    expect(r.status).toBe(200);
    const list = JSON.stringify((await as(x.p.id).get("/api/bookings")).body);
    const detail = JSON.stringify((await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body);
    for (const text of [list, detail]) {
      expect(text).toContain("moveRequest");
      expect(text).not.toContain("oldSlot");
      expect(text).not.toContain("Torneo interno");
    }
    const g = JSON.stringify((await as(x.g).get(`/api/gestore/bookings/${x.b.id}`)).body);
    expect(g).toContain("oldSlot");
    setDomainConfig({ moveRequests: false });
  });
});
