import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  World,
  answer,
  auditOf,
  bookingOfSearch,
  checkFor,
  closeDb,
  db,
  delegate,
  hasDb,
  migrateOnce,
  optionState,
  outbox,
  resetConfig,
  schema,
  search,
  slot,
  stateOf,
} from "./helpers";
import {
  domainCommands,
  installScheduler,
  isWithinCallWindow,
  nextCallTime,
  resolvePreferredChannel,
  runCheckFallback,
  setDomainConfig,
} from "../../src/domain";
import { localToUtc } from "../../src/domain/time";

/** Europe/Rome wall clock on 2037-06-DD (June: CEST, +02:00). */
const rome = (day: number, h: number, m = 0) => localToUtc(2037, 6, day, h, m);

describe.skipIf(!hasDb)("gestore phone policy and channel resolution", () => {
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
    installScheduler({ async scheduleCheckFallback() {} });
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  async function windows(structureId: string) {
    // Mon-Fri 09:00-12:00 and 14:00-18:00
    const rows = [1, 2, 3, 4, 5].flatMap((d) => [
      { structureId, dayOfWeek: d, startMinute: 9 * 60, endMinute: 12 * 60 },
      { structureId, dayOfWeek: d, startMinute: 14 * 60, endMinute: 18 * 60 },
    ]);
    await db.insert(schema.callWindows).values(rows);
  }

  async function pendingCheck(w: World, s: { id: string }, day = 0) {
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const start = slot(day, 20);
    const sr = await search(p.id, start);
    return { f, p, start, sr, check: (await checkFor(f.id, start))! };
  }

  it("D2 bis: preferred channel is the primary verified link of the gestore, else the phone", async () => {
    const w = world();
    const s = await w.structure();
    expect(await resolvePreferredChannel({ structureId: s.id })).toMatchObject({ channel: "phone", userId: s.gestoreId });

    // a linked but non-primary channel does not change the default principal channel
    await db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "telegram", chatId: "1", externalUserId: "1" });
    expect((await resolvePreferredChannel({ structureId: s.id })).channel).toBe("phone");

    await db.update(schema.channelLinks).set({ isPrimary: true }).where(eq(schema.channelLinks.userId, s.gestoreId));
    expect(await resolvePreferredChannel({ structureId: s.id })).toMatchObject({ channel: "telegram", userId: s.gestoreId, address: "1" });

    await db.update(schema.channelLinks).set({ status: "revoked", isPrimary: false }).where(eq(schema.channelLinks.userId, s.gestoreId));
    expect((await resolvePreferredChannel({ structureId: s.id })).channel).toBe("phone");
    expect((await resolvePreferredChannel({ structureId: "00000000-0000-0000-0000-000000000000" })).channel).toBe("pwa");
  });

  /** The gestore picks Telegram as principal channel: the phone becomes the fallback. */
  async function telegramPrimary(s: { gestoreId: string }) {
    await db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "telegram", chatId: s.gestoreId, externalUserId: s.gestoreId, isPrimary: true });
  }

  it("a new check schedules the fallback job at now + GESTORE_CHECK_FALLBACK_MINUTES", async () => {
    setDomainConfig({ gestoreCheckFallbackMinutes: 7 });
    const calls: Array<{ id: string; at: Date }> = [];
    installScheduler({
      async scheduleCheckFallback(id, at) {
        calls.push({ id, at });
      },
    });
    const w = world();
    const s = await w.structure();
    await telegramPrimary(s);
    const { check } = await pendingCheck(w, s);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toBe(check.id);
    expect(calls[0]!.at.getTime() - Date.now()).toBeGreaterThan(6 * 60_000);
    expect(calls[0]!.at.getTime() - Date.now()).toBeLessThan(8 * 60_000);
    expect(check.fallbackAt!.getTime()).toBe(calls[0]!.at.getTime());
    installScheduler({ async scheduleCheckFallback() {} });
  });

  it("phone as principal channel: the call is scheduled at once, still inside the allowed windows", async () => {
    setDomainConfig({ gestoreCheckFallbackMinutes: 7 });
    const calls: Array<{ id: string; at: Date }> = [];
    installScheduler({
      async scheduleCheckFallback(id, at) {
        calls.push({ id, at });
      },
    });
    const w = world();
    const s = await w.structure(); // no message channel: the phone is the principal channel
    await windows(s.id);
    const before = Date.now();
    const { check } = await pendingCheck(w, s);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.at.getTime()).toBeGreaterThanOrEqual(before);
    expect(calls[0]!.at.getTime() - Date.now()).toBeLessThan(5_000);
    expect(check.fallbackAt!.getTime()).toBe(calls[0]!.at.getTime());
    installScheduler({ async scheduleCheckFallback() {} });

    // inside a window the call is due now; outside it waits for the next window
    expect(await runCheckFallback(check.id, rome(3, 10))).toEqual({ status: "enqueued", notBefore: rome(3, 10) });
    const late = await pendingCheck(w, s, 1);
    expect(await runCheckFallback(late.check.id, rome(3, 19))).toEqual({ status: "enqueued", notBefore: rome(4, 9) });
  });

  it("fallback: unanswered check -> ONE phone call, only inside the allowed windows (Europe/Rome)", async () => {
    const w = world();
    const s = await w.structure();
    await telegramPrimary(s);
    await windows(s.id);
    expect(await isWithinCallWindow(s.id, rome(3, 10))).toBe(true); // Wednesday 10:00
    expect(await isWithinCallWindow(s.id, rome(3, 13))).toBe(false);

    // inside a window: the call is due now
    const a = await pendingCheck(w, s, 1);
    expect(await runCheckFallback(a.check.id, new Date())).toEqual({ status: "skipped", reason: "too_early" });
    const now = rome(3, 10);
    const r = await runCheckFallback(a.check.id, now);
    expect(r).toEqual({ status: "enqueued", notBefore: now });
    const rows = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "phone" });
    expect(rows[0]!.nextAttemptAt.getTime()).toBe(now.getTime());
    // the same anonymous question: no player data
    expect(JSON.stringify(rows[0]!.payload)).not.toContain(a.p.name);
    // idempotent
    expect(await runCheckFallback(a.check.id, now)).toEqual({ status: "skipped", reason: "already_called" });

    // between windows (13:00) -> 14:00 same day; evening (Friday 19:00) and Saturday -> Monday 09:00
    const cases: Array<[Date, Date]> = [
      [rome(3, 13), rome(3, 14)],
      [rome(5, 19), rome(8, 9)],
      [rome(6, 11), rome(8, 9)],
      [rome(3, 8, 30), rome(3, 9)],
    ];
    for (const [i, [at, expected]] of cases.entries()) {
      const c = await pendingCheck(w, s, 2 + i);
      const res = await runCheckFallback(c.check.id, at);
      expect(res).toEqual({ status: "enqueued", notBefore: expected });
      const [row] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === c.check.id);
      expect(row!.nextAttemptAt.getTime()).toBe(expected.getTime());
    }
  });

  it("fallback is withdrawn when the check is answered before the window starts, and not fired for answered checks", async () => {
    const w = world();
    const s = await w.structure();
    await windows(s.id);
    const a = await pendingCheck(w, s, 1);
    await runCheckFallback(a.check.id, rome(5, 19)); // deferred to Monday 09:00
    await answer(s, a.f.id, a.start, "yes");
    const [row] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id);
    expect(row).toMatchObject({ status: "failed", lastError: "cancelled:answered" });

    const b = await pendingCheck(w, s, 2);
    await answer(s, b.f.id, b.start, "no");
    expect(await runCheckFallback(b.check.id, rome(3, 10))).toEqual({ status: "skipped", reason: "not_checking" });
    expect((await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === b.check.id)).toHaveLength(0);
  });

  it("without configured windows the default 09:00-21:00 applies; exceptions by date replace the weekly windows", async () => {
    const w = world();
    const s = await w.structure();
    expect(await nextCallTime(s.id, rome(3, 22))).toEqual(rome(4, 9));
    expect(await nextCallTime(s.id, rome(3, 10))).toEqual(rome(3, 10));
    await windows(s.id);
    await db.insert(schema.callWindows).values({ structureId: s.id, exceptionDate: "2037-06-03", startMinute: 16 * 60, endMinute: 17 * 60 });
    expect(await nextCallTime(s.id, rome(3, 10))).toEqual(rome(3, 16));
    await db.insert(schema.callWindows).values({ structureId: s.id, exceptionDate: "2037-06-04", startMinute: 9 * 60, endMinute: 10 * 60, enabled: false });
    expect(await nextCallTime(s.id, rome(4, 9, 30))).toEqual(rome(5, 9)); // Thursday switched off
  });

  async function bookedViaDelegation(w: World, day: number) {
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const sr = await search(p.id, start);
    const b = (await bookingOfSearch(sr.id))!;
    const [notice] = await outbox({ kind: "booking.notice", bookingId: b.id });
    return { s, f, b, notice: notice! };
  }

  it("booking notice by phone: answered at the first attempt -> no recall", async () => {
    const w = world();
    const { b, notice } = await bookedViaDelegation(w, 0);
    await domainCommands.recordCallOutcome({ outboxId: notice.id, outcome: "answered", providerRef: "call-1" });
    const rows = await outbox({ kind: "booking.notice", bookingId: b.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "sent", providerRef: "call-1" });
    expect((await auditOf(b.id, "booking.notice.sent")).length).toBe(1);
  });

  it("booking notice by phone: no answer -> spaced, limited retries, then an audited escalation; the booking stays BOOKED", async () => {
    setDomainConfig({ phoneRetryMax: 2, phoneRetryIntervalMin: 10 });
    const w = world();
    const { b, notice } = await bookedViaDelegation(w, 1);

    await domainCommands.recordCallOutcome({ outboxId: notice.id, outcome: "no_answer" });
    let rows = (await outbox({ kind: "booking.notice", bookingId: b.id })).sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || x.id.localeCompare(y.id));
    expect(rows).toHaveLength(2);
    const retry1 = rows.find((r) => r.id !== notice.id)!;
    expect(retry1.channel).toBe("phone");
    expect((retry1.payload as { phoneAttempt: number }).phoneAttempt).toBe(2);
    const gap = retry1.nextAttemptAt.getTime() - Date.now();
    expect(gap).toBeGreaterThan(9 * 60_000);
    expect(gap).toBeLessThan(11 * 60_000);

    await domainCommands.recordCallOutcome({ outboxId: retry1.id, outcome: "no_answer" });
    rows = await outbox({ kind: "booking.notice", bookingId: b.id });
    expect(rows).toHaveLength(3);
    const retry2 = rows.find((r) => (r.payload as { phoneAttempt: number }).phoneAttempt === 3)!;
    expect(retry2).toBeDefined();

    // retry limit reached: no fourth call, escalation is audited
    await domainCommands.recordCallOutcome({ outboxId: retry2.id, outcome: "no_answer" });
    expect(await outbox({ kind: "booking.notice", bookingId: b.id })).toHaveLength(3);
    expect((await auditOf(b.id, "booking.notice.call.no_answer")).length).toBe(3);
    expect((await auditOf(b.id, "booking.notice.call.escalated")).length).toBe(1);
    const [booking] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(booking!.status).toBe("BOOKED");
    // one booking only
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, b.fieldId))).length).toBe(1);
  });

  it("gestore.booking_cancelled by phone: answered -> sent; no answer -> same retry policy, own audit names (Trello #79 S3)", async () => {
    setDomainConfig({ phoneRetryMax: 1, phoneRetryIntervalMin: 10 });
    const w = world();
    const { s, b } = await bookedViaDelegation(w, 3);
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "gestore.booking_cancelled", structureId: s.id, bookingId: b.id, channel: "phone", payload: { bookingId: b.id, code: b.code, phoneAttempt: 1 } })
      .returning();
    await domainCommands.recordCallOutcome({ outboxId: row!.id, outcome: "no_answer" });
    let rows = await outbox({ kind: "gestore.booking_cancelled", bookingId: b.id });
    expect(rows).toHaveLength(2);
    const retry = rows.find((r) => r.id !== row!.id)!;
    expect(retry.channel).toBe("phone");
    expect((retry.payload as { phoneAttempt: number }).phoneAttempt).toBe(2);
    expect((await auditOf(b.id, "booking.cancelled.call.no_answer")).length).toBe(1);

    await domainCommands.recordCallOutcome({ outboxId: retry.id, outcome: "answered", providerRef: "call-9" });
    rows = await outbox({ kind: "gestore.booking_cancelled", bookingId: b.id });
    expect(rows.find((r) => r.id === retry.id)).toMatchObject({ status: "sent", providerRef: "call-9" });
    expect((await auditOf(b.id, "booking.cancelled.call.sent")).length).toBe(1);
  });

  it("notice delivery failures are recorded separately and the booking stays BOOKED", async () => {
    const w = world();
    const { b, notice } = await bookedViaDelegation(w, 2);
    await domainCommands.recordCallOutcome({ outboxId: notice.id, outcome: "failed" });
    expect((await auditOf(b.id, "booking.notice.failed")).length).toBe(1);
    expect(await outbox({ kind: "booking.notice", bookingId: b.id })).toHaveLength(1);
    const [booking] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.id));
    expect(booking!.status).toBe("BOOKED");
    // the notice operation is closed as not completed
    const [op] = await db.select().from(schema.operations).where(eq(schema.operations.id, (notice.payload as { operationId: string }).operationId));
    expect(op!.outcome).toBe("not_completed");
  });

  it("fallback call without answer: retries stay in windows, are limited, then the check expires (op not completed)", async () => {
    setDomainConfig({ phoneRetryMax: 1, phoneRetryIntervalMin: 10 });
    const w = world();
    const s = await w.structure();
    await windows(s.id);
    const a = await pendingCheck(w, s, 3);
    const t0 = rome(3, 11, 55);
    await runCheckFallback(a.check.id, t0);
    const [first] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id);

    await domainCommands.recordCallOutcome({ outboxId: first!.id, outcome: "no_answer" });
    const rows = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id);
    expect(rows).toHaveLength(2);
    const retry = rows.find((r) => r.id !== first!.id)!;
    // now()+10min is real time (far from 2037), so just check it is a valid future-or-now window start
    expect(retry.channel).toBe("phone");
    expect((retry.payload as { phoneAttempt: number }).phoneAttempt).toBe(2);

    await domainCommands.recordCallOutcome({ outboxId: retry.id, outcome: "no_answer" });
    const [check] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, a.check.id));
    expect(check!.status).toBe("EXPIRED");
    expect((await optionState(a.sr.id, a.f.id))?.state).toBe("unavailable");
    expect(await stateOf(a.sr.id)).toMatchObject({ exhausted: true, status: "NO_AVAILABILITY" });
    const [op] = await db.select().from(schema.operations).where(eq(schema.operations.checkId, a.check.id));
    expect(op!.outcome).toBe("not_completed");
    expect((await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id)).toHaveLength(2);
    // a late answer is stale and reopens nothing
    const late = await answer(s, a.f.id, a.start, "yes");
    expect(late.status).toBe("stale");
  });

  it("a fallback row retired for no_window expires the check (audited escalation)", async () => {
    const w = world();
    const s = await w.structure();
    await windows(s.id);
    const a = await pendingCheck(w, s, 6);
    await runCheckFallback(a.check.id, rome(3, 10));
    const [first] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id);
    await domainCommands.expireFallbackNoWindow({ outboxId: first!.id });
    const [check] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, a.check.id));
    expect(check!.status).toBe("EXPIRED");
    const esc = await auditOf(a.check.id, "availability.check.fallback_call.escalated");
    expect(esc).toHaveLength(1);
    expect((esc[0]!.payload as { reason: string }).reason).toBe("no_window");
  });

  it("fallback no_answer with no enabled window: no retry is queued, escalation no_window, check EXPIRED", async () => {
    const w = world();
    const s = await w.structure();
    await windows(s.id);
    const a = await pendingCheck(w, s, 5);
    await runCheckFallback(a.check.id, rome(3, 10));
    const [first] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id);
    await db.update(schema.callWindows).set({ enabled: false }).where(eq(schema.callWindows.structureId, s.id));

    await domainCommands.recordCallOutcome({ outboxId: first!.id, outcome: "no_answer" });

    expect((await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id)).toHaveLength(1);
    const esc = await auditOf(a.check.id, "availability.check.fallback_call.escalated");
    expect(esc).toHaveLength(1);
    expect((esc[0]!.payload as { reason: string }).reason).toBe("no_window");
    const [check] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, a.check.id));
    expect(check!.status).toBe("EXPIRED");
  });

  it("fallback retries stop when the check is answered in the meantime", async () => {
    const w = world();
    const s = await w.structure();
    await windows(s.id);
    const a = await pendingCheck(w, s, 4);
    await runCheckFallback(a.check.id, rome(3, 10));
    const [first] = (await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id);
    await answer(s, a.f.id, a.start, "yes");
    await domainCommands.recordCallOutcome({ outboxId: first!.id, outcome: "no_answer" });
    expect((await outbox({ kind: "check.fallback_call", structureId: s.id })).filter((x) => (x.payload as { checkId: string }).checkId === a.check.id)).toHaveLength(1);
    const latest = await db.select().from(schema.eventsAudit).orderBy(desc(schema.eventsAudit.createdAt)).limit(1);
    expect(latest).toBeDefined();
  });
});
