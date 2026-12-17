/** Trello #129 (D58): API della tab «Calendario» del giocatore e interruttore del gestore. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateOnce } from "../domain/helpers";
import { World, as, closeDb } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

describe("/api/player/structures", () => {
  it("ordine: scelte dal giocatore, poi per nome, poi le escluse in fondo; solo strutture con campi del formato", async () => {
    const a = await w.structure();
    const b = await w.structure();
    const c = await w.structure();
    const d = await w.structure();
    const noFormat = await w.structure();
    for (const s of [a, b, c, d]) await w.field(s.id);
    await w.field(noFormat.id, { type: 8 });
    const p = await w.player({ order: [c.id], excluded: [a.id] });
    const res = await as(p.id).get("/api/player/structures?footballType=5");
    expect(res.status).toBe(200);
    const ids: string[] = res.body.structures.map((s: { id: string }) => s.id);
    const mine = ids.filter((id) => [a, b, c, d, noFormat].some((s) => s.id === id));
    expect(mine).toEqual([c.id, b.id, d.id, a.id]); // b e d per nome (S2 < S4), poi l'esclusa
    expect(res.body.structures[0]).toEqual({ id: expect.any(String), name: expect.any(String), calendarVisible: true });
    expect((await as(p.id).get("/api/player/structures")).status).toBe(400);
    expect((await request401()).status).toBe(401);
  });
});

const request401 = async () => (await import("supertest")).default((await import("./helpers")).app).get("/api/player/structures?footballType=5");

describe("/api/player/structures/:id/calendar", () => {
  it("400 se la settimana non e' un lunedi'; 404 se la struttura non c'e'; spento: visible false", async () => {
    const s = await w.structure();
    await w.field(s.id);
    const p = await w.player();
    const g = as(s.gestoreId);
    expect((await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5&week=2037-06-02`)).status).toBe(400);
    expect((await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5&week=2037-02-30`)).status).toBe(400);
    expect((await as(p.id).get(`/api/player/structures/00000000-0000-4000-8000-000000000000/calendar?footballType=5`)).status).toBe(404);
    const ok = await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5&week=2037-06-01`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ visible: true, week: "2037-06-01", openingTime: "14:00", closingTime: "23:00" });
    expect((await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5`)).body.visible).toBe(true);
    // D67: firstAvailable=true da solo; con la settimana o con un altro valore e' un errore
    expect((await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5&firstAvailable=true`)).body.visible).toBe(true);
    expect((await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5&firstAvailable=true&week=2037-06-01`)).status).toBe(400);
    expect((await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5&firstAvailable=1`)).status).toBe(400);

    // il gestore spegne il calendario
    expect((await g.get(`/api/gestore/structure?structureId=${s.id}`)).body.structure.playerCalendarVisible).toBe(true);
    const put = await g.put(`/api/gestore/structure?structureId=${s.id}`).send({ playerCalendarVisible: false });
    expect(put.status).toBe(200);
    expect(put.body.structure.playerCalendarVisible).toBe(false);
    expect((await as(p.id).get(`/api/player/structures/${s.id}/calendar?footballType=5&week=2037-06-01`)).body).toEqual({ visible: false });
    const list = await as(p.id).get("/api/player/structures?footballType=5");
    expect(list.body.structures.find((x: { id: string }) => x.id === s.id).calendarVisible).toBe(false);
    // ricerca su quella struttura: 403 calendar_hidden (anteprima e creazione)
    const body = { startAt: "2037-06-10T18:00:00.000Z", footballType: 5, structureId: s.id };
    for (const path of ["/api/searches/preview", "/api/searches"]) {
      const r = await as(p.id).post(path).send(body);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe("calendar_hidden");
    }
    expect((await g.put(`/api/gestore/structure?structureId=${s.id}`).send({ playerCalendarVisible: true })).body.structure.playerCalendarVisible).toBe(true);
    // orario non dichiarato libero (D67): 409 not_available, anteprima e creazione
    for (const path of ["/api/searches/preview", "/api/searches"]) {
      const r = await as(p.id).post(path).send(body);
      expect(r.status).toBe(409);
      expect(r.body.error).toBe("not_available");
    }
  });
});
