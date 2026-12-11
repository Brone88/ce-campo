/** Trello #99 phase 1: a «no» that names another free interval writes it as Disponibile and proposes it to the waiting searches. Scoped by id: the test database is shared. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, plus, bookingOfSearch, checkFor, closeDb, db, gestoreActor, hasDb, insertBooking, migrateOnce, outbox, resetConfig, schema, search, slot, stateOf } from "./helpers";
import { acceptOption, answerCheck, arbitrateSlotTx, declineOption, evaluateGroupTx, recordCheckAlternative } from "../../src/domain";
import { resolveFreeInterval } from "../../src/domain/checkAlternative";
import { domainConfig } from "../../src/domain/config";
import { reopenOptionsInTx } from "../../src/domain/slot-state";
import { runTx } from "../../src/domain/tx";
import { sweepSessionCleanups } from "../../src/agent/cleanup";
import { groupLegs, type SearchLeg } from "../../src/domain/search";

describe.skipIf(!hasDb)("a «no» with another free interval (Trello #99)", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(migrateOnce);
  beforeEach(() => resetConfig());
  afterAll(async () => {
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const t = (day: number, h: number, m = 0) => slot(day, h, m);
  const gest = (s: { gestoreId: string }) => gestoreActor(s.gestoreId);
  const legsOf = (searchId: string) => db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, searchId));
  const slotRows = (fieldId: string) => db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId));
  const offers = (userId: string) => outbox({ kind: "player.option_available", userId });
  const exhausted = (userId: string) => outbox({ kind: "player.search_exhausted", userId });

  /** One structure, fields A and B (5-a-side) and a player waiting for 17:00 on `day`. */
  async function fixture(day: number, opts: { auto?: boolean; first?: boolean } = {}) {
    const w = world();
    const s = await w.structure();
    const a = await w.field(s.id, { name: `A-${w.tag}` });
    const b = await w.field(s.id, { name: `B-${w.tag}` });
    // not first choice: another structure ranks before this one
    const other = opts.first === false ? await w.structure() : undefined;
    const o = other ? await w.field(other.id) : undefined;
    const p = await w.player({ order: o ? [o.id, a.id] : [a.id], auto: opts.auto });
    const start = t(day, 17);
    const sr = await search(p.id, start, other ? { orderedStructureIds: [other.id, s.id] } : undefined);
    const check = (await checkFor(a.id, start))!;
    return { w, s, a, b, p, sr, start, check };
  }

  const free = (fieldIds: string[], day: number, fromH: number, toH: number, toM = 0) => ({ fieldIds, from: t(day, fromH), to: t(day, toH, toM) });

  it("a manual search: the interval becomes Disponibile, one leg at 19:00 is proposed, the search is not exhausted", async () => {
    const x = await fixture(900);
    const r = await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 900, 19, 20, 30), actor: gest(x.s) });
    expect(r.status).toBe("applied");
    expect(r.alternative?.offeredSearchIds).toEqual([x.sr.id]);
    expect(r.alternative?.opened).toEqual([{ fieldId: x.b.id, from: t(900, 19), to: t(900, 20, 30) }]);
    expect((await slotRows(x.b.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +t(900, 19) && +row.endAt === +t(900, 20, 30))).toBe(true);
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(alt[0]).toMatchObject({ fieldId: x.b.id, state: "available", priceCents: 8000, checkId: null });
    expect(+alt[0]!.startAt).toBe(+t(900, 19));
    expect(+alt[0]!.endAt).toBe(+t(900, 20, 30));
    expect(+alt[0]!.alternativeTo!).toBe(+x.start);
    const sent = await offers(x.p.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({ optionId: alt[0]!.id, startAt: t(900, 19).toISOString(), alternativeTo: x.start.toISOString(), notReserved: true });
    expect(await exhausted(x.p.id)).toHaveLength(0);
    const view = await stateOf(x.sr.id);
    expect(view.status).toBe("OPTIONS_AVAILABLE");
    expect(+view.options[0]!.startAt).toBe(+t(900, 19)); // the structure row shows the proposed time
    expect(view.options[0]!.alternativeTo).toEqual(x.start);
    expect(view.options[0]!.fieldCount).toBe(2); // distinct fields of the structure's legs
    expect((await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, x.check.id))).some((e) => e.type === "availability.check.alternative")).toBe(true);
  });

  it("without the interval the same «no» exhausts the search (control)", async () => {
    const x = await fixture(901);
    await answerCheck({ checkId: x.check.id, answer: "no", actor: gest(x.s) });
    expect((await stateOf(x.sr.id)).status).toBe("NO_AVAILABILITY");
    expect(await exhausted(x.p.id)).toHaveLength(1);
    expect(await offers(x.p.id)).toHaveLength(0);
  });

  it.each<[string, { auto?: boolean; first?: boolean }]>([
    ["auto mode (not first choice)", { auto: true, first: false }],
    ["first choice, auto", { auto: true }],
    ["first choice, manual", {}],
  ])("%s: only proposed, never booked", async (_n, opts) => {
    const x = await fixture(902 + (opts.auto ? 1 : 0) + (opts.first === false ? 2 : 0), opts);
    const day = 902 + (opts.auto ? 1 : 0) + (opts.first === false ? 2 : 0);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], day, 19, 20, 30), actor: gest(x.s) });
    expect(await bookingOfSearch(x.sr.id)).toBeUndefined();
    expect((await stateOf(x.sr.id)).status).toBe("OPTIONS_AVAILABLE");
    expect((await legsOf(x.sr.id)).filter((l) => l.state === "available")).toHaveLength(1);
    // even a later arbitration of that very slot does not book it
    expect((await arbitrateSlotTx(x.b.id, t(day, 19), t(day, 20, 30))).committed).toBe(false);
    expect(await bookingOfSearch(x.sr.id)).toBeUndefined();
  });

  it("an interval shorter than the match: calendar only, the search is exhausted as before", async () => {
    const x = await fixture(910);
    const r = await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 910, 19, 20), actor: gest(x.s) });
    expect(r.alternative).toMatchObject({ offeredSearchIds: [] });
    expect((await slotRows(x.b.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +t(910, 19))).toBe(true);
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
    expect((await stateOf(x.sr.id)).status).toBe("NO_AVAILABILITY");
  });

  it("19:00-22:00 free with 17:00 requested: exactly one leg, the nearest start (19:00)", async () => {
    const x = await fixture(911);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 911, 19, 22), actor: gest(x.s) });
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(+alt[0]!.startAt).toBe(+t(911, 19));
    expect(await offers(x.p.id)).toHaveLength(1);
  });

  it("neighbour coverage: field already Disponibile 21:00-22:00 + free 22:00-23:00 offers 21:00-22:30 (nearest to the request)", async () => {
    const x = await fixture(930);
    await db.insert(schema.slotStates).values({ fieldId: x.b.id, startAt: t(930, 21), endAt: t(930, 22), state: "VERIFIED_FREE", source: "manual" } as never);
    const r = await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 930, 22, 23), actor: gest(x.s) });
    expect(r.alternative?.offeredSearchIds).toEqual([x.sr.id]);
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(+alt[0]!.startAt).toBe(+t(930, 21));
    expect(+alt[0]!.endAt).toBe(+t(930, 22, 30));
  });

  it("after commit another search pending at a covered (off-grid) time is arbitrated", async () => {
    const x = await fixture(931);
    const p2 = await x.w.player({ order: [x.b.id] });
    const sr2 = await search(p2.id, t(931, 20));
    // off the :00/:30 grid (the alternative windows never include it): only the after-commit arbitration of the covered range can reach it
    await db.update(schema.searchOptions).set({ startAt: t(931, 19, 15), endAt: t(931, 20, 45) }).where(eq(schema.searchOptions.searchId, sr2.id));
    expect((await legsOf(sr2.id))[0]!.state).toBe("pending");
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 931, 19, 21), actor: gest(x.s) });
    expect((await legsOf(sr2.id)).some((l) => l.state === "available" || l.state === "booked")).toBe(true);
  });

  it("legs at different times in the same format each get their own check and are linked only to the check of their time", async () => {
    const x = await fixture(932);
    // the requested-time check is gone: both the 17:00 legs and a leg at 19:00 need a check, each keyed by its start
    await db.update(schema.availabilityChecks).set({ status: "CANCELLED" }).where(eq(schema.availabilityChecks.id, x.check.id));
    const [lA] = await legsOf(x.sr.id);
    await db
      .insert(schema.searchOptions)
      .values({ searchId: x.sr.id, fieldId: x.b.id, structureId: x.s.id, startAt: t(932, 19), endAt: t(932, 20, 30), rank: lA!.rank, state: "pending", priceCents: lA!.priceCents });
    await evaluateGroupTx(x.sr.id, x.s.id);
    const legs = await legsOf(x.sr.id);
    const late = legs.find((l) => +l.startAt === +t(932, 19))!;
    const early = legs.filter((l) => +l.startAt === +x.start);
    const lateCheck = await checkFor(x.b.id, t(932, 19));
    expect(lateCheck).toBeDefined();
    expect(late.checkId).toBe(lateCheck!.id);
    const earlyCheck = (await checkFor(x.a.id, x.start))!;
    expect(earlyCheck.id).not.toBe(x.check.id);
    expect(earlyCheck.id).not.toBe(lateCheck!.id);
    for (const l of early) expect(l.checkId).toBe(earlyCheck.id);
  });

  it("an alternative leg back to pending with an unknown slot is closed (lost), never asked to the gestore", async () => {
    const x = await fixture(933);
    await db.update(schema.availabilityChecks).set({ status: "CANCELLED" }).where(eq(schema.availabilityChecks.id, x.check.id));
    const [lA] = await legsOf(x.sr.id);
    const [alt] = await db
      .insert(schema.searchOptions)
      .values({ searchId: x.sr.id, fieldId: x.b.id, structureId: x.s.id, startAt: t(933, 19), endAt: t(933, 20, 30), rank: lA!.rank, state: "pending", priceCents: lA!.priceCents, alternativeTo: x.start })
      .returning();
    await evaluateGroupTx(x.sr.id, x.s.id);
    expect((await legsOf(x.sr.id)).find((l) => l.id === alt!.id)).toMatchObject({ state: "lost", checkId: null });
    expect(await checkFor(x.b.id, t(933, 19))).toBeUndefined();
    // the requested time is still asked, with a check of its own
    expect(await checkFor(x.a.id, x.start)).toBeDefined();
  });

  it("a Disponibile row inside the requested slot does not make a window reaching into it bookable: no proposal there, no option_lost, nobody else booked", async () => {
    const x = await fixture(940);
    await db.insert(schema.slotStates).values({ fieldId: x.b.id, startAt: t(940, 18), endAt: t(940, 18, 30), state: "VERIFIED_FREE", source: "manual" } as never);
    const p2 = await x.w.player({ order: [x.b.id], auto: true });
    const sr2 = await search(p2.id, t(940, 18));
    const r = await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: { fieldIds: [x.b.id], from: t(940, 18, 30), to: t(940, 20) }, actor: gest(x.s) });
    expect(r.status).toBe("applied");
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(alt[0]).toMatchObject({ fieldId: x.b.id, state: "available" });
    expect(+alt[0]!.startAt).toBe(+t(940, 18, 30));
    expect(+alt[0]!.endAt).toBe(+t(940, 20));
    expect(await outbox({ kind: "player.option_lost", userId: x.p.id })).toHaveLength(0);
    expect(await bookingOfSearch(sr2.id)).toBeUndefined();
    expect((await legsOf(sr2.id)).some((l) => l.state === "booked" || l.state === "available")).toBe(false);
  });

  it("a field of another format: calendar only, no proposal", async () => {
    const x = await fixture(912);
    const seven = await x.w.field(x.s.id, { type: 7, name: `S7-${x.w.tag}` });
    const r = await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([seven.id], 912, 19, 20, 30), actor: gest(x.s) });
    expect(r.alternative?.offeredSearchIds).toEqual([]);
    expect((await slotRows(seven.id)).some((row) => row.state === "VERIFIED_FREE")).toBe(true);
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
  });

  it("all the fields of the format: one leg, the first by the field order (rank, price, name)", async () => {
    const x = await fixture(913);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id, x.a.id], 913, 19, 20, 30), actor: gest(x.s) });
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(alt[0]!.fieldId).toBe(x.a.id); // same rank and price: name A before B
    expect((await slotRows(x.a.id)).some((row) => row.state === "VERIFIED_FREE")).toBe(true);
    expect((await slotRows(x.b.id)).some((row) => row.state === "VERIFIED_FREE")).toBe(true);
  });

  it("a booking inside the interval stays and the window that touches it is skipped", async () => {
    const x = await fixture(914);
    const bk = await insertBooking(x.w, x.s, x.b.id, t(914, 19));
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 914, 19, 23), actor: gest(x.s) });
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, bk.id)))[0]!.status).toBe("BOOKED");
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(+alt[0]!.startAt).toBeGreaterThanOrEqual(+t(914, 20, 30)); // 19:00-20:30 is taken
  });

  it("partial overlap: only the part outside the free interval is busied", async () => {
    const x = await fixture(915);
    // requested 17:00-18:30 on both fields; B is free from 18:00 to 20:00
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 915, 18, 20), actor: gest(x.s) });
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, x.b.id));
    expect(evs).toHaveLength(1);
    expect(+evs[0]!.startAt).toBe(+t(915, 17));
    expect(+evs[0]!.endAt).toBe(+t(915, 18));
    const evA = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, x.a.id));
    expect(+evA[0]!.endAt).toBe(+t(915, 18, 30));
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(alt[0]!.state).toBe("available");
  });

  it("accepting the proposal books 19:00 on the proposed field", async () => {
    const x = await fixture(916);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 916, 19, 20, 30), actor: gest(x.s) });
    const alt = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
    const r = await acceptOption(x.sr.id, alt.id, { userId: x.p.id });
    expect(r.status).toBe("booked");
    const b = (await bookingOfSearch(x.sr.id))!;
    expect(b.fieldId).toBe(x.b.id);
    expect(+b.startAt).toBe(+t(916, 19));
    expect(+b.endAt).toBe(+t(916, 20, 30));
  });

  it("declining the proposal exhausts the search", async () => {
    const x = await fixture(917);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 917, 19, 20, 30), actor: gest(x.s) });
    const alt = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
    const r = await declineOption(x.sr.id, alt.id, { userId: x.p.id });
    expect(r.status).toBe("declined");
    expect(r.exhausted).toBe(true);
    expect((await stateOf(x.sr.id)).status).toBe("NO_AVAILABILITY");
  });

  it("a replay with the same key adds no second leg and no second offer", async () => {
    const x = await fixture(918);
    const input = { checkId: x.check.id, answer: "no" as const, freeSlot: free([x.b.id], 918, 19, 20, 30), actor: gest(x.s), idempotencyKey: `alt-${x.check.id}` };
    expect((await answerCheck(input)).status).toBe("applied");
    expect((await answerCheck(input)).status).toBe("duplicate");
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(1);
    expect(await offers(x.p.id)).toHaveLength(1);
  });

  it("invalid intervals are refused before the key is used: reversed, off the half hour, foreign field, covering the whole slot", async () => {
    const x = await fixture(919);
    const other = await x.w.structure();
    const of = await x.w.field(other.id);
    const key = `bad-${x.check.id}`;
    const bad = [
      { fieldIds: [x.b.id], from: t(919, 20), to: t(919, 19) },
      { fieldIds: [x.b.id], from: t(919, 19, 10), to: t(919, 20, 30) },
      { fieldIds: [of.id], from: t(919, 19), to: t(919, 20, 30) },
      { fieldIds: [x.b.id], from: t(919, 16, 30), to: t(919, 19) },
      { fieldIds: [], from: t(919, 19), to: t(919, 20, 30) },
    ];
    for (const freeSlot of bad) {
      expect(await answerCheck({ checkId: x.check.id, answer: "no", freeSlot, actor: gest(x.s), idempotencyKey: key })).toMatchObject({ status: "rejected", reason: "invalid_free_interval" });
    }
    expect((await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key)))).toHaveLength(0);
    expect((await checkFor(x.a.id, x.start))!.status).toBe("CHECKING");
  });

  it("late path: the «no» was recorded without the interval, recordCheckAlternative offers it to a search that is still open", async () => {
    const x = await fixture(920);
    // a second structure keeps the search open after the first «no»
    const s2 = await x.w.structure();
    await x.w.field(s2.id);
    const x2 = await (async () => {
      const p = await x.w.player({ order: [x.a.id, (await db.select().from(schema.fields).where(eq(schema.fields.structureId, s2.id)))[0]!.id] });
      const sr = await search(p.id, x.start);
      return { p, sr };
    })();
    await answerCheck({ checkId: x.check.id, answer: "no", actor: gest(x.s) });
    const dup = await answerCheck({ checkId: x.check.id, answer: "no", actor: gest(x.s) });
    expect(dup.status).toBe("duplicate");
    expect((await stateOf(x2.sr.id)).status).toBe("SEARCHING"); // waits for the other structure
    const key = `late-${x.check.id}`;
    const r = await recordCheckAlternative({ checkId: x.check.id, freeSlot: free([x.b.id], 920, 19, 20, 30), actor: gest(x.s), idempotencyKey: key });
    expect(r.status).toBe("applied");
    expect(r.alternative?.offeredSearchIds).toEqual([x2.sr.id]); // the closed search of the first player is not reopened
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
    expect((await stateOf(x.sr.id)).status).toBe("NO_AVAILABILITY");
    expect((await recordCheckAlternative({ checkId: x.check.id, freeSlot: free([x.b.id], 920, 19, 20, 30), actor: gest(x.s), idempotencyKey: key })).status).toBe("duplicate");
    expect((await legsOf(x2.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(1);
  });

  it("late path: a check that is not answered «no» is stale", async () => {
    const x = await fixture(921);
    expect((await recordCheckAlternative({ checkId: x.check.id, freeSlot: free([x.b.id], 921, 19, 20, 30), actor: gest(x.s) })).status).toBe("stale");
  });

  it("arbitration skips the alternative legs of auto searches (tier 1 and tier 2)", async () => {
    for (const first of [true, false]) {
      const day = first ? 922 : 923;
      const x = await fixture(day, { auto: true, first });
      await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], day, 19, 20, 30), actor: gest(x.s) });
      const alt = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
      expect(alt.state).toBe("available");
      expect((await arbitrateSlotTx(x.b.id, alt.startAt, alt.endAt)).committed).toBe(false);
      expect(await bookingOfSearch(x.sr.id)).toBeUndefined();
    }
  });

  it.each<[string, { auto?: boolean; first?: boolean }, number]>([
    ["auto mode (not first choice)", { auto: true, first: false }, 930],
    ["first choice, auto", { auto: true }, 931],
    ["first choice, manual", {}, 932],
  ])("%s: an alternative leg lost and reopened is offered again (with its alternativeTo), never booked", async (_n, opts, day) => {
    const x = await fixture(day, opts);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], day, 19, 20, 30), actor: gest(x.s) });
    const alt = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
    await db.update(schema.searchOptions).set({ state: "lost" }).where(eq(schema.searchOptions.id, alt.id));
    expect(await runTx((c) => reopenOptionsInTx(c, { fieldId: x.b.id, from: alt.startAt, to: alt.endAt }))).toEqual([alt.id]);
    expect((await legsOf(x.sr.id)).find((l) => l.id === alt.id)!.state).toBe("pending");
    const r = await arbitrateSlotTx(x.b.id, alt.startAt, alt.endAt);
    expect(r).toMatchObject({ committed: false, offered: 1 });
    expect((await legsOf(x.sr.id)).find((l) => l.id === alt.id)!.state).toBe("available");
    expect(await bookingOfSearch(x.sr.id)).toBeUndefined();
    const sent = await offers(x.p.id);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.payload).toMatchObject({ optionId: alt.id, alternativeTo: x.start.toISOString() });
  });

  it("two searches waiting on the same check are both offered; the first accept wins and the other leg is lost", async () => {
    const x = await fixture(933);
    const p2 = await x.w.player({ order: [x.a.id] });
    const sr2 = await search(p2.id, x.start);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 933, 19, 20, 30), actor: gest(x.s) });
    const alt1 = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
    const alt2 = (await legsOf(sr2.id)).find((l) => l.alternativeTo != null)!;
    expect(alt1.state).toBe("available");
    expect(alt2.state).toBe("available");
    expect(await offers(x.p.id)).toHaveLength(1);
    expect(await offers(p2.id)).toHaveLength(1);
    expect((await acceptOption(x.sr.id, alt1.id, { userId: x.p.id })).status).toBe("booked");
    expect((await legsOf(sr2.id)).find((l) => l.id === alt2.id)!.state).toBe("lost");
    expect((await acceptOption(sr2.id, alt2.id, { userId: p2.id })).status).toBe("not_available");
    expect(await bookingOfSearch(sr2.id)).toBeUndefined();
  });

  it("late path with the search already NO_AVAILABILITY: the calendar is written, nobody is offered", async () => {
    const x = await fixture(934);
    await answerCheck({ checkId: x.check.id, answer: "no", actor: gest(x.s) });
    expect((await stateOf(x.sr.id)).status).toBe("NO_AVAILABILITY");
    const r = await recordCheckAlternative({ checkId: x.check.id, freeSlot: free([x.b.id], 934, 19, 20, 30), actor: gest(x.s) });
    expect(r.status).toBe("applied");
    expect(r.alternative?.offeredSearchIds).toEqual([]);
    expect(r.alternative?.opened).toHaveLength(1);
    expect((await slotRows(x.b.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +t(934, 19))).toBe(true);
    expect(await offers(x.p.id)).toHaveLength(0);
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
  });

  it("a search that declined an alternative at this structure is not offered another one", async () => {
    const x = await fixture(935);
    const s2 = await x.w.structure();
    const f2 = await x.w.field(s2.id);
    const p2 = await x.w.player({ order: [x.a.id, f2.id] }); // the second structure keeps the search open
    const sr2 = await search(p2.id, x.start);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 935, 19, 20, 30), actor: gest(x.s) });
    const alt = (await legsOf(sr2.id)).find((l) => l.alternativeTo != null)!;
    expect((await declineOption(sr2.id, alt.id, { userId: p2.id })).status).toBe("declined");
    expect((await stateOf(sr2.id)).status).toBe("SEARCHING");
    const r = await recordCheckAlternative({ checkId: x.check.id, freeSlot: free([x.b.id], 935, 21, 22, 30), actor: gest(x.s) });
    expect(r.status).toBe("applied");
    expect(r.alternative?.offeredSearchIds).toEqual([]);
    expect((await legsOf(sr2.id)).filter((l) => l.alternativeTo != null)).toHaveLength(1);
  });

  it("accepting an alternative whose time has already started is refused and the leg is lost", async () => {
    const x = await fixture(936);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 936, 19, 20, 30), actor: gest(x.s) });
    const alt = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
    const past = new Date(Date.now() - 3 * 3600_000);
    await db.update(schema.searchOptions).set({ startAt: past, endAt: new Date(+past + 90 * 60_000) }).where(eq(schema.searchOptions.id, alt.id));
    expect(await acceptOption(x.sr.id, alt.id, { userId: x.p.id })).toMatchObject({ status: "not_available", reason: "not_available" });
    expect((await legsOf(x.sr.id)).find((l) => l.id === alt.id)!.state).toBe("lost");
    expect(await bookingOfSearch(x.sr.id)).toBeUndefined();
  });

  it("session cleanup waits for a future alternative, also when it is later than 48 hours after the search, then cleans", async () => {
    const x = await fixture(937);
    await answerCheck({ checkId: x.check.id, answer: "no", freeSlot: free([x.b.id], 940, 19, 20, 30), actor: gest(x.s) });
    const alt = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
    expect(+alt.startAt).toBeGreaterThan(+x.start + 48 * 3600_000);
    const only = { searchIds: [x.sr.id] };
    expect((await sweepSessionCleanups(plus(x.start, 1), only)).cleaned).toBe(0); // the proposal is still ahead
    expect((await sweepSessionCleanups(plus(alt.startAt, 1), only)).cleaned).toBe(1);
  });
});

