import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema, search, slot, bookingsOf } from "./helpers";
import { buildList, haversineKm, type CatalogField } from "../../src/domain/catalog";
import { setDomainConfig } from "../../src/domain/config";
import { cancelSearch, createSearch, getActiveSearch, previewSearch } from "../../src/domain";

describe("catalog filters (pure)", () => {
  const mk = (id: string, over: Partial<CatalogField> = {}): CatalogField => ({
    fieldId: id,
    structureId: `s-${id}`,
    fieldName: id,
    structureName: `S ${id}`,
    footballType: 5,
    environment: "outdoor",
    priceCents: 8000,
    lat: 45,
    lng: 9,
    ...over,
  });

  it("keeps the global relative order and hides, never reorders (UC29: A,B,C,D -> C,D)", () => {
    const cat = [mk("A", { lat: 46 }), mk("B"), mk("C"), mk("D")];
    const list = buildList(cat, ["A", "B", "C", "D"], ["B"], { radiusKm: 10, location: { lat: 45, lng: 9 } });
    expect(list.map((f) => f.fieldId)).toEqual(["C", "D"]);
    expect(list[0]!.rank).toBe(1);
  });

  it("filters by environment, football type and max price; unranked fields follow the ranked ones", () => {
    const cat = [
      mk("A", { environment: "indoor" }),
      mk("B", { footballType: 7 }),
      mk("C", { priceCents: 12000 }),
      mk("D"),
      mk("E"),
    ];
    const list = buildList(cat, ["D"], [], {
      radiusKm: 48,
      environment: "outdoor",
      footballType: 5,
      maxPriceCents: 10000,
    });
    expect(list.map((f) => f.fieldId)).toEqual(["D", "E"]);
  });

  it("radius is applied with haversine; structures without coordinates leave distance-filtered lists", () => {
    const cat = [mk("near", { lat: 45.05 }), mk("far", { lat: 45.3 }), mk("nogeo", { lat: null, lng: null })];
    const here = { lat: 45, lng: 9 };
    expect(haversineKm(here, { lat: 45.05, lng: 9 })).toBeGreaterThan(5);
    expect(haversineKm(here, { lat: 45.05, lng: 9 })).toBeLessThan(6);
    expect(buildList(cat, [], [], { radiusKm: 10, location: here }).map((f) => f.fieldId)).toEqual(["near"]);
    expect(buildList(cat, [], [], { radiusKm: 48, location: here }).map((f) => f.fieldId).sort()).toEqual(["far", "near"]);
    expect(buildList(cat, [], [], { radiusKm: 10, location: null }).map((f) => f.fieldId).sort()).toEqual(["far", "near", "nogeo"]);
  });
});

