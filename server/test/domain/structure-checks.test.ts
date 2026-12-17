import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  World,
  answer,
  bookingOfSearch,
  candidatesOf,
  checkFor,
  checksFor,
  closeDb,
  db,
  delegate,
  gestoreActor,
  hasDb,
  migrateOnce,
  optionState,
  outbox,
  plus,
  resetConfig,
  schema,
  search,
  slot,
  stateOf,
} from "./helpers";
import {
  answerCheck,
  cancelSearch,
  declineOption,
  domainCommands,
  evaluateGroupTx,
  recordExternalEvent,
  runCheckFallback,
  setDomainConfig,
  sweepDueFallbacks,
  sweepOrphanLegs,
} from "../../src/domain";
import { cancelChecks } from "../../src/domain/slots";
import { runTx } from "../../src/domain/tx";
import { buildAssistantVariables } from "../../src/channels/voice-variables";

/** A check is per (structure, format, slot): the gestore is asked once and then, if needed, which field. */
describe.skipIf(!hasDb)("checks per structure and format (Trello #47 phase 1)", () => {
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

  const slotRow = async (fieldId: string, start: Date) =>
    (await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, fieldId), eq(schema.slotStates.startAt, start))))[0];
  const live = async (structureId: string, start: Date) =>
    db
      .select()
      .from(schema.availabilityChecks)
      .where(and(eq(schema.availabilityChecks.structureId, structureId), eq(schema.availabilityChecks.startAt, start), eq(schema.availabilityChecks.status, "CHECKING")));

  async function twoFields(w: World) {
    const s = await w.structure();
    // a player "wants" only A with a price cap of 8000 and only B with the indoor filter: preferences are per structure
    const a = await w.field(s.id, { name: `A-${w.tag}`, priceCents: 7000 });
    const b = await w.field(s.id, { name: `B-${w.tag}`, env: "indoor", priceCents: 9000 });
    return { s, a, b };
  }

  it("the call variables name the only live field and stay generic with two (Trello #74)", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const variablesOf = async (start: Date) => {
      const check = (await checkFor(a.id, start))!;
      const [row] = await db
        .insert(schema.notificationsOutbox)
        .values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id, structureName: "S", footballType: 5, startAt: start.toISOString() } })
        .returning();
      return buildAssistantVariables({ structure_name: "S", question: "stale", opening_line: "stale" }, { outboxId: row!.id });
    };
    const p1 = await w.player({ order: [a.id, b.id] });
    await search(p1.id, slot(30));
    const generic = await variablesOf(slot(30));
    expect(generic.question).toMatch(/^Hai un campo da calcio a 5 libero /);
    // every active field of the check's format, not only the wanted ones (Trello #99)
    expect(generic.format_fields_list!.split(", ").sort()).toEqual([a.name, b.name].sort());
    // one live candidate (a structure with a single field): the question names it
    const s1 = await w.structure();
    const only = await w.field(s1.id, { name: `Campo Solo ${w.tag}` });
    const p2 = await w.player({ order: [only.id] });
    await search(p2.id, slot(31));
    const check = (await checkFor(only.id, slot(31)))!;
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: s1.gestoreId, structureId: s1.id, payload: { checkId: check.id, structureName: "S", footballType: 5, startAt: slot(31).toISOString() } })
      .returning();
    const v = await buildAssistantVariables({}, { outboxId: row!.id });
    expect(v.question).toMatch(new RegExp(`^Hai libero il Campo Solo ${w.tag} `));
    expect(v.opening_line).toContain(v.question);
    expect(v.fields_list).toBe(`Campo Solo ${w.tag}`);
    expect(v.format_fields_list).toBe(`Campo Solo ${w.tag}`);
  });

  it("two searches on the same structure and format share ONE check with every field as candidate and one request", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p1 = await w.player({ order: [a.id, b.id] });
    const p2 = await w.player({ order: [b.id, a.id] });
    const start = slot(0);
    const s1 = await search(p1.id, start);
    const s2 = await search(p2.id, start);

    const checks = await live(s.id, start);
    expect(checks).toHaveLength(1);
    const check = checks[0]!;
    expect(check).toMatchObject({ fieldId: null, footballType: 5, yesAt: null });
    expect((await candidatesOf(check.id)).map((c) => [c.fieldId, c.ord, c.droppedAt])).toEqual([
      [a.id, 1, null],
      [b.id, 2, null],
    ]);
    for (const f of [a, b]) expect(await slotRow(f.id, start)).toMatchObject({ state: "CHECKING", sourceRef: check.id });
    // both searches, both legs, linked to the same check
    for (const sr of [s1, s2]) for (const f of [a, b]) expect((await optionState(sr.id, f.id))?.checkId).toBe(check.id);
    // a single anonymous request, about the structure and the format, not about a field
    const reqs = (await outbox({ kind: "check.request", structureId: s.id })).filter((r) => (r.payload as { checkId: string }).checkId === check.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]!.payload).toMatchObject({ structureName: s.name, footballType: 5, candidateCount: 2 });
    expect(reqs[0]!.payload).not.toHaveProperty("fieldId");
    expect(reqs[0]!.payload).not.toHaveProperty("fieldName");
  });

  it("different formats at the same structure get separate checks", async () => {
    const w = world();
    const s = await w.structure();
    const f5 = await w.field(s.id, { type: 5 });
    const f7 = await w.field(s.id, { type: 7 });
    const p5 = await w.player({ order: [s.id] });
    const p7 = await w.player({ order: [s.id], footballType: 7 });
    const start = slot(1);
    await search(p5.id, start);
    await search(p7.id, start);
    void f5;
    void f7;
    const checks = await live(s.id, start);
    expect(checks.map((c) => c.footballType).sort()).toEqual([5, 7]);
    for (const c of checks) expect(await candidatesOf(c.id)).toHaveLength(1);
  });

  it("yes while only one candidate is wanted books it straight away; the other candidate goes back to UNKNOWN", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [s.id], maxPriceCents: 8000, auto: true });
    const start = slot(2);
    const sr = await search(p.id, start);
    expect(await live(s.id, start)).toHaveLength(1);
    expect(await answer(s, a.id, start, "yes")).toMatchObject({ status: "applied" });
    expect((await bookingOfSearch(sr.id))?.fieldId).toBe(a.id);
    const [check] = await checksFor(a.id, start);
    expect(check).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: a.id });
    expect((await slotRow(b.id, start))?.state).toBe("UNKNOWN");
  });

  it("yes with two wanted fields asks which one; the choice by ord books it; stale and repeated answers are told apart", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id], auto: true });
    const start = slot(3);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    setDomainConfig({ gestoreFieldChoiceMinutes: 4 });

    const first = await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    expect(first).toMatchObject({
      status: "applied",
      needsField: { checkId: check.id, structureName: s.name, footballType: 5, choices: [{ ord: 1, fieldId: a.id, name: a.name }, { ord: 2, fieldId: b.id, name: b.name }] },
    });
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
    const [pending] = await checksFor(a.id, start);
    expect(pending!.status).toBe("CHECKING");
    expect(pending!.yesAt).not.toBeNull();
    expect(pending!.fallbackAt!.getTime() - Date.now()).toBeGreaterThan(3 * 60_000);
    expect(pending!.fallbackAt!.getTime() - Date.now()).toBeLessThan(5 * 60_000);
    expect(pending!.phoneAttempts).toBe(0);

    // a repeated yes without a field is a duplicate, a no after the yes is stale, an unknown ord is rejected
    expect(await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "duplicate" });
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 9, actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "rejected", reason: "invalid_field" });

    // the second field is chosen by its ord: the first preference is not the one booked
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 2, actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "applied" });
    expect((await bookingOfSearch(sr.id))?.fieldId).toBe(b.id);
    expect(await checkFor(a.id, start)).toMatchObject({ status: "ANSWERED", fieldId: b.id });
    expect((await slotRow(a.id, start))?.state).toBe("UNKNOWN");
    // the same choice again: duplicate
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 2, actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "duplicate" });
  });

  it("a no after a yes that still waits for its field retracts it: a real NO on every live candidate", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(31);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const actor = gestoreActor(s.gestoreId);
    const first = await answerCheck({ checkId: check.id, answer: "yes", actor });
    expect(first.needsField).toMatchObject({ startAt: start.toISOString(), endAt: plus(start, 90).toISOString() });
    expect(await answerCheck({ checkId: check.id, answer: "no", actor })).toEqual({ status: "applied" });
    expect(await checkFor(a.id, start)).toMatchObject({ status: "ANSWERED", answer: "no" });
    for (const f of [a, b]) {
      expect((await slotRow(f.id, start))?.state).toBe("EXTERNAL_BUSY");
      expect((await optionState(sr.id, f.id))?.state).toBe("unavailable");
    }
  });

  it("a field dropped while the gestore was choosing: its ord is stale and the remaining choices come back", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const c = await w.field(s.id, { name: `C-${w.tag}` });
    const p = await w.player({ order: [a.id, b.id, c.id], auto: false });
    const start = slot(4);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    expect(await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "applied" });

    // B is taken by an occupation the gestore recorded meanwhile: two wanted fields are left, so the choice stays open
    await recordExternalEvent({ structureId: s.id, fieldId: b.id, from: start, to: plus(start, 90), actor: gestoreActor(s.gestoreId) });
    const [row] = (await candidatesOf(check.id)).filter((x) => x.fieldId === b.id);
    expect(row!.droppedAt).not.toBeNull();

    const late = await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 2, actor: gestoreActor(s.gestoreId) });
    expect(late).toMatchObject({ status: "stale", reason: "field_unavailable", needsField: { choices: [{ ord: 1, fieldId: a.id }, { ord: 3, fieldId: c.id }] } });
    // the still-valid field can be chosen
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 3, actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "applied" });
  });

  it("no marks every live candidate busy for the requested slot ONLY, whatever interval the gestore sent", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(5);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;

    const r = await answerCheck({ checkId: check.id, answer: "no", busyFrom: start, busyTo: plus(start, 270), reason: "external", actor: gestoreActor(s.gestoreId) });
    expect(r).toMatchObject({ status: "applied" });
    for (const f of [a, b]) {
      const evs = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id));
      expect(evs).toHaveLength(1);
      expect([evs[0]!.startAt.getTime(), evs[0]!.endAt.getTime()]).toEqual([start.getTime(), plus(start, 90).getTime()]);
      expect((await slotRow(f.id, start))?.state).toBe("EXTERNAL_BUSY");
      expect((await optionState(sr.id, f.id))?.state).toBe("unavailable");
    }
    expect(await stateOf(sr.id)).toMatchObject({ exhausted: true, status: "NO_AVAILABILITY" });
    expect(await live(s.id, start)).toHaveLength(0);
  });

  it("yes on A, then A taken: the hook asks again, with a new check that has only B as candidate", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    // another structure is the first choice, so a yes on A is only offered to the player (tier 3), not booked
    const x = await decoy(w);
    const p = await w.player({ order: [x.id, s.id], auto: false });
    const start = slot(6);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 1, actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "applied" });
    expect((await optionState(sr.id, a.id))?.state).toBe("available");
    // B lost the link when A was chosen and, A being available, nothing is asked yet
    expect((await optionState(sr.id, b.id))).toMatchObject({ state: "pending", checkId: null });
    expect(await live(s.id, start)).toHaveLength(0);

    // A gets an occupation: the leg dies and the structure is evaluated again
    await recordExternalEvent({ structureId: s.id, fieldId: a.id, from: start, to: plus(start, 90), actor: gestoreActor(s.gestoreId) });
    expect((await optionState(sr.id, a.id))?.state).toBe("external");
    const [again] = await live(s.id, start);
    expect(again).toBeDefined();
    expect(again!.id).not.toBe(check.id);
    expect((await candidatesOf(again!.id)).map((c) => c.fieldId)).toEqual([b.id]);
    expect((await optionState(sr.id, b.id))?.checkId).toBe(again!.id);
    expect((await slotRow(b.id, start))).toMatchObject({ state: "CHECKING", sourceRef: again!.id });
  });

  it("a delegated field skips the check: the agent offers it and no check is opened for the others", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    await delegate(s, a.id, slot(7));
    const x = await decoy(w);
    const p = await w.player({ order: [x.id, s.id], auto: false });
    const sr = await search(p.id, slot(7));
    expect((await optionState(sr.id, a.id))?.state).toBe("available");
    expect(await checksFor(b.id, slot(7))).toHaveLength(0);
    expect((await optionState(sr.id, b.id))?.state).toBe("pending");
  });

  it("the fallback call carries the format, the wanted fields and the phase; after a yes without a field it asks only which one", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(8);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const later = new Date(Date.now() + 60 * 60_000);

    // phase ask: no join on a field, built from structure and format
    expect(await runCheckFallback(check.id, later)).toMatchObject({ status: "enqueued" });
    const [call] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((r) => (r.payload as { checkId: string }).checkId === check.id);
    expect(call!.payload).toMatchObject({ structureName: s.name, footballType: 5, phase: "ask", fieldsList: `${a.name}, ${b.name}` });
    expect(call!.payload).not.toHaveProperty("fieldId");

    // the call was placed and found nobody; then the yes arrives without a field
    await db.update(schema.notificationsOutbox).set({ status: "failed", lastError: "no_answer" }).where(eq(schema.notificationsOutbox.id, call!.id));
    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    const [pending] = await checksFor(a.id, start);
    expect(pending!.phoneAttempts).toBe(0); // no call in flight: the field question can be asked by phone
    expect(await runCheckFallback(check.id, new Date(Date.now() + 3 * 60_000))).toEqual({ status: "skipped", reason: "too_early" });
    expect(await runCheckFallback(check.id, new Date(Date.now() + 11 * 60_000))).toMatchObject({ status: "enqueued" });
    const calls = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((r) => (r.payload as { checkId: string }).checkId === check.id);
    expect(calls).toHaveLength(2);
    const choose = calls.find((r) => r.id !== call!.id)!;
    expect(choose.payload).toMatchObject({ phase: "choose_field", footballType: 5, fieldsList: `${a.name}, ${b.name}` });
  });

  it("a yes without a field while the call is still waiting for its window turns that call into the field question", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(11);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await runCheckFallback(check.id, new Date(Date.now() + 60 * 60_000));
    const [call] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((r) => (r.payload as { checkId: string }).checkId === check.id);
    expect(call!.status).toBe("pending");
    expect(call!.payload).toMatchObject({ phase: "ask" });

    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    const [after] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((r) => r.id === call!.id);
    expect(after!.payload).toMatchObject({ phase: "choose_field", fieldsList: `${a.name}, ${b.name}` });
    expect((await checksFor(a.id, start))[0]!.phoneAttempts).toBe(1); // that call is still going to be placed
  });

  it("a yes without a field during the placed call: when the call ends the next one asks which field (no stuck check)", async () => {
    const w = world();
    const { s, a } = await twoFields(w);
    const p = await w.player({ order: [a.id] });
    const start = slot(12);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await runCheckFallback(check.id, new Date(Date.now() + 60 * 60_000));
    const [call] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((r) => (r.payload as { checkId: string }).checkId === check.id);
    // the dispatcher placed the call: the row is `sent` while the line is open
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.id, call!.id));
    // both fields are wanted (the player did not exclude B): the yes spoken in the call names no field
    expect(await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "applied", needsField: { choices: [{}, {}] } });
    await domainCommands.recordCallOutcome({ outboxId: call!.id, outcome: "answered" });
    expect((await checksFor(a.id, start))[0]!.phoneAttempts).toBe(0);
    expect(await runCheckFallback(check.id, new Date(Date.now() + 11 * 60_000))).toMatchObject({ status: "enqueued" });
    const calls = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((r) => (r.payload as { checkId: string }).checkId === check.id);
    expect(calls.find((r) => r.id !== call!.id)!.payload).toMatchObject({ phase: "choose_field" });
  });

  it("expiry (nobody reachable) resets EVERY candidate and drops the waiting legs", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(9);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await runCheckFallback(check.id, new Date(Date.now() + 60 * 60_000));
    const [call] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((r) => (r.payload as { checkId: string }).checkId === check.id);
    await domainCommands.expireFallbackNoWindow({ outboxId: call!.id });

    expect(await checkFor(a.id, start)).toMatchObject({ status: "EXPIRED", reason: "no_answer" });
    for (const f of [a, b]) {
      expect((await slotRow(f.id, start))?.state).toBe("UNKNOWN");
      expect((await optionState(sr.id, f.id))?.state).toBe("unavailable");
    }
  });

  it("a booking on A by another search drops A from the check that others still wait for", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    // p1 only wants A and books it by delegation-free means: auto, first choice
    const p1 = await w.player({ order: [s.id], maxPriceCents: 8000, auto: true });
    const x = await decoy(w);
    const p2 = await w.player({ order: [x.id, s.id], auto: false });
    const start = slot(10);
    const s2 = await search(p2.id, start);
    const s1 = await search(p1.id, start);
    const check = (await checkFor(a.id, start))!;
    expect(await live(s.id, start)).toHaveLength(1);
    // yes with A: the first choice p1 books A; p2's leg A is lost, leg B is asked again
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 1, actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "applied" });
    expect((await bookingOfSearch(s1.id))?.fieldId).toBe(a.id);
    expect((await optionState(s2.id, a.id))?.state).toBe("lost");
    const [again] = await live(s.id, start);
    expect(again).toBeDefined();
    expect((await candidatesOf(again!.id)).map((c) => c.fieldId)).toEqual([b.id]);
    expect((await optionState(s2.id, b.id))?.checkId).toBe(again!.id);
  });

  // ───────── review round: stuck states, idempotency, widening, pool rules ─────────

  /** A structure ranked first: the player's first choice, so that the structure under test is only an alternative (tier 3). */
  async function decoy(w: World) {
    const x = await w.structure();
    await w.field(x.id);
    return x;
  }

  async function threeFields(w: World) {
    const { s, a, b } = await twoFields(w);
    const c = await w.field(s.id, { name: `C-${w.tag}`, priceCents: 11000 });
    return { s, a, b, c };
  }
  const pendingCall = async (structureId: string, checkId: string) =>
    (await outbox({ kind: "check.fallback_call", structureId })).filter((r) => (r.payload as { checkId: string }).checkId === checkId && r.status === "pending");

  it("a choose_field call answered without naming a field is retried inside the limit, then the check expires (never guessed)", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id], auto: true });
    const start = slot(14);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    expect(await runCheckFallback(check.id, new Date(Date.now() + 20 * 60_000))).toMatchObject({ status: "enqueued" });

    for (let attempt = 1; attempt <= 4; attempt++) {
      const [call] = await pendingCall(s.id, check.id);
      expect(call!.payload).toMatchObject({ phase: "choose_field", phoneAttempt: attempt });
      await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.id, call!.id));
      await domainCommands.recordCallOutcome({ outboxId: call!.id, outcome: "answered" });
    }
    expect(await pendingCall(s.id, check.id)).toHaveLength(0);
    expect(await checkFor(a.id, start)).toMatchObject({ status: "EXPIRED" });
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
    for (const f of [a, b]) expect((await slotRow(f.id, start))?.state).toBe("UNKNOWN");
  });

  it("the sweep expires a yes whose phone path is exhausted", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(15);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    const old = new Date(Date.now() - 3 * 60 * 60_000);
    await db.update(schema.availabilityChecks).set({ yesAt: old, phoneAttempts: 2 }).where(eq(schema.availabilityChecks.id, check.id));
    await sweepDueFallbacks(new Date());
    expect(await checkFor(a.id, start)).toMatchObject({ status: "EXPIRED" });
  });

  it("a leg on a field that was not a candidate when the yes came joins the check; the choices are recomputed", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p1 = await w.player({ order: [a.id, b.id] });
    const start = slot(16);
    await search(p1.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    // a third field appears and a second player wants it
    const c = await w.field(s.id, { name: `C-${w.tag}` });
    const p2 = await w.player({ order: [c.id], auto: true });
    const s2 = await search(p2.id, start);
    expect((await candidatesOf(check.id)).map((x) => [x.fieldId, x.ord])).toEqual([[a.id, 1], [b.id, 2], [c.id, 3]]);
    expect((await optionState(s2.id, c.id))?.checkId).toBe(check.id);
    const again = await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    expect(again).toMatchObject({ status: "duplicate", needsField: { choices: [{ ord: 1 }, { ord: 2 }, { ord: 3, fieldId: c.id }] } });
    await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 3, actor: gestoreActor(s.gestoreId) });
    expect((await bookingOfSearch(s2.id))?.fieldId).toBe(c.id);
  });

  it("a leg on a field that is no longer active is closed by the evaluation", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(17);
    const sr = await search(p.id, start);
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, b.id));
    await evaluateGroupTx(sr.id, s.id);
    expect((await optionState(sr.id, b.id))?.state).toBe("unavailable");
    expect((await optionState(sr.id, a.id))?.state).toBe("pending");
  });

  it("the yes and the choice can share one base idempotency key; a retried yes gets the choices again", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id], auto: true });
    const start = slot(18);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const actor = gestoreActor(s.gestoreId);
    const key = `voice:${check.id}`;
    expect(await answerCheck({ checkId: check.id, answer: "yes", actor, idempotencyKey: key })).toMatchObject({ status: "applied", needsField: { choices: [{}, {}] } });
    // the same request replayed: duplicate, with the choices so the surface can ask again
    expect(await answerCheck({ checkId: check.id, answer: "yes", actor, idempotencyKey: key })).toMatchObject({ status: "duplicate", needsField: { choices: [{}, {}] } });
    // a stale choice does not burn the key of another choice
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 9, actor, idempotencyKey: key })).toMatchObject({ status: "rejected" });
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldOrd: 2, actor, idempotencyKey: key })).toMatchObject({ status: "applied" });
    expect((await bookingOfSearch(sr.id))?.fieldId).toBe(b.id);
  });

  it("a single-field question applies the interval the gestore gave; the applied interval is what is stored", async () => {
    const w = world();
    const s = await w.structure();
    const a = await w.field(s.id);
    const p = await w.player({ order: [a.id] });
    const start = slot(19);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const to = plus(start, 180); // fino alla chiusura (23:00): oltre si taglia (D65)
    expect(await answerCheck({ checkId: check.id, answer: "no", busyFrom: start, busyTo: to, actor: gestoreActor(s.gestoreId) })).toEqual({ status: "applied" });
    const [ev] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, a.id));
    expect([ev!.startAt.getTime(), ev!.endAt.getTime()]).toEqual([start.getTime(), to.getTime()]);
    expect((await checkFor(a.id, start))!.occupiedTo!.getTime()).toBe(to.getTime());
  });

  it("a choice of a live field nobody wants is stale and the wanted ones come back; a direct yes with a field needs no prior yes", async () => {
    const w = world();
    const { s, a, b, c } = await threeFields(w);
    const p = await w.player({ order: [s.id], maxPriceCents: 10000, auto: false });
    const start = slot(20);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const actor = gestoreActor(s.gestoreId);
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldId: c.id, actor })).toMatchObject({
      status: "stale",
      reason: "field_unavailable",
      needsField: { choices: [{ fieldId: a.id }, { fieldId: b.id }] },
    });
    // no prior bare yes: the field comes with the first answer
    expect(await answerCheck({ checkId: check.id, answer: "yes", fieldId: b.id, actor })).toMatchObject({ status: "applied" });
    expect(await checkFor(a.id, start)).toMatchObject({ status: "ANSWERED", fieldId: b.id });
  });

  it("when the wanted fields shrink to one after the yes, that field is the answer (no extra question)", async () => {
    const w = world();
    const { s, a, b, c } = await threeFields(w);
    const p = await w.player({ order: [a.id, b.id, c.id], auto: true });
    const start = slot(21);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    const actor = gestoreActor(s.gestoreId);
    await recordExternalEvent({ structureId: s.id, fieldId: c.id, from: start, to: plus(start, 90), actor });
    expect((await checksFor(a.id, start))[0]!.status).toBe("CHECKING"); // A and B still wanted
    await recordExternalEvent({ structureId: s.id, fieldId: b.id, from: start, to: plus(start, 90), actor });
    expect(await checkFor(a.id, start)).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: a.id });
    expect((await bookingOfSearch(sr.id))?.fieldId).toBe(a.id);
  });

  it("«No» on a proposal closes every leg of the structure and cancels the check nobody waits for any more", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const x = await decoy(w);
    const p = await w.player({ order: [x.id, s.id], auto: false });
    const start = slot(22);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    // A is delegated meanwhile: it is offered to the player while B still waits on the live check
    await delegate(s, a.id, start);
    const offered = (await optionState(sr.id, a.id))!;
    expect(offered.state).toBe("available");
    expect((await checkFor(a.id, start))!.status).toBe("CHECKING");

    expect(await declineOption(sr.id, offered.id, { userId: p.id })).toEqual({ status: "declined", exhausted: false });
    for (const f of [a, b]) expect((await optionState(sr.id, f.id))).toMatchObject({ state: "unavailable" });
    expect((await optionState(sr.id, b.id))!.declinedAt).not.toBeNull();
    expect(await checkFor(a.id, start)).toMatchObject({ status: "CANCELLED" });
    expect((await slotRow(b.id, start))?.state).toBe("UNKNOWN");
  });

  it("a delegation on a slot that only overlaps does not drop the candidate; the exact slot does", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [b.id, a.id] });
    const start = slot(23);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const drop = (from: Date, to: Date) => runTx((c) => cancelChecks(c, a.id, from, to, "delegated", { exact: true }));
    await drop(plus(start, 30), plus(start, 120));
    expect((await candidatesOf(check.id)).find((x) => x.fieldId === a.id)!.droppedAt).toBeNull();
    await delegate(s, a.id, start); // the real delegation drops it by the exact slot
    expect((await candidatesOf(check.id)).find((x) => x.fieldId === a.id)!.droppedAt).not.toBeNull();
  });

  it("the sweep evaluates again the pending legs that no live check covers", async () => {
    const w = world();
    const { a, b } = await twoFields(w);
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(24);
    const sr = await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const old = new Date(Date.now() - 10 * 60_000);
    await db.update(schema.searchOptions).set({ checkId: null, slotVersion: null, updatedAt: old }).where(eq(schema.searchOptions.searchId, sr.id));
    expect(await sweepOrphanLegs()).toBeGreaterThan(0);
    for (const f of [a, b]) expect((await optionState(sr.id, f.id))?.checkId).toBe(check.id);
  });

  // ───────── second review round ─────────

  it("a search leaving shrinks the wanted pool to one: that field is settled; a repeated yes and an expiry settle it too", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p1 = await w.player({ order: [s.id], maxPriceCents: 8000, auto: true });
    const p2 = await w.player({ order: [s.id], environment: "indoor", auto: true });
    const start = slot(25);
    const s1 = await search(p1.id, start);
    const s2 = await search(p2.id, start);
    const check = (await checkFor(a.id, start))!;
    const actor = gestoreActor(s.gestoreId);
    expect(await answerCheck({ checkId: check.id, answer: "yes", actor })).toMatchObject({ needsField: { choices: [{ fieldId: a.id }, { fieldId: b.id }] } });
    expect(await cancelSearch(p2.id, s2.id)).toEqual({ status: "cancelled" });
    expect(await checkFor(a.id, start)).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: a.id });
    // settled later by itself, not by a yes in conversation: the notice stays
    const settled = await bookingOfSearch(s1.id);
    expect(settled?.fieldId).toBe(a.id);
    expect(await outbox({ kind: "booking.notice", bookingId: settled!.id })).toHaveLength(1);
  });

  it("a repeated yes resolves when the wanted pool is already down to one", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p1 = await w.player({ order: [s.id], maxPriceCents: 8000, auto: true });
    const p2 = await w.player({ order: [s.id], environment: "indoor", auto: true });
    const start = slot(26);
    const s1 = await search(p1.id, start);
    const s2 = await search(p2.id, start);
    const check = (await checkFor(a.id, start))!;
    const actor = gestoreActor(s.gestoreId);
    await answerCheck({ checkId: check.id, answer: "yes", actor });
    // the second search's leg is closed behind the domain's back (no hook ran)
    await db.update(schema.searchOptions).set({ state: "unavailable" }).where(eq(schema.searchOptions.searchId, s2.id));
    // the repeated yes is still the gestore talking: the booking it makes is silent and comes back in the answer
    const r = await answerCheck({ checkId: check.id, answer: "yes", actor });
    const booked = await bookingOfSearch(s1.id);
    expect(r).toMatchObject({ status: "applied", booked: { bookingId: booked!.id } });
    expect(booked?.fieldId).toBe(a.id);
    expect(await outbox({ kind: "booking.notice", bookingId: booked!.id })).toHaveLength(0);
  });

  it("giving up on a yes settles a single wanted field instead of expiring", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p1 = await w.player({ order: [s.id], maxPriceCents: 8000 });
    const p2 = await w.player({ order: [s.id], environment: "indoor" });
    const start = slot(27);
    await search(p1.id, start);
    const s2 = await search(p2.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    await runCheckFallback(check.id, new Date(Date.now() + 20 * 60_000));
    const [call] = await pendingCall(s.id, check.id);
    await db.update(schema.searchOptions).set({ state: "unavailable" }).where(eq(schema.searchOptions.searchId, s2.id));
    await domainCommands.expireFallbackNoWindow({ outboxId: call!.id });
    expect(await checkFor(a.id, start)).toMatchObject({ status: "ANSWERED", fieldId: a.id });
  });

  it("a yes with no enabled call window still expires through the sweep", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    await db.insert(schema.callWindows).values({ structureId: s.id, dayOfWeek: 1, startMinute: 540, endMinute: 1140, enabled: false });
    const p = await w.player({ order: [a.id, b.id] });
    const start = slot(28);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await answerCheck({ checkId: check.id, answer: "yes", actor: gestoreActor(s.gestoreId) });
    expect(await runCheckFallback(check.id, new Date(Date.now() + 20 * 60_000))).toEqual({ status: "skipped", reason: "no_window" });
    await db.update(schema.availabilityChecks).set({ yesAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(eq(schema.availabilityChecks.id, check.id));
    await sweepDueFallbacks(new Date());
    expect(await checkFor(a.id, start)).toMatchObject({ status: "EXPIRED" });
  });

  it("a delegation that drops the only wanted field cancels the check nobody waits for any more", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [s.id], maxPriceCents: 8000, auto: true });
    const start = slot(29);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await delegate(s, a.id, start);
    expect(await checkFor(a.id, start)).toMatchObject({ id: check.id, status: "CANCELLED" });
    expect((await slotRow(b.id, start))?.state).toBe("UNKNOWN");
  });

  it("the orphan-leg sweep leaves a group that already has an offer alone", async () => {
    const w = world();
    const { s, a, b } = await twoFields(w);
    const p = await w.player({ order: [b.id, a.id], auto: false });
    const start = slot(30);
    const sr = await search(p.id, start);
    await delegate(s, a.id, start); // A offered, B pending
    const old = new Date(Date.now() - 10 * 60_000);
    await db.update(schema.searchOptions).set({ checkId: null, updatedAt: old }).where(eq(schema.searchOptions.searchId, sr.id));
    await sweepOrphanLegs();
    expect((await optionState(sr.id, b.id))?.checkId).toBeNull();
  });
});