describe("groupLegs shows the time of the proposed leg", () => {
  const base = { searchId: "s", structureId: "st", structureName: "S", rank: 1, priceCents: 8000, checkId: null, slotVersion: null, declinedAt: null, updatedAt: new Date(), footballType: 5 };
  const leg = (over: Partial<SearchLeg>): SearchLeg => ({ ...base, id: over.fieldId!, fieldId: "f", fieldName: "F", startAt: new Date("2037-06-01T15:00:00Z"), endAt: new Date("2037-06-01T16:30:00Z"), state: "pending", alternativeTo: null, ...over }) as SearchLeg;

  it("takes startAt/endAt/alternativeTo from the available leg, counts distinct fields", () => {
    const req = new Date("2037-06-01T15:00:00Z");
    const [o] = groupLegs([
      leg({ fieldId: "a", state: "unavailable" }),
      leg({ fieldId: "b", state: "unavailable" }),
      leg({ fieldId: "b", state: "available", startAt: new Date("2037-06-01T17:00:00Z"), endAt: new Date("2037-06-01T18:30:00Z"), alternativeTo: req }),
    ]);
    expect(o!.startAt).toEqual(new Date("2037-06-01T17:00:00Z"));
    expect(o!.endAt).toEqual(new Date("2037-06-01T18:30:00Z"));
    expect(o!.alternativeTo).toEqual(req);
    expect(o!.fieldCount).toBe(2);
    expect(o!.optionId).not.toBeNull();
  });

  it("without an assigned leg the card keeps the requested time even when an alternative leg comes first", () => {
    const req = new Date("2037-06-01T15:00:00Z");
    const [o] = groupLegs([
      leg({ fieldId: "a", state: "lost", startAt: new Date("2037-06-01T17:00:00Z"), endAt: new Date("2037-06-01T18:30:00Z"), alternativeTo: req }),
      leg({ fieldId: "b" }),
    ]);
    expect(o!.startAt).toEqual(req);
    expect(o!.alternativeTo).toBeNull();
  });

  it("without an assigned leg it keeps the first leg's time and no alternative", () => {
    const [o] = groupLegs([leg({ fieldId: "a" }), leg({ fieldId: "b" })]);
    expect(o!.startAt).toEqual(new Date("2037-06-01T15:00:00Z"));
    expect(o!.alternativeTo).toBeNull();
    expect(o!.fieldCount).toBe(2);
  });
});

