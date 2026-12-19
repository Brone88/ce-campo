/**
 * docs/07 §11.5: report per ciclo di prenotazione (C1-C7). I flussi di dominio girano sul DB di test; i costi sono
 * eventi inseriti a mano sulle operazioni che il dominio ha aperto (nessun provider reale).
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CYCLE_ITEMS } from "@cecampo/shared";
import { env } from "../../src/config/env";
import { TurnMeter } from "../../src/agent/turn";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { buildCycleReport } from "../../src/routes/admin/cycles";
import { startOperation } from "../../src/metering";
import { acceptAlternative, cancelBookingByPlayer, cancelSearch, declineConflict, proposeAlternatives, reportConflict } from "../../src/domain";
import { legacyReportConflict } from "../domain/legacy-conflict";
import { totp } from "../../src/http/totp";
import { World, answer, bookingOfSearch, checkFor, delegate, gestoreActor, resetConfig, search, slot } from "../domain/helpers";
import { app, closeDb, db } from "./helpers";
import { schema } from "../../src/db/client";

const { operations, usageEvents, searches } = schema;

afterAll(closeDb);
beforeAll(async () => {
  const { migrateOnce } = await import("../domain/helpers");
  await migrateOnce();
});
beforeEach(async () => {
  resetConfig();
  await resetAdminLockouts();
});

async function adminAgent() {
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
  return agent;
}

type Ev = { cost: number | null; provider?: (typeof usageEvents.$inferInsert)["provider"]; metric?: string; missing?: boolean; at?: Date };
async function events(operationId: string, list: Ev[]) {
  for (const e of list) {
    await db.insert(usageEvents).values({
      operationId,
      provider: e.provider ?? "openai",
      metric: e.metric ?? "input_tokens",
      quantity: e.missing ? 0 : 1,
      unit: "token",
      costMicros: e.cost,
      missing: e.missing ?? false,
      missingReason: e.missing ? "provider_not_exposed" : null,
      providerRef: `cyc-${randomUUID()}`,
      occurredAt: e.at ?? new Date(),
    });
  }
}
const opOf = async (type: (typeof operations.$inferSelect)["type"], where: Partial<Pick<typeof operations.$inferSelect, "searchId" | "bookingId" | "checkId">>) => {
  const rows = await db.select().from(operations).where(eq(operations.type, type));
  const r = rows.filter((o) => Object.entries(where).every(([k, v]) => (o as Record<string, unknown>)[k] === v));
  if (r.length !== 1) throw new Error(`expected 1 ${type} op, got ${r.length}`);
  return r[0]!;
};
const cycleOf = async (searchId: string) => (await buildCycleReport({ searchIds: [searchId] })).cycles[0]!;
const sumItems = (c: { items: Record<string, number> }) => Object.values(c.items).reduce((a, b) => a + b, 0);

describe("C1 · bozza in chat, verifica Sì, prenotazione automatica della prima scelta", () => {
  it("one cycle, outcome UC 06, items valued, sum of items = cycle total", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    const start = slot(20, 20);

    // 3 turni di chat prima dell'avvio: conversazione libera aperta
    const conv = await startOperation({ type: "conversation_free", userId: p.id, actorRole: "player", channel: "pwa" });
    await events(conv.operationId, [{ cost: 100 }, { cost: 200 }, { cost: 300 }]);

    const sr = await search(p.id, start);
    const meter = new TurnMeter({ id: p.id, role: "player", name: "P", structureIds: [] }, "pwa");
    await meter.attachToSearch(sr.id);
    const [convRow] = await db.select().from(operations).where(eq(operations.id, conv.operationId));
    const searchOp = await opOf("search", { searchId: sr.id });
    expect(convRow).toMatchObject({ outcome: "no_booking", parentOperationId: searchOp.id });

    // (a) la verifica aperta dalla ricerca porta il suo searchId
    const check = await checkFor(f.id, start);
    const checkOp = await opOf("availability_check", { checkId: check!.id });
    expect(checkOp.searchId).toBe(sr.id);

    const [row] = await db.select().from(searches).where(eq(searches.id, sr.id));
    await events(searchOp.id, [
      { cost: 50, at: new Date(row!.createdAt.getTime() - 1000) }, // turno spostato all'avvio: richiesta e riepilogo
      { cost: 70, at: new Date(row!.createdAt.getTime() + 1000) }, // dopo: ricerca in corso
    ]);
    await events(checkOp.id, [{ cost: 1000, provider: "telnyx_whatsapp", metric: "message_out" }]);

    expect(await answer(s, f.id, start, "yes")).toMatchObject({ status: "applied" });
    const b = await bookingOfSearch(sr.id);
    expect(b).toBeDefined();
    const commit = await opOf("booking_commit", { bookingId: b!.id });
    // the gestore's own yes made the booking: the reply is the notice, no booking_notice op is opened
    await events(commit.id, [{ cost: 400, provider: "telegram", metric: "message_out" }]);

    const c = await cycleOf(sr.id);
    expect(c.outcome).toBe("auto_first_choice");
    expect(c.items).toMatchObject({ request: 100 + 200 + 300 + 50, searching: 70, check_yes: 1000, confirmation: 400, notice: 0, conflict: 0 });
    expect(c.costMicros).toBe(sumItems(c));
    expect(c.costMicros).toBe(2120);
    expect(c.structureName).toBe(s.name);
    expect(c.checksOpened).toBe(1);
  });
});

describe("C2 · tre ricerche sulla stessa verifica", () => {
  it("the check cost sits on the opener cycle only; the others show it reused at cost 0", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(21, 20);
    const ps = [await w.player({ order: [f.id] }), await w.player({ order: [f.id] }), await w.player({ order: [f.id] })];
    const srs = [];
    for (const p of ps) srs.push(await search(p.id, start));
    const check = await checkFor(f.id, start);
    const checkOp = await opOf("availability_check", { checkId: check!.id });
    expect(checkOp.searchId).toBe(srs[0]!.id);
    await events(checkOp.id, [{ cost: 900, provider: "telnyx_whatsapp", metric: "message_out" }]);

    const cycles = await Promise.all(srs.map((x) => cycleOf(x.id)));
    expect(cycles.map((c) => c.costMicros)).toEqual([900, 0, 0]);
    expect(cycles.map((c) => c.checksOpened)).toEqual([1, 0, 0]);
    expect(cycles.map((c) => c.checksReused)).toEqual([0, 1, 1]);
    expect(cycles[1]!.reused[0]).toMatchObject({ checkId: check!.id, openedBySearchId: srs[0]!.id });
    expect(cycles.reduce((a, c) => a + c.costMicros, 0)).toBe(900);
  });
});

describe("C3 · conflitto e sostituzione su un'altra struttura", () => {
  it("a single cycle 'replaced'; conflict item includes the replacement commit and notice", async () => {
    const w = new World();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id, { priceCents: 10000 });
    const f2 = await w.field(s2.id, { priceCents: 9000 });
    const start = slot(22, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    await legacyReportConflict({ bookingId: b!.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId) });
    await proposeAlternatives(b!.id, { userId: p.id });
    const done = await acceptAlternative({ bookingId: b!.id, fieldId: f2.id, userId: p.id, authorized: true });
    if (done.status !== "replaced") throw new Error(done.status);

    const commit1 = await opOf("booking_commit", { bookingId: b!.id });
    const notice1 = await opOf("booking_notice", { bookingId: b!.id });
    const conflict = await opOf("conflict", { bookingId: b!.id });
    const commit2 = await opOf("booking_commit", { bookingId: done.newBookingId });
    const notice2 = await opOf("booking_notice", { bookingId: done.newBookingId });
    expect(commit2.searchId).toBe(sr.id);
    await events(commit1.id, [{ cost: 10 }]);
    await events(notice1.id, [{ cost: 20 }]);
    await events(conflict.id, [{ cost: 30 }]);
    await events(commit2.id, [{ cost: 40 }]);
    await events(notice2.id, [{ cost: 50 }]);

    const all = await buildCycleReport({ searchIds: [sr.id] });
    expect(all.cycles).toHaveLength(1);
    const c = all.cycles[0]!;
    expect(c.outcome).toBe("replaced");
    expect(c.items).toMatchObject({ confirmation: 10, notice: 20, conflict: 30 + 40 + 50 });
    expect(c.costMicros).toBe(150);
    expect(c.structureName).toBe(s2.name);
    // la nuova prenotazione non ha searchId: nessun secondo ciclo
    const [nb] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, done.newBookingId));
    expect(nb!.searchId).toBeNull();
  });
});

describe("C4 · verifica senza risposta, poi chiamata di fallback", () => {
  it("voice goes to the fallback item, the first message to 'no answer'; answered checks split by answer", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const start = slot(23, 20);
    const sr = await search(p.id, start);
    const check = await checkFor(f.id, start);
    const checkOp = await opOf("availability_check", { checkId: check!.id });
    await events(checkOp.id, [
      { cost: 300, provider: "telnyx_whatsapp", metric: "message_out" },
      { cost: 700, provider: "telnyx_voice", metric: "call_seconds" },
    ]);
    await db.update(schema.availabilityChecks).set({ status: "EXPIRED", channel: "whatsapp" }).where(eq(schema.availabilityChecks.id, check!.id));
    const c = await cycleOf(sr.id);
    expect(c.items).toMatchObject({ check_unanswered: 300, fallback_call: 700, check_yes: 0, check_no: 0 });
    expect(c.itemChannels.check_unanswered).toEqual({ whatsapp: 300 });
    expect(c.itemChannels.fallback_call).toEqual({ voice: 700 });
    expect(c.costMicros).toBe(1000);

    await db.update(schema.availabilityChecks).set({ status: "ANSWERED", answer: "no" }).where(eq(schema.availabilityChecks.id, check!.id));
    expect((await cycleOf(sr.id)).items).toMatchObject({ check_no: 300, fallback_call: 700, check_unanswered: 0 });
  });
});

describe("C5 · ricerca annullata", () => {
  it("outcome UC 11, request costs included", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const conv = await startOperation({ type: "conversation_free", userId: p.id, actorRole: "player", channel: "pwa" });
    await events(conv.operationId, [{ cost: 111 }]);
    const sr = await search(p.id, slot(24, 20));
    await new TurnMeter({ id: p.id, role: "player", name: "P", structureIds: [] }, "pwa").attachToSearch(sr.id);
    expect(await cancelSearch(p.id, sr.id)).toEqual({ status: "cancelled" });
    const c = await cycleOf(sr.id);
    expect(c.outcome).toBe("cancelled");
    expect(c.items.request).toBe(111);
    expect(c.costMicros).toBe(111);
  });
});

describe("C6/C7 · fuori ciclo, invarianti e CSV (finestra storica riservata)", () => {
  const day = new Date("2005-05-05T12:00:00Z");
  const range = "from=2005-05-05&to=2005-05-06&dataMode=demo";

  beforeAll(async () => {
    const win = sql`started_at >= '2005-01-01' and started_at < '2006-01-01'`;
    await db.execute(sql`delete from usage_events where operation_id in (select id from operations where ${win})`);
    await db.execute(sql`delete from operations where ${win}`);
    await db.execute(sql`delete from searches where created_at >= '2005-01-01' and created_at < '2006-01-01'`);
  });

  async function mkOp(type: (typeof operations.$inferSelect)["type"], o: Partial<typeof operations.$inferInsert> = {}) {
    const [r] = await db.insert(operations).values({ type, startedAt: day, dataMode: "demo", channel: "pwa", actorRole: "player", ...o }).returning();
    return r!;
  }

  it("cycles + 'fuori ciclo' = real cost of all events (nothing counted twice or lost); CSV equals the view; chat without search is out of cycle", async () => {
    const w = new World();
    const s = await w.structure();
    const p = await w.player();
    const p2 = await w.player();
    const mkSearch = async (at: Date, userId = p.id) => {
      const [row] = await db.insert(searches).values({ userId, snapshot: {}, mode: "manual", startAt: at, endAt: new Date(at.getTime() + 5400_000), createdAt: at }).returning();
      return row!;
    };
    const s1 = await mkSearch(day);
    const s2 = await mkSearch(new Date(day.getTime() + 3600_000), p2.id);
    const so1 = await mkOp("search", { searchId: s1.id, userId: p.id });
    const so2 = await mkOp("search", { searchId: s2.id, userId: p.id });
    const conv = await mkOp("conversation_free", { userId: p.id, parentOperationId: so1.id, outcome: "no_booking" });
    const chk = await mkOp("availability_check", { searchId: s1.id, structureId: s.id, actorRole: "system", parentOperationId: so1.id, startedAt: new Date(day.getTime() + 1000) });
    // la ricerca 2 ha una verifica propria con un evento senza costo (missing)
    const chk2 = await mkOp("availability_check", { searchId: s2.id, structureId: s.id, actorRole: "system" });
    // fuori ciclo
    const free = await mkOp("conversation_free", { userId: p.id, outcome: "no_booking" });
    const freeG = await mkOp("conversation_free", { actorRole: "gestore", structureId: s.id });
    const ext = await mkOp("external_event", { actorRole: "gestore", structureId: s.id });
    const link = await mkOp("linking", { actorRole: "player" });
    // un'operazione del dataMode reale e una fuori periodo non devono entrare
    const real = await mkOp("conversation_free", { dataMode: "real" });
    const old = await mkOp("conversation_free", { startedAt: new Date("2005-01-01T00:00:00Z") });

    await events(so1.id, [{ cost: 10, at: new Date(day.getTime() - 5000) }, { cost: 20, at: new Date(day.getTime() + 5000) }]);
    await events(conv.id, [{ cost: 30 }]);
    await events(chk.id, [{ cost: 40, provider: "telnyx_whatsapp" }]);
    await events(chk2.id, [{ cost: null, missing: true, provider: "telnyx_whatsapp" }, { cost: 5, provider: "telnyx_whatsapp" }]);
    await events(so2.id, [{ cost: 7 }]);
    await events(free.id, [{ cost: 100 }]);
    await events(freeG.id, [{ cost: 200 }]);
    await events(ext.id, [{ cost: 300 }]);
    await events(link.id, [{ cost: 400 }]);
    await events(real.id, [{ cost: 9999 }]);
    await events(old.id, [{ cost: 8888 }]);

    const f = { dataMode: "demo" as const, from: new Date("2005-05-05T00:00:00Z"), to: new Date("2005-05-06T23:59:59Z") };
    const { cycles, outOfCycle } = await buildCycleReport(f, { outOfCycle: true });
    expect(cycles).toHaveLength(2);
    const cycleTotal = cycles.reduce((a, c) => a + c.costMicros, 0);
    const freeTotal = outOfCycle.reduce((a, r) => a + r.costMicros, 0);
    const [real_] = (
      await db.execute(
        sql`select coalesce(sum(e.cost_micros) filter (where e.missing = false), 0)::bigint as c from usage_events e join operations o on o.id = e.operation_id
            where o.data_mode = 'demo' and o.started_at >= '2005-05-05' and o.started_at < '2005-05-07'`,
      )
    ).rows;
    expect(cycleTotal + freeTotal).toBe(Number((real_ as { c: string }).c));
    expect(cycleTotal).toBe(10 + 20 + 30 + 40 + 5 + 7);
    const byKind = Object.fromEntries(outOfCycle.map((r) => [r.kind, r]));
    expect(byKind.conversation_player).toMatchObject({ operations: 1, costMicros: 100 });
    expect(byKind.conversation_gestore).toMatchObject({ operations: 1, costMicros: 200 });
    expect(byKind.gestore_work).toMatchObject({ operations: 1, costMicros: 300 });
    expect(byKind.account).toMatchObject({ operations: 1, costMicros: 400 });
    // C6: la chiacchierata senza ricerca non e' tra i cicli (la conversazione legata si')
    const c1 = cycles.find((c) => c.searchId === s1.id)!;
    expect(c1.items).toMatchObject({ request: 10 + 30, searching: 20, check_unanswered: 40 });
    expect(c1.ops.map((o) => o.id)).not.toContain(free.id);
    // un `missing` non vale 0: costo escluso, copertura < 1
    const c2 = cycles.find((c) => c.searchId === s2.id)!;
    expect(c2.costMicros).toBe(12);
    expect(c2.missingEvents).toBe(1);
    expect(c2.events).toBe(3);

    // HTTP: stessi numeri
    const agent = await adminAgent();
    const list = await agent.get(`/admin/api/report/cycles?${range}`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items[0].searchId).toBe(s2.id); // piu recente prima
    expect(list.body.totals).toMatchObject({ cycles: 2, costMicros: cycleTotal, events: 7, missingEvents: 1 });
    expect(list.body.items.reduce((a: number, i: { costMicros: number }) => a + i.costMicros, 0)).toBe(cycleTotal);
    for (const i of list.body.items) expect(Object.values(i.items as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(i.costMicros);
    expect((await agent.get(`/admin/api/report/cycles?${range}&outcome=cancelled`)).body.items).toHaveLength(0);
    expect((await agent.get(`/admin/api/report/cycles?${range}&outcome=boh`)).status).toBe(400);
    expect((await agent.get(`/admin/api/report/cycles?${range}&limit=1`)).body.nextCursor).toBeTruthy();

    const detail = await agent.get(`/admin/api/report/cycles/${s1.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.cycle.costMicros).toBe(c1.costMicros);
    expect(detail.body.operations.map((o: { type: string; depth: number }) => `${o.depth}:${o.type}`)).toEqual(["0:search", "1:conversation_free", "1:availability_check"]);
    const groupSum = detail.body.groups.reduce((a: number, g: { costMicros: number }) => a + g.costMicros, 0);
    expect(groupSum).toBe(c1.costMicros);
    expect((await agent.get(`/admin/api/report/cycles/${randomUUID()}`)).status).toBe(404);

    const uc = await agent.get(`/admin/api/report/use-cases?${range}`);
    expect(uc.body.cycles).toBe(2);
    expect(uc.body.outOfCycle.reduce((a: number, r: { costMicros: number }) => a + r.costMicros, 0)).toBe(freeTotal);
    const reqRow = uc.body.byItem.find((r: { item: string }) => r.item === "request");
    expect(reqRow).toMatchObject({ cycles: 1, costMicros: 40, medianMicros: 40, minMicros: 40, maxMicros: 40 });
    const unans = uc.body.byItem.find((r: { item: string }) => r.item === "check_unanswered");
    expect(unans.cycles).toBe(2);
    expect(unans.coverage).toBeCloseTo(2 / 3);
    expect(uc.body.byItem.reduce((a: number, r: { costMicros: number }) => a + r.costMicros, 0)).toBe(cycleTotal);
    expect(uc.body.byOutcome.reduce((a: number, r: { cycles: number }) => a + r.cycles, 0)).toBe(2);

    // C7: CSV level=cycle = vista per prenotazione
    const csv = await agent.get(`/admin/api/report/export.csv?${range}&level=cycle`);
    expect(csv.status).toBe(200);
    expect(csv.text.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.text.slice(1).trim().split("\r\n");
    expect(lines[0]!.split(";").slice(0, 7)).toEqual(["searchId", "searchedAt", "outcome", "lostInArbitration", "structureName", "channel", "costEur"]);
    expect(lines[0]).toContain("conflictEur");
    expect(lines).toHaveLength(3);
    const head = lines[0]!.split(";");
    let csvTotal = 0;
    for (const line of lines.slice(1)) {
      const cols = line.split(";");
      const item = list.body.items.find((i: { searchId: string }) => i.searchId === cols[0])!;
      expect(cols[6]).toBe((item.costMicros / 1e6).toFixed(6));
      for (const k of CYCLE_ITEMS) expect(cols[head.indexOf(`${k}Eur`)]).toBe((item.items[k] / 1e6).toFixed(6));
      csvTotal += Number(cols[6]);
    }
    expect(Math.round(csvTotal * 1e6)).toBe(cycleTotal);
    expect(csv.text).not.toMatch(/@|\+39/);
    void and;
  });
});

/* ───────────── regressioni della revisione ───────────── */

