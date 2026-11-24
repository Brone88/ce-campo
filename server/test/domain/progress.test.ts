import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, answer, checkFor, closeDb, db, hasDb, migrateOnce, resetConfig, schema, search, slot } from "./helpers";
import { domainCommands, getSearch, installScheduler, runCheckFallback, setDomainConfig } from "../../src/domain";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { deriveProgress, publishCheckProgress, type ProgressCheck, type ProgressRow } from "../../src/domain/progress";
import { localToUtc } from "../../src/domain/time";

const rome = (day: number, h: number, m = 0) => localToUtc(2037, 6, day, h, m);
const T0 = new Date("2037-06-03T08:00:00Z");
const open: ProgressCheck = { status: "CHECKING", reason: null, yesAt: null };
const row = (kind: ProgressRow["kind"], status: ProgressRow["status"], over: Partial<ProgressRow> & { phoneAttempt?: number } = {}): ProgressRow => {
  const { phoneAttempt, ...rest } = over;
  return {
    kind,
    status,
    nextAttemptAt: T0,
    createdAt: T0,
    lastError: null,
    payload: { checkId: "c", ...(phoneAttempt ? { phoneAttempt } : {}) },
    ...rest,
  };
};
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

describe("deriveProgress", () => {
  it("message queued -> sending; delivered -> sent", () => {
    expect(deriveProgress(open, [row("check.request", "pending")])).toEqual({ step: "sending" });
    expect(deriveProgress(open, [])).toEqual({ step: "sending" });
    expect(deriveProgress(open, [row("check.request", "sent")])).toEqual({ step: "sent" });
  });

  it("phone-primary manager: no «sent» step, waits for the call", () => {
    const request = row("check.request", "sent", { lastError: "phone_primary_pwa_only" });
    expect(deriveProgress(open, [request])).toEqual({ step: "sending" });
    const call = row("check.fallback_call", "pending", { createdAt: at(1), nextAttemptAt: at(30), phoneAttempt: 1 });
    expect(deriveProgress(open, [request, call])).toEqual({ step: "callScheduled", at: at(30).toISOString() });
  });

  it("call queued -> callScheduled with the time; dialled -> calling with the attempt of the latest call row", () => {
    const request = row("check.request", "sent");
    const queued = row("check.fallback_call", "pending", { createdAt: at(1), nextAttemptAt: at(20), phoneAttempt: 1 });
    expect(deriveProgress(open, [request, queued])).toEqual({ step: "callScheduled", at: at(20).toISOString() });
    const dialled = { ...queued, status: "sent" as const };
    expect(deriveProgress(open, [request, dialled])).toEqual({ step: "calling", attempt: 1 });
  });

  it("no answer: the queued retry -> noAnswerRetry with its time; the second dial -> calling n. 2", () => {
    const request = row("check.request", "sent");
    const first = row("check.fallback_call", "failed", { createdAt: at(1), phoneAttempt: 1, lastError: "no_answer" });
    const retry = row("check.fallback_call", "pending", { createdAt: at(2), nextAttemptAt: at(40), phoneAttempt: 2 });
    expect(deriveProgress(open, [request, first, retry])).toEqual({ step: "noAnswerRetry", at: at(40).toISOString() });
    expect(deriveProgress(open, [request, first, { ...retry, status: "sent" }])).toEqual({ step: "calling", attempt: 2 });
  });

  it("a «yes» without a field -> choosingField (a queued or running call still wins)", () => {
    const yes = { ...open, yesAt: at(5) };
    expect(deriveProgress(yes, [row("check.request", "sent")])).toEqual({ step: "choosingField" });
    const queued = row("check.fallback_call", "pending", { createdAt: at(6), nextAttemptAt: at(15), phoneAttempt: 1 });
    expect(deriveProgress(yes, [row("check.request", "sent"), queued])).toEqual({ step: "callScheduled", at: at(15).toISOString() });
  });

  it("a call answered with a «yes» without a field is over: choosingField, and the next call is not a no-answer retry", () => {
    const yes = { ...open, yesAt: at(5) };
    const request = row("check.request", "sent");
    const asked = row("check.fallback_call", "sent", { createdAt: at(1), phoneAttempt: 1 });
    expect(deriveProgress(yes, [request, asked])).toEqual({ step: "choosingField" });
    const next = row("check.fallback_call", "pending", { createdAt: at(6), nextAttemptAt: at(15), payload: { checkId: "c", phoneAttempt: 1, phase: "choose_field" } });
    expect(deriveProgress(yes, [request, asked, next])).toEqual({ step: "callScheduled", at: at(15).toISOString() });
    expect(deriveProgress(yes, [request, asked, { ...next, status: "sent" }])).toEqual({ step: "calling", attempt: 1 });
    // a withdrawn call row is not a missed call either
    const withdrawn = row("check.fallback_call", "failed", { createdAt: at(1), phoneAttempt: 1, lastError: "cancelled:expired" });
    expect(deriveProgress(open, [request, withdrawn, { ...next, payload: { checkId: "c", phoneAttempt: 1 } }])).toEqual({ step: "callScheduled", at: at(15).toISOString() });
  });

  it("closed checks have no progress", () => {
    expect(deriveProgress({ status: "ANSWERED", reason: null, yesAt: null }, [row("check.request", "sent")])).toBeNull();
    expect(deriveProgress({ status: "EXPIRED", reason: "no_answer", yesAt: null }, [])).toBeNull();
  });
});

