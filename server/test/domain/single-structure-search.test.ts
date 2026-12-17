/** Trello #129 (D58): ricerca su una sola struttura (tab «Calendario»). */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSearch, previewSearch } from "../../src/domain";
import { World, bookingOfSearch, checkFor, closeDb, db, delegate, migrateOnce, resetConfig, schema, slot } from "./helpers";

const worlds: World[] = [];
let w = new World();
beforeAll(async () => {
  await migrateOnce();
});
beforeEach(() => {
  resetConfig();
  w = new World();
  worlds.push(w);
});
afterAll(async () => {
  for (const x of worlds) await x.cleanup();
  await closeDb();
});

const START = slot(3, 20);
const setup = async () => {
  const s = await w.structure();
  const f = await w.field(s.id, { env: "indoor", priceCents: 20000 });
  const other = await w.structure();
  const of = await w.field(other.id);
  return { s, f, other, of };
};

describe("ricerca su una sola struttura", () => {
  it("orario Disponibile: prenota subito, nessuna domanda al gestore, e le altre strutture non hanno opzioni", async () => {
    const x = await setup();
    await delegate(x.s, x.f.id, START);
    // il giocatore ha raggio 0-ish, ambiente e prezzo che escluderebbero la struttura: non valgono
    const p = await w.player({ auto: true, radiusKm: 1, maxPriceCents: 1000, environment: "outdoor", order: [x.of.id], at: { lat: 0, lng: 0 } });
    const r = await createSearch(p.id, { startAt: START, structureId: x.s.id, environment: "outdoor", maxPriceCents: 1000 });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.search.options.map((o) => o.structureId)).toEqual([x.s.id]);
    expect(r.search.effectiveFirstChoiceStructureId).toBe(x.s.id);
    const b = await bookingOfSearch(r.search.id);
    expect(b?.fieldId).toBe(x.f.id);
    expect(await checkFor(x.f.id, START)).toBeUndefined();
    expect((await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, r.search.id))).every((o) => o.structureId === x.s.id)).toBe(true);
  });

  it("orario non dichiarato libero o occupato: not_available, in creazione e in anteprima (D67)", async () => {
    const x = await setup();
    const p0 = await w.player({ radiusKm: 1, at: { lat: 0, lng: 0 } });
    expect(await createSearch(p0.id, { startAt: START, structureId: x.s.id })).toEqual({ ok: false, error: "not_available" });
    expect(await previewSearch(p0.id, { startAt: START, structureId: x.s.id })).toEqual({ error: "not_available" });
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.f.id, startAt: slot(3, 20), endAt: slot(3, 21), kind: "busy", source: "gestore" });
    expect(await createSearch(p0.id, { startAt: START, structureId: x.s.id })).toEqual({ ok: false, error: "not_available" });
    expect(await previewSearch(p0.id, { startAt: START, structureId: x.s.id })).toEqual({ error: "not_available" });
  });

  it("sostituzione in una chiamata (Trello #149): rifiutata, la ricerca attiva resta; riuscita, la vecchia e' annullata; con un'altra attiva, active_search_exists", async () => {
    const x = await setup();
    const p = await w.player();
    // una ricerca attiva su un orario da verificare (chiede al gestore)
    const old = await createSearch(p.id, { startAt: slot(4, 20) });
    if (!old.ok) throw new Error(JSON.stringify(old));
    const statusOf = async (id: string) => (await db.select({ s: schema.searches.status }).from(schema.searches).where(eq(schema.searches.id, id)))[0]!.s;
    const active = await statusOf(old.search.id);
    expect(["SEARCHING", "OPTIONS_AVAILABLE"]).toContain(active);

    // senza replaceSearchId, o con un id diverso dall'attiva: active_search_exists, niente cambia
    expect(await createSearch(p.id, { startAt: START, structureId: x.s.id })).toEqual({ ok: false, error: "active_search_exists", searchId: old.search.id });
    expect(await createSearch(p.id, { startAt: START, structureId: x.s.id }, undefined, { replaceSearchId: x.of.id })).toEqual({ ok: false, error: "active_search_exists", searchId: old.search.id });

    // orario non disponibile: rifiutata e la vecchia resta attiva
    expect(await createSearch(p.id, { startAt: START, structureId: x.s.id }, undefined, { replaceSearchId: old.search.id })).toEqual({ ok: false, error: "not_available" });
    expect(await statusOf(old.search.id)).toBe(active);

    // orario Disponibile: la vecchia e' annullata e la nuova prenota
    await delegate(x.s, x.f.id, START);
    const r = await createSearch(p.id, { startAt: START, structureId: x.s.id }, undefined, { replaceSearchId: old.search.id });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(await statusOf(old.search.id)).toBe("CANCELLED");
    expect((await bookingOfSearch(r.search.id))?.fieldId).toBe(x.f.id);
  });

  it("anteprima: solo la struttura scelta, anche esclusa dalle preferenze e senza coordinate", async () => {
    const x = await setup();
    await db.update(schema.structures).set({ lat: null, lng: null }).where(eq(schema.structures.id, x.s.id));
    await delegate(x.s, x.f.id, START);
    const p = await w.player({ excluded: [x.f.id], order: [x.of.id] });
    const pv = await previewSearch(p.id, { startAt: START, structureId: x.s.id });
    if ("error" in pv) throw new Error(pv.error);
    expect(pv.list.map((s) => s.structureId)).toEqual([x.s.id]);
    expect(pv.candidates.map((s) => s.structureId)).toEqual([x.s.id]);
    expect(pv.effectiveFirstChoiceStructureId).toBe(x.s.id);
  });

  it("orari di apertura (#146): ricerca singola fuori finestra = outside_hours; l'inizio dentro l'apertura supera il controllo", async () => {
    const x = await setup();
    const p = await w.player({ radiusKm: 1, at: { lat: 0, lng: 0 } });
    expect(await createSearch(p.id, { startAt: slot(3, 23), structureId: x.s.id })).toEqual({ ok: false, error: "outside_hours" });
    expect(await previewSearch(p.id, { startAt: slot(3, 13, 30), structureId: x.s.id })).toEqual({ error: "outside_hours" });
    // 22:30 e' dentro l'apertura (supera outside_hours) ma il calendario non offre inizi oltre chiusura-90': non disponibile (D67)
    expect(await createSearch(p.id, { startAt: slot(3, 22, 30), structureId: x.s.id })).toEqual({ ok: false, error: "not_available" });
    await delegate(x.s, x.f.id, slot(3, 21, 30));
    expect((await createSearch(p.id, { startAt: slot(3, 21, 30), structureId: x.s.id })).ok).toBe(true);
  });

  it("orari di apertura (#146): piu' strutture, quella chiusa a quell'ora esce dalla ricerca e in anteprima e' «Chiuso»", async () => {
    const x = await setup();
    await db.update(schema.structures).set({ closingTime: "21:00" }).where(eq(schema.structures.id, x.other.id));
    const p = await w.player();
    const at = slot(4, 22);
    const pv = await previewSearch(p.id, { startAt: at });
    if ("error" in pv) throw new Error(pv.error);
    expect(pv.list.map((s) => s.structureId)).not.toContain(x.other.id);
    expect(pv.list.map((s) => s.structureId)).toContain(x.s.id);
    const c = pv.candidates.find((s) => s.structureId === x.other.id);
    expect(c).toMatchObject({ availability: "closed", closedReason: null });
    const r = await createSearch(p.id, { startAt: at });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.search.options.map((o) => o.structureId)).not.toContain(x.other.id);
  });

  it("errori: calendario spento, struttura sconosciuta o non attiva, formato senza campi", async () => {
    const x = await setup();
    const p = await w.player();
    await db.update(schema.structures).set({ playerCalendarVisible: false }).where(eq(schema.structures.id, x.s.id));
    expect(await createSearch(p.id, { startAt: START, structureId: x.s.id })).toEqual({ ok: false, error: "calendar_hidden" });
    expect(await previewSearch(p.id, { startAt: START, structureId: x.s.id })).toEqual({ error: "calendar_hidden" });
    expect(await createSearch(p.id, { startAt: START, structureId: "00000000-0000-4000-8000-000000000000" })).toEqual({ ok: false, error: "unknown_structure" });
    const draft = await w.structure({ status: "draft" });
    await w.field(draft.id);
    expect(await createSearch(p.id, { startAt: START, structureId: draft.id })).toEqual({ ok: false, error: "unknown_structure" });
    expect(await createSearch(p.id, { startAt: START, structureId: x.other.id, footballType: 8 })).toEqual({ ok: false, error: "no_eligible_fields" });
    void and;
  });
});
