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

  it("orario da verificare: chiede al gestore", async () => {
    const x = await setup();
    const p = await w.player({ radiusKm: 1, at: { lat: 0, lng: 0 } });
    const r = await createSearch(p.id, { startAt: START, structureId: x.s.id });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.search.options).toHaveLength(1);
    expect(r.search.options[0]!.state).toBe("pending");
    expect(await checkFor(x.f.id, START)).toBeDefined();
    expect(await checkFor(x.of.id, START)).toBeUndefined();
  });

  it("anteprima: solo la struttura scelta, anche esclusa dalle preferenze e senza coordinate", async () => {
    const x = await setup();
    await db.update(schema.structures).set({ lat: null, lng: null }).where(eq(schema.structures.id, x.s.id));
    const p = await w.player({ excluded: [x.f.id], order: [x.of.id] });
    const pv = await previewSearch(p.id, { startAt: START, structureId: x.s.id });
    if ("error" in pv) throw new Error(pv.error);
    expect(pv.list.map((s) => s.structureId)).toEqual([x.s.id]);
    expect(pv.candidates.map((s) => s.structureId)).toEqual([x.s.id]);
    expect(pv.effectiveFirstChoiceStructureId).toBe(x.s.id);
  });

  it("orari di apertura (#146): ricerca singola fuori finestra = outside_hours; l'inizio dentro con la fine oltre la chiusura va bene", async () => {
    const x = await setup();
    const p = await w.player({ radiusKm: 1, at: { lat: 0, lng: 0 } });
    expect(await createSearch(p.id, { startAt: slot(3, 23), structureId: x.s.id })).toEqual({ ok: false, error: "outside_hours" });
    expect(await previewSearch(p.id, { startAt: slot(3, 13, 30), structureId: x.s.id })).toEqual({ error: "outside_hours" });
    const r = await createSearch(p.id, { startAt: slot(3, 22, 30), structureId: x.s.id });
    expect(r.ok).toBe(true);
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