describe.skipIf(!hasDb)("option progress through the search view and the events", () => {
  const worlds: World[] = [];
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => resetConfig());
  afterAll(async () => {
    installScheduler({ async scheduleCheckFallback() {} });
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  async function setup(day: number) {
    installScheduler({ async scheduleCheckFallback() {} });
    const w = new World();
    worlds.push(w);
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const start = slot(day, 20);
    const sr = await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    // Mon-Fri 09:00-12:00 and 14:00-18:00
    await db.insert(schema.callWindows).values([1, 2, 3, 4, 5].flatMap((d) => [
      { structureId: s.id, dayOfWeek: d, startMinute: 9 * 60, endMinute: 12 * 60 },
      { structureId: s.id, dayOfWeek: d, startMinute: 14 * 60, endMinute: 18 * 60 },
    ]));
    return { w, s, f, p, start, sr, check };
  }
  const rowsOf = async (checkId: string, kind: string) =>
    (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.kind, kind))).filter((r) => (r.payload as { checkId?: string } | null)?.checkId === checkId);
  const optionOf = async (searchId: string) => (await getSearch(searchId))!.options[0]!;
  const record = () => {
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    return { events, off };
  };

  it("walks the contact steps from the queued message to the final no-answer outcome", async () => {
    setDomainConfig({ phoneRetryMax: 1, phoneRetryIntervalMin: 10 });
    const { check, sr, p } = await setup(0);
    expect(await optionOf(sr.id)).toMatchObject({ state: "pending", progress: { step: "sending" }, outcome: null });

    const [request] = await rowsOf(check.id, "check.request");
    await db.update(schema.notificationsOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(schema.notificationsOutbox.id, request!.id));
    expect((await optionOf(sr.id)).progress).toEqual({ step: "sent" });

    const rec = record();
    const now = rome(3, 10);
    await runCheckFallback(check.id, now);
    rec.off();
    expect(rec.events).toContainEqual({ type: "search.updated", userId: p.id, searchId: sr.id });
    expect((await optionOf(sr.id)).progress).toEqual({ step: "callScheduled", at: now.toISOString() });

    const [call1] = await rowsOf(check.id, "check.fallback_call");
    await db.update(schema.notificationsOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(schema.notificationsOutbox.id, call1!.id));
    expect((await optionOf(sr.id)).progress).toEqual({ step: "calling", attempt: 1 });

    // no answer: the retry is queued and the card says when
    const rec2 = record();
    await domainCommands.recordCallOutcome({ outboxId: call1!.id, outcome: "no_answer" });
    rec2.off();
    expect(rec2.events).toContainEqual({ type: "search.updated", userId: p.id, searchId: sr.id });
    const retry = (await rowsOf(check.id, "check.fallback_call")).find((r) => r.id !== call1!.id)!;
    expect(await optionOf(sr.id)).toMatchObject({ progress: { step: "noAnswerRetry", at: retry.nextAttemptAt.toISOString() } });

    // second dial, then the retries run out: the check expires with «no_answer»
    await db.update(schema.notificationsOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(schema.notificationsOutbox.id, retry.id));
    expect((await optionOf(sr.id)).progress).toEqual({ step: "calling", attempt: 2 });
    const rec3 = record();
    await domainCommands.recordCallOutcome({ outboxId: retry.id, outcome: "no_answer" });
    rec3.off();
    expect(rec3.events).toContainEqual({ type: "search.updated", userId: p.id, searchId: sr.id });
    const final = await getSearch(sr.id);
    expect(final!.options[0]).toMatchObject({ state: "unavailable", progress: null, outcome: "noAnswer" });
  });

  it("phone-primary manager: the request is never «sent»", async () => {
    const { check, sr } = await setup(1);
    const [request] = await rowsOf(check.id, "check.request");
    await db
      .update(schema.notificationsOutbox)
      .set({ status: "sent", sentAt: new Date(), lastError: "phone_primary_pwa_only" })
      .where(eq(schema.notificationsOutbox.id, request!.id));
    expect((await optionOf(sr.id)).progress).toEqual({ step: "sending" });
  });

  it("publishCheckProgress: one event per active search with a pending option on the check, none otherwise", async () => {
    const { check, sr, p } = await setup(2);
    const rec = record();
    await publishCheckProgress(check.id);
    expect(rec.events).toEqual([{ type: "search.updated", userId: p.id, searchId: sr.id }]);

    // a check nobody waits for publishes nothing
    rec.events.length = 0;
    await publishCheckProgress("00000000-0000-4000-8000-0000000000aa");
    expect(rec.events).toEqual([]);

    // a closed option is not «pending» any more (but `anyState` still reaches an active search)
    await db.update(schema.searchOptions).set({ state: "unavailable" }).where(and(eq(schema.searchOptions.searchId, sr.id)));
    await publishCheckProgress(check.id);
    expect(rec.events).toEqual([]);
    await publishCheckProgress(check.id, { anyState: true });
    rec.off();
    expect(rec.events).toEqual([{ type: "search.updated", userId: p.id, searchId: sr.id }]);
  });

  it("a «yes» without a field publishes the update and shows choosingField", async () => {
    installScheduler({ async scheduleCheckFallback() {} });
    const w = new World();
    worlds.push(w);
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const f2 = await w.field(s.id);
    const p = await w.player({ order: [f1.id, f2.id] });
    const start = slot(3, 20);
    const sr = await search(p.id, start);
    const rec = record();
    const r = await answer(s, f1.id, start, "yes");
    rec.off();
    expect(r.status).toBe("applied");
    expect(rec.events).toContainEqual({ type: "search.updated", userId: p.id, searchId: sr.id });
    expect((await optionOf(sr.id)).progress).toEqual({ step: "choosingField" });
  });
});