describe("resolveFreeInterval (Trello #126)", () => {
  const tz = domainConfig.timezone;
  const day = (n: number, h: number, m = 0) => slot(n, h, m);
  const now = new Date("2030-01-01T00:00:00Z");
  const chk = (n: number, h: number, m: number, mins = 90) => ({ startAt: day(n, h, m), endAt: new Date(+day(n, h, m) + mins * 60_000) });
  const run = (check: ReturnType<typeof chk>, from: string, to: string, busy?: { from: Date; to: Date }) => resolveFreeInterval({ check, tz, fromText: from, toText: to, busy, now });

  it("same day, padded hours, instants in the structure timezone", () => {
    const r = run(chk(5, 17, 0), "19:00", "20:30");
    expect(r).toMatchObject({ ok: true, fromText: "19:00", toText: "20:30" });
    expect(r.ok && +r.from).toBe(+day(5, 19));
    expect(r.ok && +r.to).toBe(+day(5, 20, 30));
    expect(run(chk(5, 17, 0), "9:00", "10:00")).toMatchObject({ ok: true, fromText: "09:00" });
  });

  it("midnight: «00:00» ends at the end of the day, the interval can cross it", () => {
    const r = run(chk(5, 21, 0), "22:30", "00:00");
    expect(r.ok && +r.to).toBe(+day(6, 0));
    const c = run(chk(5, 21, 0), "23:00", "01:00");
    expect(c.ok && +c.to).toBe(+day(6, 1));
  });

  it("a check crossing midnight: the early hours are the day after; a check after midnight: the evening is the day before", () => {
    // 23:00 - 00:30 on day 5: «00:30 - 02:00» is on day 6
    const after = run(chk(5, 23, 0), "00:30", "02:00");
    expect(after.ok && +after.from).toBe(+day(6, 0, 30));
    // 00:30 - 02:00 on day 6: «22:00 - 23:30» is the evening of day 5
    const before = run(chk(6, 0, 30), "22:00", "23:30");
    expect(before.ok && +before.from).toBe(+day(5, 22));
  });

  it("codes: unclear, past, half_hour, overlaps_busy, covers_slot", () => {
    const c = chk(5, 17, 0);
    expect(run(c, "7pm", "20:00")).toEqual({ ok: false, code: "unclear" });
    expect(run(c, "19:00", "19:00")).toEqual({ ok: false, code: "unclear" });
    expect(resolveFreeInterval({ check: c, tz, fromText: "19:00", toText: "20:00", now: day(5, 21) })).toEqual({ ok: false, code: "past" });
    expect(run(c, "19:10", "20:00")).toEqual({ ok: false, code: "half_hour" });
    expect(run(c, "18:00", "19:30", { from: c.startAt, to: c.endAt })).toEqual({ ok: false, code: "overlaps_busy" });
    expect(run(c, "16:30", "19:00")).toEqual({ ok: false, code: "covers_slot" });
    expect(run(c, "17:00", "18:30")).toEqual({ ok: false, code: "covers_slot" });
    expect(run(c, "17:00", "18:00")).toMatchObject({ ok: true });
  });
});