describe.skipIf(!hasDb)("search lifecycle", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => resetConfig());
  afterAll(async () => {
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  it("previewSearch returns the inherited mode and the filtered list with the effective first choice", async () => {
    const w = world();
    const s = await w.structure();
    const a = await w.field(s.id, { name: `A-${w.tag}`, env: "indoor" });
    const b = await w.field(s.id, { name: `B-${w.tag}` });
    const c = await w.field(s.id, { name: `C-${w.tag}` });
    const p = await w.player({ order: [a.id, b.id, c.id], auto: true });
    const prev = await previewSearch(p.id, { startAt: slot(0), environment: "outdoor" });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.mode).toBe("auto");
    expect(prev.list.map((f) => f.fieldId)).toEqual([b.id, c.id]);
    expect(prev.effectiveFirstChoiceFieldId).toBe(b.id);
    expect(prev.recapEditable).toBe(true);
    expect(prev.verification).toEqual({ ok: true, missing: [] });
    expect(prev.endAt.getTime() - prev.startAt.getTime()).toBe(90 * 60_000);
  });

  it("one active search per player: the second returns active_search_exists with the existing id", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const first = await search(p.id, slot(1));
    const second = await createSearch(p.id, { startAt: slot(2) });
    expect(second).toEqual({ ok: false, error: "active_search_exists", searchId: first.id });
    expect((await getActiveSearch(p.id))?.id).toBe(first.id);

    // concurrent creation: only one wins, the other gets the typed error
    const q = await w.player({ order: [f.id] });
    const [r1, r2] = await Promise.all([
      createSearch(q.id, { startAt: slot(3) }),
      createSearch(q.id, { startAt: slot(4) }),
    ]);
    expect([r1.ok, r2.ok].sort()).toEqual([false, true]);

    await cancelSearch(p.id, first.id);
    expect((await createSearch(p.id, { startAt: slot(2) })).ok).toBe(true);
  });

  it("verification gate: email + phone + identity are required to send a search", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], verified: false });
    const r = await createSearch(p.id, { startAt: slot(5) });
    expect(r).toEqual({ ok: false, error: "verification_required", missing: ["email", "phone", "identity"] });
    await db.update(schema.users).set({ emailVerifiedAt: new Date() }).where(eq(schema.users.id, p.id));
    const r2 = await createSearch(p.id, { startAt: slot(5) });
    expect(r2).toEqual({ ok: false, error: "verification_required", missing: ["phone", "identity"] });
  });

  it("rejects past starts and empty lists with typed errors", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    expect(await createSearch(p.id, { startAt: new Date(Date.now() - 3600_000) })).toEqual({ ok: false, error: "start_in_past" });
    expect(await createSearch(p.id, { startAt: "nope" })).toEqual({ ok: false, error: "invalid_start" });
    const lonely = await w.player({ order: [], at: { lat: w.lat + 10, lng: w.lng } });
    expect(await createSearch(lonely.id, { startAt: slot(6) })).toEqual({ ok: false, error: "no_eligible_fields" });
  });

  it("FEATURE_SEARCH_RECAP=true: overrides apply to this search only; saveAsDefault is the only way to change the profile", async () => {
    const w = world();
    const s = await w.structure();
    const f1 = await w.field(s.id, { name: `A-${w.tag}` });
    const f2 = await w.field(s.id, { name: `B-${w.tag}` });
    const p = await w.player({ order: [f1.id, f2.id], auto: false });
    const sr = await search(p.id, slot(7), { mode: "auto", orderedFieldIds: [f2.id, f1.id] });
    expect(sr.mode).toBe("auto");
    expect(sr.effectiveFirstChoiceFieldId).toBe(f2.id);
    let [prefs] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect(prefs!.automaticBookingDefault).toBe(false);
    expect(prefs!.orderedFieldIds).toEqual([f1.id, f2.id]);
    await cancelSearch(p.id, sr.id);

    await search(p.id, slot(8), { mode: "auto", orderedFieldIds: [f2.id, f1.id] }, { saveAsDefault: true });
    [prefs] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect(prefs!.automaticBookingDefault).toBe(true);
    expect(prefs!.orderedFieldIds).toEqual([f2.id, f1.id]);
  });

  it("FEATURE_SEARCH_RECAP=false: the recap is read-only, overrides are ignored and the snapshot equals the profile", async () => {
    setDomainConfig({ featureSearchRecap: false });
    const w = world();
    const s = await w.structure();
    const f1 = await w.field(s.id, { name: `A-${w.tag}` });
    const f2 = await w.field(s.id, { name: `B-${w.tag}` });
    const p = await w.player({ order: [f1.id, f2.id], excluded: [], auto: false });
    const prev = await previewSearch(p.id, { startAt: slot(9) }, { mode: "auto", orderedFieldIds: [f2.id], excludedFieldIds: [f1.id] });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.recapEditable).toBe(false);
    expect(prev.mode).toBe("manual");
    expect(prev.list.map((f) => f.fieldId)).toEqual([f1.id, f2.id]);

    const sr = await search(p.id, slot(9), { mode: "auto", orderedFieldIds: [f2.id], excludedFieldIds: [f1.id] }, { saveAsDefault: true });
    expect(sr.mode).toBe("manual");
    expect(sr.options.map((o) => o.fieldId)).toEqual([f1.id, f2.id]);
    const [prefs] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect(prefs!.automaticBookingDefault).toBe(false);
    expect(prefs!.orderedFieldIds).toEqual([f1.id, f2.id]);
  });

  it("the snapshot is immutable: changing the profile after sending does not touch it", async () => {
    const w = world();
    const s = await w.structure();
    const f1 = await w.field(s.id, { name: `A-${w.tag}`, priceCents: 9000 });
    const f2 = await w.field(s.id, { name: `B-${w.tag}` });
    const p = await w.player({ order: [f1.id, f2.id], auto: false, maxPriceCents: 10000 });
    const sr = await search(p.id, slot(10));
    const [before] = await db.select().from(schema.searches).where(eq(schema.searches.id, sr.id));

    await db
      .update(schema.playerPrefs)
      .set({ orderedFieldIds: [f2.id, f1.id], excludedFieldIds: [f1.id], automaticBookingDefault: true, maxPriceCents: 5000 })
      .where(eq(schema.playerPrefs.userId, p.id));
    await db.update(schema.fields).set({ price90Cents: 99999 }).where(eq(schema.fields.id, f1.id));

    const [after] = await db.select().from(schema.searches).where(eq(schema.searches.id, sr.id));
    expect(after!.snapshot).toEqual(before!.snapshot);
    expect(after!.mode).toBe("manual");
    expect(after!.effectiveFirstChoiceFieldId).toBe(f1.id);
    const opts = await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, sr.id));
    expect(opts.find((o) => o.fieldId === f1.id)!.priceCents).toBe(9000);
    expect(await bookingsOf(f1.id)).toHaveLength(0);
  });
});