describe("review fixes", () => {
  const day = new Date("2006-06-06T12:00:00Z");
  const range = "from=2006-06-06&to=2006-06-06&dataMode=demo";

  beforeAll(async () => {
    const win = sql`started_at >= '2006-01-01' and started_at < '2007-01-01'`;
    await db.execute(sql`delete from usage_events where operation_id in (select id from operations where ${win})`);
    await db.execute(sql`delete from operations where ${win}`);
    await db.execute(sql`delete from searches where created_at >= '2006-01-01' and created_at < '2007-01-01'`);
  });

  async function mkOp(type: (typeof operations.$inferSelect)["type"], o: Partial<typeof operations.$inferInsert> = {}) {
    const [r] = await db.insert(operations).values({ type, startedAt: day, dataMode: "demo", channel: "pwa", actorRole: "player", ...o }).returning();
    return r!;
  }
  async function mkSearch(userId: string, at: Date) {
    const [row] = await db.insert(searches).values({ userId, snapshot: {}, mode: "manual", startAt: at, endAt: new Date(at.getTime() + 5400_000), createdAt: at }).returning();
    return row!;
  }
  const total = async (from: string, to: string) => {
    const r = await db.execute(
      sql`select coalesce(sum(e.cost_micros) filter (where e.missing = false), 0)::bigint as c from usage_events e join operations o on o.id = e.operation_id
          where o.data_mode = 'demo' and o.started_at >= ${from}::timestamptz and o.started_at <= ${to}::timestamptz`,
    );
    return Number((r.rows[0] as { c: string }).c);
  };

  it("1 · period edge: ops in the period of a cycle started before it are counted in their own row", async () => {
    const w = new World();
    const p = await w.player();
    const p2 = await w.player();
    const early = await mkSearch(p.id, new Date("2006-06-05T23:50:00Z"));
    const eop = await mkOp("search", { searchId: early.id, userId: p.id, startedAt: early.createdAt });
    const chk = await mkOp("availability_check", { searchId: early.id, actorRole: "system", startedAt: new Date("2006-06-06T00:10:00Z") });
    const inside = await mkSearch(p2.id, new Date("2006-06-06T10:00:00Z"));
    const iop = await mkOp("search", { searchId: inside.id, userId: p2.id, startedAt: inside.createdAt });
    const free = await mkOp("conversation_free", { userId: p.id, startedAt: new Date("2006-06-06T11:00:00Z") });
    await events(eop.id, [{ cost: 1 }]);
    await events(chk.id, [{ cost: 20 }]);
    await events(iop.id, [{ cost: 300 }]);
    await events(free.id, [{ cost: 4000 }]);

    const f = { dataMode: "demo" as const, from: new Date("2006-06-06T00:00:00Z"), to: new Date("2006-06-06T23:59:59Z") };
    const r = await buildCycleReport(f, { outOfCycle: true });
    expect(r.cycles.map((c) => c.searchId)).toEqual([inside.id]);
    const earlier = r.outOfCycle.find((x) => x.kind === "other_cycles");
    expect(earlier).toMatchObject({ operations: 1, costMicros: 20 });
    const sum = r.cycles.reduce((a, c) => a + c.costMicros, 0) + r.outOfCycle.reduce((a, x) => a + x.costMicros, 0);
    expect(sum).toBe(await total("2006-06-06T00:00:00Z", "2006-06-06T23:59:59Z"));
    expect(sum).toBe(4320);
    expect(r.reconciliation).toMatchObject({ periodMicros: 4320, outOfCycleMicros: 4000, cyclesInPeriodMicros: 300, otherCyclesMicros: 20, diffMicros: 0 });

    const agent = await adminAgent();
    const uc = await agent.get(`/admin/api/report/use-cases?${range}`);
    expect(uc.body.outOfCycle.find((x: { kind: string }) => x.kind === "other_cycles")).toMatchObject({ operations: 1, costMicros: 20 });
    expect(uc.body.reconciliation).toMatchObject({ periodMicros: 4320, diffMicros: 0 });
  });

  it("3 · gestore work opened under a check op stays out of the cycle", async () => {
    const w = new World();
    const p = await w.player();
    const s = await mkSearch(p.id, new Date("2006-07-07T10:00:00Z"));
    const sop = await mkOp("search", { searchId: s.id, userId: p.id, startedAt: s.createdAt });
    const chk = await mkOp("availability_check", { searchId: s.id, actorRole: "system", parentOperationId: sop.id, startedAt: new Date("2006-07-07T10:01:00Z") });
    const ext = await mkOp("external_event", { actorRole: "gestore", parentOperationId: chk.id, startedAt: new Date("2006-07-07T10:02:00Z") });
    const cmd = await mkOp("gestore_command", { actorRole: "gestore", parentOperationId: ext.id, startedAt: new Date("2006-07-07T10:03:00Z") });
    await events(chk.id, [{ cost: 5 }]);
    await events(ext.id, [{ cost: 70 }]);
    await events(cmd.id, [{ cost: 800 }]);
    const r = await buildCycleReport({ dataMode: "demo", from: new Date("2006-07-07T00:00:00Z"), to: new Date("2006-07-07T23:59:59Z") }, { outOfCycle: true });
    expect(r.cycles).toHaveLength(1);
    expect(r.cycles[0]!.costMicros).toBe(5);
    expect(r.cycles[0]!.ops.map((o) => o.id)).not.toContain(ext.id);
    expect(r.outOfCycle.find((x) => x.kind === "gestore_work")).toMatchObject({ operations: 2, costMicros: 870 });
  });

  it("4 · cursor second page, bad limit/outcome (list and CSV), unknown trigger", async () => {
    const w = new World();
    const ps = [await w.player(), await w.player(), await w.player()];
    const ids: string[] = [];
    for (const [i, p] of ps.entries()) {
      const s = await mkSearch(p.id, new Date(`2006-08-08T1${i}:00:00Z`));
      await mkOp("search", { searchId: s.id, userId: p.id, startedAt: s.createdAt });
      ids.push(s.id);
    }
    const agent = await adminAgent();
    const q = "from=2006-08-08&to=2006-08-08&dataMode=demo";
    const p1 = await agent.get(`/admin/api/report/cycles?${q}&limit=2`);
    expect(p1.body.items.map((i: { searchId: string }) => i.searchId)).toEqual([ids[2], ids[1]]);
    const p2 = await agent.get(`/admin/api/report/cycles?${q}&limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.body.items.map((i: { searchId: string }) => i.searchId)).toEqual([ids[0]]);
    expect(p2.body.nextCursor).toBeNull();
    expect((await agent.get(`/admin/api/report/cycles?${q}&limit=abc`)).status).toBe(400);
    expect((await agent.get(`/admin/api/report/export.csv?${q}&level=cycle&outcome=boh`)).status).toBe(400);

    // trigger sconosciuto: non diventa automatica
    const s = await w.structure();
    const f = await w.field(s.id);
    const pl = await w.player({ order: [f.id], auto: true });
    const start = slot(30, 20);
    await delegate(s, f.id, start);
    const sr = await search(pl.id, start);
    const b = await bookingOfSearch(sr.id);
    expect(b).toBeDefined();
    await db.update(schema.bookings).set({ snapshot: { trigger: "weird" } }).where(eq(schema.bookings.id, b!.id));
    expect((await cycleOf(sr.id)).outcome).toBe("booked_unknown");
  });

  it("4 · outcomes in_progress, no_availability and the lost flag", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p1 = await w.player({ order: [f.id] });
    const sr1 = await search(p1.id, slot(31, 20));
    expect((await cycleOf(sr1.id)).outcome).toBe("in_progress");
    expect((await cycleOf(sr1.id)).lostInArbitration).toBe(false);
    await db.update(schema.searchOptions).set({ state: "lost" }).where(eq(schema.searchOptions.searchId, sr1.id));
    // the domain closes an exhausted search; the fixture does it by hand
    await db.update(schema.searches).set({ status: "NO_AVAILABILITY" }).where(eq(schema.searches.id, sr1.id));
    const c = await cycleOf(sr1.id);
    expect(c.lostInArbitration).toBe(true);
    expect(c.outcome).toBe("no_availability");

    const p2 = await w.player({ order: [f.id] });
    const start = slot(32, 20);
    const sr2 = await search(p2.id, start);
    expect(await answer(s, f.id, start, "no")).toMatchObject({ status: "applied" });
    expect((await cycleOf(sr2.id)).outcome).toBe("no_availability");
  });

  it("1 · search created after the period: its preparing chat started inside it lands in other_cycles", async () => {
    const w = new World();
    const p = await w.player();
    const s = await mkSearch(p.id, new Date("2006-09-10T00:05:00Z"));
    const sop = await mkOp("search", { searchId: s.id, userId: p.id, startedAt: s.createdAt });
    const conv = await mkOp("conversation_free", { userId: p.id, parentOperationId: sop.id, outcome: "no_booking", startedAt: new Date("2006-09-09T23:50:00Z") });
    await events(conv.id, [{ cost: 11 }]);
    await events(sop.id, [{ cost: 22 }]);
    const f = { dataMode: "demo" as const, from: new Date("2006-09-09T00:00:00Z"), to: new Date("2006-09-09T23:59:59Z") };
    const r = await buildCycleReport(f, { outOfCycle: true });
    expect(r.cycles).toHaveLength(0);
    expect(r.outOfCycle.find((x) => x.kind === "other_cycles")).toMatchObject({ operations: 1, costMicros: 11 });
    expect(r.reconciliation).toMatchObject({ periodMicros: 11, otherCyclesMicros: 11, diffMicros: 0 });
    // the cycle itself contains both ops, wherever they fall
    const whole = await buildCycleReport({ ...f, to: new Date("2006-09-10T23:59:59Z") });
    expect(whole.cycles[0]!.costMicros).toBe(33);
  });

  it("1 · channel filter: ops of a cycle dropped by the filter are reconciled in other_cycles", async () => {
    const w = new World();
    const p = await w.player();
    const s = await mkSearch(p.id, new Date("2006-10-10T10:00:00Z"));
    const sop = await mkOp("search", { searchId: s.id, userId: p.id, channel: "whatsapp", startedAt: s.createdAt });
    const chk = await mkOp("availability_check", { searchId: s.id, actorRole: "system", channel: "pwa", parentOperationId: sop.id, startedAt: new Date("2006-10-10T10:01:00Z") });
    await events(sop.id, [{ cost: 7 }]);
    await events(chk.id, [{ cost: 3 }]);
    const base = { dataMode: "demo" as const, from: new Date("2006-10-10T00:00:00Z"), to: new Date("2006-10-10T23:59:59Z") };
    const pwa = await buildCycleReport({ ...base, channel: "pwa" }, { outOfCycle: true });
    expect(pwa.cycles).toHaveLength(0); // the search op is on whatsapp
    expect(pwa.reconciliation).toMatchObject({ periodMicros: 3, otherCyclesMicros: 3, diffMicros: 0 });
    const wa = await buildCycleReport({ ...base, channel: "whatsapp" }, { outOfCycle: true });
    expect(wa.cycles).toHaveLength(1);
    expect(wa.reconciliation).toMatchObject({ periodMicros: 7, cyclesInPeriodMicros: 7, diffMicros: 0 });
  });

  it("3 · /report/operations with a non-numeric limit is a 400", async () => {
    const agent = await adminAgent();
    expect((await agent.get("/admin/api/report/operations?limit=abc")).status).toBe(400);
  });

  it("2 · alternatives on a second conflict exclude every structure already in conflict in the cycle", async () => {
    const w = new World();
    const [s1, s2, s3] = [await w.structure(), await w.structure(), await w.structure()];
    const f1 = await w.field(s1.id, { priceCents: 10000 });
    const f2 = await w.field(s2.id, { priceCents: 9000 });
    const f3 = await w.field(s3.id, { priceCents: 8000 });
    const start = slot(34, 20);
    for (const [s, f] of [[s1, f1], [s2, f2], [s3, f3]] as const) await delegate(s, f.id, start);
    const p = await w.player({ order: [f1.id, f2.id, f3.id], auto: true });
    const sr = await search(p.id, start);
    const b1 = await bookingOfSearch(sr.id);
    await legacyReportConflict({ bookingId: b1!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    const d1 = await acceptAlternative({ bookingId: b1!.id, fieldId: f2.id, userId: p.id, authorized: true });
    if (d1.status !== "replaced") throw new Error(d1.status);
    // s1 is delegated and free again after the conflict, but it already failed this player
    await legacyReportConflict({ bookingId: d1.newBookingId, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s2.gestoreId) });
    const prop = await proposeAlternatives(d1.newBookingId, { userId: p.id });
    if (prop.status !== "ok") throw new Error(prop.status);
    expect(prop.options.map((o) => o.fieldId)).toEqual([f3.id]);
  });

  it("2 · reconciliation reports missing events and stays consistent", async () => {
    const w = new World();
    const p = await w.player();
    const s = await mkSearch(p.id, new Date("2006-12-12T10:00:00Z"));
    const sop = await mkOp("search", { searchId: s.id, userId: p.id, startedAt: s.createdAt });
    const free = await mkOp("conversation_free", { userId: p.id, startedAt: new Date("2006-12-12T11:00:00Z") });
    await events(sop.id, [{ cost: 10 }, { cost: null, missing: true }]);
    await events(free.id, [{ cost: 5 }, { cost: null, missing: true }]);
    const r = await buildCycleReport({ dataMode: "demo", from: new Date("2006-12-12T00:00:00Z"), to: new Date("2006-12-12T23:59:59Z") }, { outOfCycle: true });
    expect(r.reconciliation).toMatchObject({ periodMicros: 15, periodEvents: 4, periodMissingEvents: 2, outOfCycleMicros: 5, cyclesInPeriodMicros: 10, otherCyclesMicros: 0, diffMicros: 0 });
    const agent = await adminAgent();
    const uc = await agent.get("/admin/api/report/use-cases?from=2006-12-12&to=2006-12-12&dataMode=demo");
    expect(uc.body.reconciliation).toMatchObject({ periodEvents: 4, periodMissingEvents: 2, diffMicros: 0 });
  });

  it("2 · second conflict on a replacement booking stays in the same cycle", async () => {
    const w = new World();
    const [s1, s2, s3] = [await w.structure(), await w.structure(), await w.structure()];
    const f1 = await w.field(s1.id, { priceCents: 10000 });
    const f2 = await w.field(s2.id, { priceCents: 9000 });
    const f3 = await w.field(s3.id, { priceCents: 8000 });
    const start = slot(33, 20);
    for (const [s, f] of [[s1, f1], [s2, f2], [s3, f3]] as const) await delegate(s, f.id, start);
    const p = await w.player({ order: [f1.id, f2.id, f3.id], auto: true });
    const sr = await search(p.id, start);
    const b1 = await bookingOfSearch(sr.id);
    await legacyReportConflict({ bookingId: b1!.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId) });
    await proposeAlternatives(b1!.id, { userId: p.id });
    const d1 = await acceptAlternative({ bookingId: b1!.id, fieldId: f2.id, userId: p.id, authorized: true });
    if (d1.status !== "replaced") throw new Error(d1.status);
    expect(await legacyReportConflict({ bookingId: d1.newBookingId, reason: "already_busy", actor: gestoreActor(s2.gestoreId) })).toMatchObject({ status: "applied" });
    await proposeAlternatives(d1.newBookingId, { userId: p.id });
    const d2 = await acceptAlternative({ bookingId: d1.newBookingId, fieldId: f3.id, userId: p.id, authorized: true });
    if (d2.status !== "replaced") throw new Error(d2.status);

    const conflict2 = await opOf("conflict", { bookingId: d1.newBookingId });
    const commit3 = await opOf("booking_commit", { bookingId: d2.newBookingId });
    expect(conflict2.searchId).toBe(sr.id);
    expect(commit3.searchId).toBe(sr.id);
    const notice3 = await opOf("booking_notice", { bookingId: d2.newBookingId });
    await events(conflict2.id, [{ cost: 3 }]);
    await events(commit3.id, [{ cost: 4 }]);
    await events(notice3.id, [{ cost: 5 }]);
    await events((await opOf("booking_commit", { bookingId: b1!.id })).id, [{ cost: 100 }]);

    const all = await buildCycleReport({ searchIds: [sr.id] });
    expect(all.cycles).toHaveLength(1);
    const c = all.cycles[0]!;
    expect(c.outcome).toBe("replaced");
    expect(c.structureName).toBe(s3.name);
    expect(c.items).toMatchObject({ confirmation: 100, conflict: 12 });
    expect(c.costMicros).toBe(112);
  });
});

describe("conflitto rifiutato («Annulla la prenotazione»)", () => {
  const player = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });

  it("a declined conflict is a 'cancelled' cycle, never 'in_progress' or a booked outcome", async () => {
    const w = new World();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const start = slot(34, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    await legacyReportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    expect(await declineConflict(b!.id, player(p.id), { userId: p.id })).toMatchObject({ status: "declined" });
    const all = await buildCycleReport({ searchIds: [sr.id] });
    expect(all.cycles).toHaveLength(1);
    expect(all.cycles[0]!.outcome).toBe("cancelled");
  });

  it("a report that cancels the booking at once (S3b) is a 'cancelled' cycle too", async () => {
    const w = new World();
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const start = slot(38, 20);
    await delegate(s1, f1.id, start);
    const p = await w.player({ order: [f1.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    expect((await reportConflict({ bookingId: b!.id, reason: "closure", actor: gestoreActor(s1.gestoreId) })).status).toBe("applied");
    const all = await buildCycleReport({ searchIds: [sr.id] });
    expect(all.cycles[0]!.outcome).toBe("cancelled");
  });

  it("a booking the player cancelled (from BOOKED and from a conflict) is a 'player_cancelled' cycle, from a conflict 'cancelled' (Trello #79 S3)", async () => {
    const w = new World();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const start = slot(36, 20);
    const start2 = slot(37, 20);
    for (const st of [start, start2]) {
      await delegate(s1, f1.id, st);
      await delegate(s2, f2.id, st);
    }
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    expect((await buildCycleReport({ searchIds: [sr.id] })).cycles[0]!.outcome).toBe("auto_first_choice");
    expect(await cancelBookingByPlayer({ bookingId: b!.id, userId: p.id, actor: player(p.id) })).toEqual({ status: "cancelled" });
    expect((await buildCycleReport({ searchIds: [sr.id] })).cycles[0]!.outcome).toBe("player_cancelled");

    const sr2 = await search(p.id, start2);
    const b2 = await bookingOfSearch(sr2.id);
    await legacyReportConflict({ bookingId: b2!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    expect(await cancelBookingByPlayer({ bookingId: b2!.id, userId: p.id, actor: player(p.id) })).toEqual({ status: "cancelled" });
    // from a conflict it is a decline: «cancelled», not «player_cancelled»
    expect((await buildCycleReport({ searchIds: [sr2.id] })).cycles[0]!.outcome).toBe("cancelled");
  });

  it("replaced and then declined on the second conflict: the cycle reports 'cancelled', not 'replaced'", async () => {
    const w = new World();
    const [s1, s2, s3] = [await w.structure(), await w.structure(), await w.structure()];
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const f3 = await w.field(s3.id);
    const start = slot(35, 20);
    for (const [s, f] of [[s1, f1], [s2, f2], [s3, f3]] as const) await delegate(s, f.id, start);
    const p = await w.player({ order: [f1.id, f2.id, f3.id], auto: true });
    const sr = await search(p.id, start);
    const b1 = await bookingOfSearch(sr.id);
    await legacyReportConflict({ bookingId: b1!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    await proposeAlternatives(b1!.id, { userId: p.id });
    const d1 = await acceptAlternative({ bookingId: b1!.id, fieldId: f2.id, userId: p.id, authorized: true });
    if (d1.status !== "replaced") throw new Error(d1.status);
    // the first cycle is 'replaced' until the replacement itself is declined
    expect((await buildCycleReport({ searchIds: [sr.id] })).cycles[0]!.outcome).toBe("replaced");
    await legacyReportConflict({ bookingId: d1.newBookingId, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s2.gestoreId) });
    await declineConflict(d1.newBookingId, player(p.id), { userId: p.id });
    const all = await buildCycleReport({ searchIds: [sr.id] });
    expect(all.cycles).toHaveLength(1);
    expect(all.cycles[0]!.outcome).toBe("cancelled");
  });
});
