/**
 * Trello #104, phase 1: `check.updated` (one event per state change), the clock and the «no» guards inside answerCheck.
 * Scoped by id: the test database is shared between files.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { World, bookingOfSearch, checkFor, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, plus, resetConfig, schema, search, slot } from "./helpers";
import { answerCheck, recordExternalEvent, sweepDueFallbacks } from "../../src/domain";
import { settleYesPool } from "../../src/domain/answer";
import * as slots from "../../src/domain/slots";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { lockField } from "../../src/domain/tx";
import { moveCheckSlot } from "./check-fixtures";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!hasDb)("check.updated and the safe answers (Trello #104 phase 1)", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  const events: RealtimeEvent[] = [];
  let off: () => void;
  beforeAll(async () => {
    await migrateOnce();
    off = bus.subscribe((e) => events.push(e));
  });
  beforeEach(() => resetConfig());
  afterAll(async () => {
    off();
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const updatesOf = (checkId: string) => events.filter((e) => e.type === "check.updated" && e.checkId === checkId);
  const stateOf = async (checkId: string) => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId)))[0]!;

  /** One structure with two fields of the same format; a player without caps wants both. */
  async function twoFields(w: World) {
    const s = await w.structure();
    const a = await w.field(s.id, { name: `A-${w.tag}` });
    const b = await w.field(s.id, { name: `B-${w.tag}` });
    return { s, a, b };
  }
  const gest = (s: { gestoreId: string }) => gestoreActor(s.gestoreId);

  /**
   * A field lock held by another transaction. `release()` is idempotent; `track()` registers an answer that waits on it
   * (a handler is attached at once, so a rejection can never be unhandled); `cleanup()` (call it in `finally`) releases
   * first, then waits for every tracked answer and for the holder, ignoring their errors: the test reports its own failure.
   */
  async function holdFieldLock(fieldId: string) {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let locked!: () => void;
    const got = new Promise<void>((r) => (locked = r));
    const done = db.transaction(async (tx) => {
      await lockField(tx, fieldId);
      locked();
      await gate;
    });
    done.catch(() => undefined);
    const tracked: Array<Promise<unknown>> = [];
    await got;
    return {
      release: async () => {
        open();
        await done;
      },
      track: <T,>(p: Promise<T>): Promise<T> => {
        p.catch(() => undefined);
        tracked.push(p);
        return p;
      },
      cleanup: async () => {
        open();
        await Promise.allSettled([...tracked, done]);
      },
    };
  }
  /** Waits until `n` sessions are really blocked on the advisory locks of these fields (never a fixed sleep). */
  async function waitBlocked(fieldIds: string | string[], n = 1) {
    const ids = Array.isArray(fieldIds) ? fieldIds : [fieldIds];
    for (let i = 0; i < 400; i++) {
      const r = await db.execute(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and objid::bigint in (${sql.join(
          ids.map((id) => sql`(hashtext(${"field:" + id})::bigint & 4294967295)`),
          sql`, `,
        )})`,
      );
      if ((r.rows[0] as { n: number }).n >= n) return;
      await sleep(25);
    }
    throw new Error("the answers never blocked on the field lock");
  }
  const keyRows = async (key: string) => db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key));

  /* ───────────────────────── A: check.updated ───────────────────────── */

  it("a yes that books: exactly one event with the check's structure; the same answer again adds none", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(300);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) })).status).toBe("applied");
    expect(updatesOf(check.id)).toEqual([{ type: "check.updated", structureId: s.id, checkId: check.id }]);
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) })).status).toBe("duplicate");
    expect(updatesOf(check.id)).toHaveLength(1);
  });

  it("a no: one event; a duplicate and a stale yes add none", async () => {
    const w = world();
    const { s, a } = await twoFields(w);
    const p = await w.player({ order: [a.id] });
    const start = slot(301);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    expect((await answerCheck({ checkId: check.id, answer: "no", actor: gest(s) })).status).toBe("applied");
    expect(updatesOf(check.id)).toHaveLength(1);
    expect((await answerCheck({ checkId: check.id, answer: "no", actor: gest(s) })).status).toBe("duplicate");
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) })).status).toBe("stale");
    expect(updatesOf(check.id)).toHaveLength(1);
  });

  it("a no busies only the visible part of the day (#146): never past the closing time, never into the next day", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const start = slot(302, 22, 30); // 14:00-23:00: the game ends after the closing time
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    expect((await answerCheck({ checkId: check.id, answer: "no", busyFrom: start, busyTo: slot(303, 2), actor: gest(s) })).status).toBe("applied");
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id));
    expect(evs.map((e) => [e.startAt, e.endAt])).toEqual([[start, slot(302, 23)]]);
    const [row] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id));
    expect([row!.occupiedFrom, row!.occupiedTo]).toEqual([start, slot(302, 23)]);
  });


  it("an old check wholly before the opening is still busied (D65): the clip that misses the checked slot falls back to midnight", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    await search(p.id, slot(304, 15));
    const check = (await checkFor(f.id, slot(304, 15)))!;
    await moveCheckSlot(check.id, slot(304, 12), slot(304, 13, 30)); // before the 14:00 opening, like a check created under older hours
    expect((await answerCheck({ checkId: check.id, answer: "no", busyFrom: slot(304, 12), busyTo: slot(304, 18), actor: gest(s) })).status).toBe("applied");
    const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id));
    expect(evs.map((e) => [e.startAt, e.endAt])).toEqual([[slot(304, 12), slot(304, 18)]]);
  });


  it("a yes with the field still to choose: one event now, one more when the field is chosen, none for a repeated yes", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(302);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const r = await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) });
    expect(r.status).toBe("applied");
    expect(r.needsField).toBeDefined();
    expect(updatesOf(check.id)).toHaveLength(1);
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) })).status).toBe("duplicate");
    expect(updatesOf(check.id)).toHaveLength(1);
    expect((await stateOf(check.id)).status).toBe("CHECKING");
    expect((await answerCheck({ checkId: check.id, answer: "yes", fieldId: a.id, actor: gest(s) })).status).toBe("applied");
    expect(updatesOf(check.id)).toHaveLength(2);
  });

  it("a dropped candidate (the check stays open) emits one event (Trello #103)", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(303);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await recordExternalEvent({ structureId: s.id, fieldId: b.id, from: start, to: plus(start, 90), actor: gest(s) });
    expect((await stateOf(check.id)).status).toBe("CHECKING");
    expect(updatesOf(check.id)).toHaveLength(1);
  });

  it("a check cancelled because nobody waits for it: the dropped candidate and the cancellation each emit one", async () => {
    const w = world();
    const s = await w.structure();
    const a = await w.field(s.id, { name: `A-${w.tag}`, priceCents: 7000 });
    await w.field(s.id, { name: `B-${w.tag}`, env: "indoor", priceCents: 9000 });
    const p = await w.player({ order: [s.id], maxPriceCents: 8000, auto: true });
    const start = slot(304);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await delegate(s, a.id, start);
    expect((await stateOf(check.id)).status).toBe("CANCELLED");
    expect(updatesOf(check.id)).toEqual(Array(2).fill({ type: "check.updated", structureId: s.id, checkId: check.id }));
  });

  it("a booking at ANOTHER structure cancels this one's check: the event carries the check's own structure", async () => {
    const w = world();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const s2 = await w.structure();
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f2.id, f1.id], auto: true, radiusKm: 48 });
    const start = slot(305);
    await search(p.id, start);
    const c1 = (await checkFor(f1.id, start))!;
    await delegate(s2, f2.id, start); // the first choice is free: booked there, the other structure's leg closes
    expect((await stateOf(c1.id)).status).toBe("CANCELLED");
    expect(updatesOf(c1.id)).toEqual([{ type: "check.updated", structureId: s1.id, checkId: c1.id }]);
  });

  it("expiry: one event", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    await db.insert(schema.callWindows).values({ structureId: s.id, dayOfWeek: 1, startMinute: 540, endMinute: 1140, enabled: false });
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(306);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) });
    const before = updatesOf(check.id).length;
    await db.update(schema.availabilityChecks).set({ yesAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(eq(schema.availabilityChecks.id, check.id));
    await sweepDueFallbacks(new Date());
    expect((await stateOf(check.id)).status).toBe("EXPIRED");
    expect(updatesOf(check.id)).toHaveLength(before + 1);
    await sweepDueFallbacks(new Date());
    expect(updatesOf(check.id)).toHaveLength(before + 1);
    expect(b.id).toBeTruthy();
  });

  it("an external event that drops the wanted pool to one resolves the yes: one more event", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id], auto: true });
    const start = slot(307);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) });
    expect(updatesOf(check.id)).toHaveLength(1);
    await recordExternalEvent({ structureId: s.id, fieldId: b.id, from: start, to: plus(start, 90), actor: gest(s) });
    expect((await stateOf(check.id)).status).toBe("ANSWERED");
    // il «sì», il campo che esce e la risoluzione
    expect(updatesOf(check.id)).toHaveLength(3);
  });

  it("an answer that fails AFTER its event was pushed rolls back: no event, check still CHECKING, key not used", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(308);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    const key = `c308-${check.id}`;
    // resolveYes pushes check.updated and only then writes the slot: make that write fail once (not a retryable pg error)
    const spy = vi.spyOn(slots, "upsertSlot").mockImplementationOnce(async () => {
      throw new Error("boom after the event");
    });
    try {
      await expect(answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: key })).rejects.toThrow("boom after the event");
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    expect(updatesOf(check.id)).toHaveLength(0);
    expect(await stateOf(check.id)).toMatchObject({ status: "CHECKING", yesAt: null, answer: null });
    expect(await keyRows(key)).toHaveLength(0);
    // and the same answer then goes through, with exactly one event
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: key })).status).toBe("applied");
    expect(updatesOf(check.id)).toHaveLength(1);
  });

  /* ───────────────────────── C: the slot already started ───────────────────────── */

  /** The slot of a check starts `ms` from now. */
  const startIn = async (checkId: string, ms: number) => {
    const at = new Date(Date.now() + ms);
    await moveCheckSlot(checkId, at);
    return at;
  };
  /** Waits (real clock) until `at` is over. Used while an answer is blocked on a lock. */
  const waitUntilPast = async (at: Date) => {
    while (Date.now() <= at.getTime() + 50) await sleep(25);
  };
  const RACE_MS = 5000;

  /** A check on a single field whose slot starts `ms` from now. */
  async function startingSoon(day: number, ms: number, opts: { auto?: boolean } = {}) {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: opts.auto ?? true });
    const start = slot(day);
    const sr = await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    const startAt = new Date(Date.now() + ms);
    await moveCheckSlot(check.id, startAt); // coherent: the candidate stays live, so a refusal is about the clock only
    return { s, f, p, sr, check, startAt };
  }

  it("the slot starts WHILE the answer waits for the field lock: stale, nothing written, key not used, no event", async () => {
    const x = await startingSoon(310, 3_600_000);
    const key = `c310-${x.check.id}`;
    const startAt = await startIn(x.check.id, RACE_MS);
    const hold = await holdFieldLock(x.f.id);
    try {
      const pending = hold.track(answerCheck({ checkId: x.check.id, answer: "yes", actor: gest(x.s), idempotencyKey: key }));
      await waitBlocked(x.f.id);
      expect(Date.now()).toBeLessThan(startAt.getTime()); // blocked BEFORE the start
      await waitUntilPast(startAt); // the real clock passes the start while the answer is blocked
      await hold.release();
      expect(await pending).toMatchObject({ status: "stale", reason: "slot_started" });
      expect(await stateOf(x.check.id)).toMatchObject({ status: "CHECKING", yesAt: null, answer: null });
      expect(await bookingOfSearch(x.sr.id)).toBeUndefined();
      expect(await keyRows(key)).toHaveLength(0);
      expect(updatesOf(x.check.id)).toHaveLength(0);
    } finally {
      await hold.cleanup();
    }
  });

  it("the same race for a «no»: stale, no external event, key not used", async () => {
    const x = await startingSoon(311, 3_600_000);
    const key = `c311-${x.check.id}`;
    const startAt = await startIn(x.check.id, RACE_MS);
    const hold = await holdFieldLock(x.f.id);
    try {
      const pending = hold.track(answerCheck({ checkId: x.check.id, answer: "no", actor: gest(x.s), idempotencyKey: key }));
      await waitBlocked(x.f.id);
      expect(Date.now()).toBeLessThan(startAt.getTime());
      await waitUntilPast(startAt);
      await hold.release();
      expect(await pending).toMatchObject({ status: "stale", reason: "slot_started" });
      expect((await stateOf(x.check.id)).status).toBe("CHECKING");
      expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, x.f.id))).toHaveLength(0);
      expect(await keyRows(key)).toHaveLength(0);
    } finally {
      await hold.cleanup();
    }
  });

  it("the replay branch (same key, pool shrunk to one field): the slot starts while it waits for the lock, so it is stale", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id], auto: true });
    const start = slot(312);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const key = `c312-${check.id}`;
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: key })).needsField).toBeDefined();
    // the pool shrinks to one (written directly: no automatic settlement runs)
    await db
      .update(schema.availabilityCheckFields)
      .set({ droppedAt: new Date(), droppedReason: "test" })
      .where(and(eq(schema.availabilityCheckFields.checkId, check.id), eq(schema.availabilityCheckFields.fieldId, b.id)));
    // the slot is about to start; the replay waits for the lock and finds it started
    const startAt = await startIn(check.id, RACE_MS);
    const hold = await holdFieldLock(a.id);
    try {
      const pending = hold.track(answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: key }));
      await waitBlocked([a.id, b.id]);
      expect(Date.now()).toBeLessThan(startAt.getTime());
      await waitUntilPast(startAt);
      await hold.release();
      expect(await pending).toMatchObject({ status: "stale", reason: "slot_started" });
      expect((await stateOf(check.id)).status).toBe("CHECKING");
      expect(await bookingOfSearch(sr.id)).toBeUndefined();
    } finally {
      await hold.cleanup();
    }
  });

  it("control: the same replay before the start resolves the yes", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id], auto: true });
    const start = slot(313);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const key = `c313-${check.id}`;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: key });
    await db
      .update(schema.availabilityCheckFields)
      .set({ droppedAt: new Date(), droppedReason: "test" })
      .where(and(eq(schema.availabilityCheckFields.checkId, check.id), eq(schema.availabilityCheckFields.fieldId, b.id)));
    await moveCheckSlot(check.id, new Date(Date.now() + 3_600_000)); // the same moved fixture as the race, start still ahead
    const r = await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: key });
    expect(r.status).toBe("applied");
    expect((await stateOf(check.id)).status).toBe("ANSWERED");
    expect((await bookingOfSearch(sr.id))?.fieldId).toBe(a.id);
  });

  async function settleFixture(day: number) {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id], auto: true });
    const start = slot(day);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) });
    await db
      .update(schema.availabilityCheckFields)
      .set({ droppedAt: new Date(), droppedReason: "test" })
      .where(and(eq(schema.availabilityCheckFields.checkId, check.id), eq(schema.availabilityCheckFields.fieldId, b.id)));
    return { a, check, sr };
  }

  it("settleYesPool does nothing once the slot has started: no booking", async () => {
    const x = await settleFixture(314);
    await moveCheckSlot(x.check.id, new Date(Date.now() - 1000));
    await settleYesPool(x.check.id);
    expect((await stateOf(x.check.id)).status).toBe("CHECKING");
    expect(await bookingOfSearch(x.sr.id)).toBeUndefined();
  });

  it("control: settleYesPool with the same moved fixture and the slot still ahead resolves the yes and books", async () => {
    const x = await settleFixture(319);
    await moveCheckSlot(x.check.id, new Date(Date.now() + 3_600_000));
    await settleYesPool(x.check.id);
    expect((await stateOf(x.check.id)).status).toBe("ANSWERED");
    expect((await bookingOfSearch(x.sr.id))?.fieldId).toBe(x.a.id);
  });

  it("controls: with the moved fixture and the start ahead, a yes books and a no creates the external event", async () => {
    const y = await startingSoon(340, 3_600_000);
    expect((await answerCheck({ checkId: y.check.id, answer: "yes", actor: gest(y.s) })).status).toBe("applied");
    expect(await bookingOfSearch(y.sr.id)).toBeDefined();
    const n = await startingSoon(341, 3_600_000);
    expect((await answerCheck({ checkId: n.check.id, answer: "no", actor: gest(n.s) })).status).toBe("applied");
    expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, n.f.id))).toHaveLength(1);
  });

  it("a final answer repeated after the start is still a duplicate; a CHECKING check after the start is stale for every answer", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(315);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: `c315-${check.id}` })).status).toBe("applied");
    // an already final check: the duplicate branch does not look at slot_states, so moving only the row is enough here
    const past = new Date(Date.now() - 1000);
    await db.update(schema.availabilityChecks).set({ startAt: past, endAt: plus(past, 90) }).where(eq(schema.availabilityChecks.id, check.id));
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) })).status).toBe("duplicate");
    expect((await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: `c315-${check.id}` })).status).toBe("duplicate");

    const y = await startingSoon(316, -1000);
    for (const answer of ["yes", "no"] as const) {
      expect(await answerCheck({ checkId: y.check.id, answer, actor: gest(y.s) })).toMatchObject({ status: "stale", reason: "slot_started" });
    }
    expect((await stateOf(y.check.id)).status).toBe("CHECKING");
  });

  /** A check that disappears while an answer waits for the field lock (the branch inside the transaction). */
  async function vanishWhileBlocked(day: number, key: string | undefined, preUsedKey = false) {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const start = slot(day);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    if (preUsedKey && key) await db.insert(schema.idempotencyKeys).values({ key, scope: "answerCheck", expiresAt: plus(new Date(), 60) });
    const hold = await holdFieldLock(f.id);
    try {
      const pending = hold.track(answerCheck({ checkId: check.id, answer: "yes", actor: gest(s), idempotencyKey: key }));
      await waitBlocked(f.id);
      await db.update(schema.searchOptions).set({ checkId: null, slotVersion: null }).where(eq(schema.searchOptions.checkId, check.id));
      await db.delete(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id));
      await hold.release();
      return { result: await pending, check };
    } finally {
      await hold.cleanup();
    }
  }

  it("a check deleted while the answer waits: rejected not_found with a new key (the key is claimed, as before)", async () => {
    const key = `c317-${Math.random().toString(36).slice(2)}`;
    const { result } = await vanishWhileBlocked(317, key);
    expect(result).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(await keyRows(key)).toHaveLength(1);
  });

  it("a check deleted while the answer waits: duplicate with a repeated key", async () => {
    const key = `c318-${Math.random().toString(36).slice(2)}`;
    const { result } = await vanishWhileBlocked(318, key, true);
    expect(result).toEqual({ status: "duplicate" });
  });

  it("an answer to a check that does not exist at all is rejected not_found", async () => {
    const w = world();
    const s = await w.structure();
    expect((await answerCheck({ checkId: "00000000-0000-4000-8000-0000000000aa", answer: "yes", actor: gest(s) })).status).toBe("rejected");
  });

  /* ───────────────────────── C: ifUnanswered ───────────────────────── */

  it("ifUnanswered after a yes pending its field: yes_given, nothing changes, the key is not used up", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(320);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) });
    const before = await stateOf(check.id);
    const key = `c320-${check.id}`;
    expect(await answerCheck({ checkId: check.id, answer: "no", ifUnanswered: true, actor: gest(s), idempotencyKey: key })).toMatchObject({ status: "stale", reason: "yes_given" });
    expect(await stateOf(check.id)).toEqual(before);
    expect(await keyRows(key)).toHaveLength(0);
    expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id))).toHaveLength(0);
    expect(updatesOf(check.id)).toHaveLength(1);
    // the same key still works for a deliberate retraction (flag omitted)
    expect((await answerCheck({ checkId: check.id, answer: "no", actor: gest(s), idempotencyKey: key })).status).toBe("applied");
    expect(await stateOf(check.id)).toMatchObject({ status: "ANSWERED", answer: "no" });
  });

  it("ifUnanswered without a yes is applied; omitted it retracts a yes as today; it has no effect on a yes", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const p2 = await w.player({ order: [a.id, b.id] });
    const start = slot(321);
    await search(p.id, start);
    const c1 = (await checkFor(a.id, start))!;
    expect((await answerCheck({ checkId: c1.id, answer: "no", ifUnanswered: true, actor: gest(s) })).status).toBe("applied");
    const start2 = slot(322);
    await search(p2.id, start2);
    const c2 = (await checkFor(a.id, start2))!;
    await answerCheck({ checkId: c2.id, answer: "yes", actor: gest(s) });
    expect((await answerCheck({ checkId: c2.id, answer: "no", actor: gest(s) })).status).toBe("applied");
    const start3 = slot(323);
    await search((await w.player({ order: [a.id, b.id] })).id, start3);
    const c3 = (await checkFor(a.id, start3))!;
    expect((await answerCheck({ checkId: c3.id, answer: "yes", fieldId: a.id, ifUnanswered: true, actor: gest(s) })).status).toBe("applied");
  });

  it("a «no if unanswered» queued behind a yes never loses it: the yes commits first, the no gets yes_given", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(330);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const lockIds = [a.id, b.id];
    const hold = await holdFieldLock(a.id);
    try {
      const yes = hold.track(answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) }));
      await waitBlocked(lockIds, 1); // the yes is waiting on this test's locks
      const no = hold.track(answerCheck({ checkId: check.id, answer: "no", ifUnanswered: true, actor: gest(s) }));
      await waitBlocked(lockIds, 2); // and now both are
      await hold.release();
      const [yesRes, noRes] = [await yes, await no];
      expect(yesRes.status).toBe("applied");
      expect(yesRes.needsField).toBeDefined();
      expect(noRes).toMatchObject({ status: "stale", reason: "yes_given" });
      const row = await stateOf(check.id);
      expect(row.status).toBe("CHECKING");
      expect(row.yesAt).not.toBeNull();
      expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id))).toHaveLength(0);
    } finally {
      await hold.cleanup();
    }
  });

  it("the other order: a no that commits first closes the check and the yes finds it answered", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(331);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const hold = await holdFieldLock(a.id);
    try {
      const no = hold.track(answerCheck({ checkId: check.id, answer: "no", ifUnanswered: true, actor: gest(s) }));
      await waitBlocked([a.id, b.id], 1);
      const yes = hold.track(answerCheck({ checkId: check.id, answer: "yes", actor: gest(s) }));
      await waitBlocked([a.id, b.id], 2);
      await hold.release();
      expect((await no).status).toBe("applied");
      expect((await yes).status).toBe("stale");
      expect(await stateOf(check.id)).toMatchObject({ status: "ANSWERED", answer: "no" });
    } finally {
      await hold.cleanup();
    }
  });
});
