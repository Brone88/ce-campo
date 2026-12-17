import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, closeDb, db, hasDb, migrateOnce, resetConfig, schema, search, slot, bookingsOf } from "./helpers";
import { buildStructureList, haversineKm, type CatalogField } from "../../src/domain/catalog";
import { cancelSearch, createSearch, getActiveSearch, previewSearch } from "../../src/domain";
import { groupLegs } from "../../src/domain/search";

describe("catalog filters (pure)", () => {
  // fields of the same structure share the id prefix: "A1", "A2" belong to structure "A"
  const mk = (id: string, over: Partial<CatalogField> = {}): CatalogField => ({
    fieldId: id,
    structureId: id.slice(0, 1),
    fieldName: id,
    structureName: `S ${id.slice(0, 1)}`,
    footballType: 5,
    environment: "outdoor",
    priceCents: 8000,
    lat: 45,
    lng: 9,
    openingTime: "14:00",
    closingTime: "23:00",
    timezone: "Europe/Rome",
    ...over,
  });
  const ids = (l: ReturnType<typeof buildStructureList>) => l.map((s) => s.structureId);

  it("keeps the structure relative order and hides, never reorders (UC29: A,B,C,D -> C,D)", () => {
    const cat = [mk("A1", { lat: 46 }), mk("B1"), mk("C1"), mk("D1")];
    const list = buildStructureList(cat, ["A", "B", "C", "D"], ["B"], { radiusKm: 10, location: { lat: 45, lng: 9 } });
    expect(ids(list)).toEqual(["C", "D"]);
    expect(list[0]!.rank).toBe(1);
  });

  it("one entry per structure: its fields, price range and environments", () => {
    const cat = [mk("A1", { priceCents: 9000 }), mk("A2", { priceCents: 7000, environment: "indoor" }), mk("B1")];
    const list = buildStructureList(cat, [], [], { radiusKm: 48, footballType: 5 });
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ structureId: "A", fieldIds: ["A1", "A2"], minPriceCents: 7000, maxPriceCents: 9000, environments: ["indoor", "outdoor"], rank: 1 });
    expect(list[1]).toMatchObject({ structureId: "B", fieldIds: ["B1"], minPriceCents: 8000, maxPriceCents: 8000, rank: 2 });
  });

  it("filters by environment, football type and max price per field; unranked structures follow the ranked ones by name", () => {
    const cat = [
      mk("A1", { environment: "indoor" }),
      mk("B1", { footballType: 7 }),
      mk("C1", { priceCents: 12000 }),
      mk("D1"),
      mk("E1"),
      mk("F1"),
      mk("F2", { priceCents: 12000 }),
    ];
    const list = buildStructureList(cat, ["E"], [], {
      radiusKm: 48,
      environment: "outdoor",
      footballType: 5,
      maxPriceCents: 10000,
    });
    expect(ids(list)).toEqual(["E", "D", "F"]);
    // F2 is over budget: the structure stays with the field that fits
    expect(list[2]!.fieldIds).toEqual(["F1"]);
  });

  it("radius is applied with haversine; structures without coordinates leave distance-filtered lists", () => {
    const cat = [mk("n1", { lat: 45.05 }), mk("f1", { lat: 45.3 }), mk("g1", { lat: null, lng: null })];
    const here = { lat: 45, lng: 9 };
    expect(haversineKm(here, { lat: 45.05, lng: 9 })).toBeGreaterThan(5);
    expect(haversineKm(here, { lat: 45.05, lng: 9 })).toBeLessThan(6);
    expect(ids(buildStructureList(cat, [], [], { radiusKm: 10, location: here }))).toEqual(["n"]);
    expect(ids(buildStructureList(cat, [], [], { radiusKm: 48, location: here })).sort()).toEqual(["f", "n"]);
    expect(ids(buildStructureList(cat, [], [], { radiusKm: 10, location: null })).sort()).toEqual(["f", "g", "n"]);
  });

  it("rifiutato dal giocatore: unavailable con declinedAt diventa declined nella vista, solo se nessun'altra gamba è viva", () => {
    const mk = (state: string, declinedAt: Date | null) =>
      ({ state, declinedAt, rank: 1, structureId: "x", structureName: "x", priceCents: 1, footballType: 5, id: state + String(declinedAt), fieldId: state, fieldName: state, startAt: new Date(), endAt: new Date() }) as never;
    const d = new Date();
    expect(groupLegs([mk("unavailable", d), mk("unavailable", d)])[0]!.state).toBe("declined");
    expect(groupLegs([mk("unavailable", null), mk("unavailable", null)])[0]!.state).toBe("unavailable");
    expect(groupLegs([mk("available", null), mk("unavailable", d)])[0]!.state).toBe("available");
    // un campo già perso o occupato da fuori non copre il rifiuto del giocatore
    expect(groupLegs([mk("lost", null), mk("unavailable", d)])[0]!.state).toBe("declined");
    expect(groupLegs([mk("external", null), mk("unavailable", d)])[0]!.state).toBe("declined");
    expect(groupLegs([mk("lost", null), mk("external", null)])[0]!.state).toBe("lost");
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
    const sa = await w.structure();
    const sb = await w.structure();
    const sc = await w.structure();
    const a = await w.field(sa.id, { env: "indoor" });
    const b = await w.field(sb.id);
    const b2 = await w.field(sb.id);
    const c = await w.field(sc.id);
    const p = await w.player({ order: [sa.id, sb.id, sc.id], auto: true });
    const prev = await previewSearch(p.id, { startAt: slot(0), footballType: 5, environment: "outdoor" });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.mode).toBe("auto");
    expect(prev.list.map((st) => st.structureId)).toEqual([sb.id, sc.id]);
    expect(prev.list[0]!.fieldIds.sort()).toEqual([b.id, b2.id].sort());
    expect(prev.effectiveFirstChoiceStructureId).toBe(sb.id);
    void a;
    void c;
    expect(prev.verification).toEqual({ ok: true, missing: [] });
    expect(prev.endAt.getTime() - prev.startAt.getTime()).toBe(90 * 60_000);
  });

  it("previewSearch ignores the legacy player_prefs.environment: the environment comes from the request only (D33)", async () => {
    const w = world();
    const sa = await w.structure();
    const sb = await w.structure();
    await w.field(sa.id, { env: "indoor" });
    await w.field(sb.id, { env: "outdoor" });
    const p = await w.player({ order: [sa.id, sb.id], environment: "indoor" });
    const prev = await previewSearch(p.id, { startAt: slot(0), footballType: 5 });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.criteria.environment).toBeNull();
    expect(prev.list.map((st) => st.structureId)).toEqual([sa.id, sb.id]);
  });

  it("previewSearch candidates: the profile-excluded structures appear with included:false, the filters still apply, fullOrder is complete; the profile is untouched (Trello #77)", async () => {
    const w = world();
    const sa = await w.structure();
    const sb = await w.structure();
    const sc = await w.structure();
    const sd = await w.structure(); // too far
    const se = await w.structure(); // only format 7
    await w.field(sa.id);
    await w.field(sb.id, { priceCents: 5000 });
    await w.field(sb.id, { priceCents: 9000 });
    await w.field(sc.id, { priceCents: 20000 }); // over the budget
    await w.field(sd.id);
    await w.field(se.id, { type: 7 });
    await db.update(schema.structures).set({ lat: w.lat + 1 }).where(eq(schema.structures.id, sd.id));
    const p = await w.player({ order: [sb.id, sa.id, sc.id, sd.id, se.id] });
    await db.update(schema.playerPrefs).set({ excludedStructureIds: [sb.id] }).where(eq(schema.playerPrefs.userId, p.id));
    const [before] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    const prev = await previewSearch(p.id, { startAt: slot(0), footballType: 5, maxPriceCents: 10000 });
    if ("error" in prev) throw new Error(prev.error);
    // the plan list is unchanged: B is excluded by the profile
    expect(prev.list.map((st) => st.structureId)).toEqual([sa.id]);
    // candidates: same filters (format, price, radius), B kept and flagged, in preference order
    expect(prev.candidates.map((c) => [c.structureId, c.included])).toEqual([
      [sb.id, false],
      [sa.id, true],
    ]);
    const cb = prev.candidates[0]!;
    expect(cb).toMatchObject({ structureName: sb.name, minPriceCents: 5000, maxPriceCents: 9000, distanceKm: expect.any(Number) });
    expect(cb.fieldIds).toHaveLength(2);
    expect(cb).not.toHaveProperty("rank");
    expect(cb).not.toHaveProperty("fields");
    expect(cb).toHaveProperty("photoUrl");
    // fullOrder: every structure of the catalog, ranked first, then by name
    expect(prev.fullOrder.filter((id) => [sa, sb, sc, sd, se].some((s) => s.id === id)).slice(0, 5)).toEqual([sb.id, sa.id, sc.id, sd.id, se.id]);
    expect(new Set(prev.fullOrder).size).toBe(prev.fullOrder.length);
    // the format of the search is the filter: a draft for 7 sees only E
    const seven = await previewSearch(p.id, { startAt: slot(0), footballType: 7 });
    if ("error" in seven) throw new Error(seven.error);
    expect(seven.candidates.map((c) => c.structureId)).toEqual([se.id]);
    // an override that excludes more does not remove candidates, only flags them
    const ov = await previewSearch(p.id, { startAt: slot(0), footballType: 5, maxPriceCents: 10000 }, { excludedStructureIds: [sa.id] });
    if ("error" in ov) throw new Error(ov.error);
    expect(ov.candidates.map((c) => [c.structureId, c.included])).toEqual([
      [sb.id, true],
      [sa.id, false],
    ]);
    const [after] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect([after!.orderedStructureIds, after!.excludedStructureIds]).toEqual([before!.orderedStructureIds, before!.excludedStructureIds]);
  });

  it("the format is required: neither the draft nor the preferences give one", async () => {
    const w = world();
    const s = await w.structure();
    await w.field(s.id);
    const p = await w.player({ order: [s.id], footballType: null });
    expect(await previewSearch(p.id, { startAt: slot(0) })).toEqual({ error: "football_type_required" });
    expect(await createSearch(p.id, { startAt: slot(0) })).toEqual({ ok: false, error: "football_type_required" });
    // the profile's format is enough
    await db.update(schema.playerPrefs).set({ footballType: 5 }).where(eq(schema.playerPrefs.userId, p.id));
    expect((await createSearch(p.id, { startAt: slot(0) })).ok).toBe(true);
  });

  it("a search is grouped by structure: one leg per field sharing the rank, one row per structure, first choice = structure", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const s3 = await w.structure();
    const a1 = await w.field(s1.id, { priceCents: 7000 });
    const a2 = await w.field(s1.id, { priceCents: 9000 });
    const b1 = await w.field(s2.id);
    await w.field(s3.id, { type: 7 }); // another format: never listed
    const p = await w.player({ order: [s2.id, s1.id] });
    const sr = await search(p.id, slot(11), undefined);
    expect(sr.effectiveFirstChoiceStructureId).toBe(s2.id);
    expect(sr.legs).toHaveLength(3);
    expect(sr.legs.filter((l) => l.structureId === s1.id).map((l) => l.rank)).toEqual([2, 2]);
    expect(sr.options.map((o) => o.structureId)).toEqual([s2.id, s1.id]);
    const g1 = sr.options.find((o) => o.structureId === s1.id)!;
    expect(g1).toMatchObject({ rank: 2, fieldCount: 2, optionId: null, fieldId: null, fieldName: null, priceCents: null, priceMinCents: 7000, priceMaxCents: 9000, footballType: 5 });
    expect(["pending", "available"]).toContain(g1.state);
    const snap = sr.snapshot as { version: number; orderedStructures: Array<{ structureId: string; fieldIds: string[] }> };
    expect(snap.version).toBe(2);
    expect(snap.orderedStructures.map((x) => x.structureId)).toEqual([s2.id, s1.id]);
    expect(snap.orderedStructures[1]!.fieldIds.sort()).toEqual([a1.id, a2.id].sort());
    void b1;
    const [row] = await db.select().from(schema.searches).where(eq(schema.searches.id, sr.id));
    expect(row!.effectiveFirstChoiceStructureId).toBe(s2.id);
  });

  it("excluded structures are not searched; the aggregate state follows booked > available > pending > lost > external > unavailable", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    await w.field(s1.id);
    await w.field(s2.id);
    const p = await w.player({ order: [s1.id, s2.id], excluded: [s1.id] });
    const sr = await search(p.id, slot(12), undefined);
    expect(sr.options.map((o) => o.structureId)).toEqual([s2.id]);
    const mk = (state: string) => ({ state, rank: 1, structureId: "x", structureName: "x", priceCents: 1, footballType: 5, id: state, fieldId: state, fieldName: state, startAt: new Date(), endAt: new Date() }) as never;
    for (const [states, want] of [
      [["unavailable", "lost", "pending"], "pending"],
      [["unavailable", "external"], "external"],
      [["lost", "external", "unavailable"], "lost"],
      [["pending", "available", "lost"], "available"],
      [["booked", "available"], "booked"],
      [["unavailable", "unavailable"], "unavailable"],
    ] as const) {
      expect(groupLegs(states.map(mk))[0]!.state).toBe(want);
    }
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
    // l'inizio e' alle :00 o alle :30 (Trello #123)
    expect(await createSearch(p.id, { startAt: slot(6, 20, 15) })).toEqual({ ok: false, error: "start_not_aligned" });
    expect(await previewSearch(p.id, { startAt: slot(6, 20, 45), footballType: 5 })).toEqual({ error: "start_not_aligned" });
    expect(await previewSearch(p.id, { startAt: slot(6, 20, 30), footballType: 5 })).not.toHaveProperty("error");
    const lonely = await w.player({ order: [], at: { lat: w.lat + 10, lng: w.lng } });
    expect(await createSearch(lonely.id, { startAt: slot(6) })).toEqual({ ok: false, error: "no_eligible_fields" });
  });

  it("overrides apply to this search only and never change the profile", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    await w.field(s1.id);
    await w.field(s2.id);
    const p = await w.player({ order: [s1.id, s2.id], auto: false });
    const prev = await previewSearch(p.id, { startAt: slot(7) }, { mode: "auto", orderedStructureIds: [s2.id, s1.id] });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.mode).toBe("auto");
    expect(prev.list.map((st) => st.structureId)).toEqual([s2.id, s1.id]);
    const sr = await search(p.id, slot(7), { mode: "auto", orderedStructureIds: [s2.id, s1.id], excludedStructureIds: [] });
    expect(sr.mode).toBe("auto");
    expect(sr.effectiveFirstChoiceStructureId).toBe(s2.id);
    const [prefs] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect(prefs!.automaticBookingDefault).toBe(false);
    expect(prefs!.orderedStructureIds).toEqual([s1.id, s2.id]);
  });

  it("a structure profile is the base of the plan; explicit overrides win; personal prefs stay untouched (Trello #100)", async () => {
    const { createProfile } = await import("../../src/domain/profiles");
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const s3 = await w.structure();
    for (const s of [s1, s2, s3]) await w.field(s.id);
    const p = await w.player({ order: [s1.id, s2.id, s3.id] });
    const other = await w.player({ order: [s1.id] });
    const profile = await createProfile(p.id, { name: "Giovedì", orderedStructureIds: [s3.id, s2.id], excludedStructureIds: [s1.id] });
    const [before] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));

    const prev = await previewSearch(p.id, { startAt: slot(7) }, { profileId: profile.id });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.profile).toEqual({ id: profile.id, name: "Giovedì" });
    expect(prev.list.map((st) => st.structureId)).toEqual([s3.id, s2.id]);
    expect(prev.excludedStructureIds).toEqual([s1.id]);

    // without a profile: personal preferences, profile null
    const plain = await previewSearch(p.id, { startAt: slot(7) });
    if ("error" in plain) throw new Error(plain.error);
    expect(plain.profile).toBeNull();
    expect(plain.list.map((st) => st.structureId)).toEqual([s1.id, s2.id, s3.id]);

    // explicit arrays win over the profile
    const ov = await previewSearch(p.id, { startAt: slot(7) }, { profileId: profile.id, orderedStructureIds: [s2.id, s1.id], excludedStructureIds: [] });
    if ("error" in ov) throw new Error(ov.error);
    expect(ov.list.map((st) => st.structureId)).toEqual([s2.id, s1.id, s3.id]);
    expect(ov.profile?.id).toBe(profile.id);

    // another player's profile does not resolve
    const foreign = await previewSearch(other.id, { startAt: slot(7) }, { profileId: profile.id });
    expect(foreign).toEqual({ error: "unknown_profile" });
    expect(await createSearch(other.id, { startAt: slot(7) }, { profileId: profile.id }, { channel: "pwa" })).toMatchObject({ ok: false, error: "unknown_profile" });

    const sr = await search(p.id, slot(7), { profileId: profile.id });
    expect(sr.effectiveFirstChoiceStructureId).toBe(s3.id);
    expect((sr.snapshot as { profile: unknown; version: number }).profile).toEqual({ id: profile.id, name: "Giovedì" });
    expect((sr.snapshot as { version: number }).version).toBe(2);

    const [after] = await db.select().from(schema.playerPrefs).where(eq(schema.playerPrefs.userId, p.id));
    expect([after!.orderedStructureIds, after!.excludedStructureIds]).toEqual([before!.orderedStructureIds, before!.excludedStructureIds]);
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
      .set({ orderedStructureIds: [s.id], excludedStructureIds: [s.id], automaticBookingDefault: true, maxPriceCents: 5000 })
      .where(eq(schema.playerPrefs.userId, p.id));
    await db.update(schema.fields).set({ price90Cents: 99999 }).where(eq(schema.fields.id, f1.id));

    const [after] = await db.select().from(schema.searches).where(eq(schema.searches.id, sr.id));
    expect(after!.snapshot).toEqual(before!.snapshot);
    expect(after!.mode).toBe("manual");
    expect(after!.effectiveFirstChoiceStructureId).toBe(s.id);
    const opts = await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, sr.id));
    expect(opts.find((o) => o.fieldId === f1.id)!.priceCents).toBe(9000);
    expect(await bookingsOf(f1.id)).toHaveLength(0);
  });
});
