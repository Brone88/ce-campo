/**
 * Trello #72, fase E: GET /admin/api/report/sessions e /sessions/:id/explanation. Le sessioni sono righe inserite a mano in una
 * finestra di date lontana (2031), cosi' i test non si mescolano con le altre suite che usano lo stesso database.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { startOperation } from "../../src/metering";
import { totp } from "../../src/http/totp";
import { app, closeDb, db } from "./helpers";
import { schema } from "../../src/db/client";

const { agentSessions, usageEvents, eventsAudit } = schema;

const created: string[] = [];
const auditMarker = `reconcile-${randomUUID()}`;

afterAll(async () => {
  await db.delete(eventsAudit).where(eq(eventsAudit.entityId, auditMarker));
  if (created.length) {
    await db.delete(eventsAudit).where(inArray(eventsAudit.entityId, created));
    await db.delete(usageEvents).where(inArray(usageEvents.sessionId, created));
    await db.delete(agentSessions).where(inArray(agentSessions.id, created));
  }
  await closeDb();
});
beforeAll(async () => {
  const { migrateOnce } = await import("../domain/helpers");
  await migrateOnce();
});
beforeEach(() => resetAdminLockouts());

const day = (d: number, h = 10, m = 0) => new Date(Date.UTC(2031, 2, d, h, m));
const window = "from=2031-03-01&to=2031-03-31&dataMode=real";
const ids = (r: { body: { items: { id: string }[] } }) => r.body.items.map((x) => x.id);

async function adminAgent() {
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
  return agent;
}

async function session(p: Partial<typeof agentSessions.$inferInsert> & { startedAt: Date }) {
  const [row] = await db
    .insert(agentSessions)
    .values({ kind: "chat", channel: "whatsapp", actorRole: "player", dataMode: "real", lastActivityAt: p.startedAt, ...p })
    .returning();
  created.push(row!.id);
  return row!;
}

async function cost(sessionId: string, e: { cost: number | null; actual?: number; missing?: boolean }) {
  const op = await startOperation({ type: "conversation_free", channel: "whatsapp", actorRole: "player" });
  await db.insert(usageEvents).values({
    operationId: op.operationId,
    sessionId,
    provider: "openai",
    metric: "input_tokens",
    quantity: 1,
    unit: "token",
    costMicros: e.cost,
    actualCostMicros: e.actual ?? null,
    reconciledAt: e.actual !== undefined ? day(20) : null,
    missing: e.missing ?? false,
    missingReason: e.missing ? "provider_not_exposed" : null,
    providerRef: `ses-${randomUUID()}`,
    dataMode: "real",
  });
}

describe("GET /admin/api/report/sessions", () => {
  it("richiede l'accesso admin", async () => {
    expect((await request(app).get("/admin/api/report/sessions")).status).toBe(401);
  });

  it("separa pertinenti (con le in valutazione) e non pertinenti, con i conteggi, e filtra per stato e canale", async () => {
    const a = await adminAgent();
    const rel = await session({ startedAt: day(2), pertinence: "relevant", endedAt: day(2, 10, 20), endReason: "idle", lastActivityAt: day(2, 10, 20) });
    const pen = await session({ startedAt: day(3), pertinence: "pending" });
    const off = await session({ startedAt: day(4), pertinence: "not_relevant", channel: "pwa", endedAt: day(4, 11), endReason: "reset" });
    const blocked = await session({ startedAt: day(5), pertinence: "relevant", channel: "pwa", blockedAt: day(5, 10, 5), blockReason: "rate_limit_hour" });

    const r1 = await a.get(`/admin/api/report/sessions?${window}`);
    expect(r1.status).toBe(200);
    expect(r1.body.counts).toEqual({ relevant: 3, notRelevant: 1 });
    expect(ids(r1)).toEqual([blocked.id, pen.id, rel.id]);
    const byId = Object.fromEntries(r1.body.items.map((x: { id: string }) => [x.id, x]));
    expect(byId[rel.id]).toMatchObject({ state: "closed", endReason: "idle", blockReason: null, pertinence: "relevant" });
    expect(byId[pen.id]).toMatchObject({ state: "active", endedAt: null, pertinence: "pending" });
    // bloccata vince anche se non e' chiusa
    expect(byId[blocked.id]).toMatchObject({ state: "blocked", blockReason: "rate_limit_hour" });
    expect(r1.body.idleMinutes).toBe(env.REPORT_CONVERSATION_IDLE_MIN);

    const r2 = await a.get(`/admin/api/report/sessions?${window}&pertinenza=non-pertinenti`);
    expect(ids(r2)).toEqual([off.id]);
    // i conteggi non dipendono dalla scheda scelta
    expect(r2.body.counts).toEqual({ relevant: 3, notRelevant: 1 });

    const r3 = await a.get(`/admin/api/report/sessions?${window}&stato=bloccata`);
    expect(ids(r3)).toEqual([blocked.id]);
    expect(r3.body.counts).toEqual({ relevant: 1, notRelevant: 0 });
    expect(ids(await a.get(`/admin/api/report/sessions?${window}&stato=in-corso`))).toEqual([pen.id]);
    expect(ids(await a.get(`/admin/api/report/sessions?${window}&stato=chiusa`))).toEqual([rel.id]);
    expect(ids(await a.get(`/admin/api/report/sessions?${window}&channel=pwa`))).toEqual([blocked.id]);
    // periodo
    expect(ids(await a.get("/admin/api/report/sessions?from=2031-03-03&to=2031-03-03&dataMode=real"))).toEqual([pen.id]);
    // dati demo: nessuna di queste
    expect((await a.get("/admin/api/report/sessions?from=2031-03-01&to=2031-03-31&dataMode=demo")).body.items).toEqual([]);

    expect((await a.get(`/admin/api/report/sessions?${window}&pertinenza=x`)).status).toBe(400);
    expect((await a.get(`/admin/api/report/sessions?${window}&stato=x`)).status).toBe(400);
    expect((await a.get(`/admin/api/report/sessions?${window}&cursor=bad`)).status).toBe(400);
  });

  it("prezzo = somma del costo effettivo senza moltiplicatore, «parziale» se manca un costo, minuti e contatori", async () => {
    const a = await adminAgent();
    const s = await session({ startedAt: day(10), lastActivityAt: day(10, 10, 4), endedAt: day(10, 10, 4), endReason: "idle", messagesIn: 3, messagesOut: 4 });
    // stima 1000 poi sostituita dal costo reale 400; 2500 solo stima; un evento senza costo
    await cost(s.id, { cost: 1000, actual: 400 });
    await cost(s.id, { cost: 2500 });
    await cost(s.id, { cost: null, missing: true });
    const clean = await session({ startedAt: day(10, 12), lastActivityAt: day(10, 12), endedAt: day(10, 12), endReason: "idle" });
    await cost(clean.id, { cost: 700 });
    const voice = await session({ startedAt: day(10, 14), kind: "voice", channel: "voice", direction: "inbound", callControlId: `cc-${randomUUID()}`, talkSeconds: 61, endedAt: day(10, 14, 3), endReason: "hangup" });

    const r = await a.get("/admin/api/report/sessions?from=2031-03-10&to=2031-03-10&dataMode=real&markup=5");
    const byId = Object.fromEntries(r.body.items.map((x: { id: string }) => [x.id, x]));
    expect(byId[s.id]).toMatchObject({ priceMicros: 2900, partial: true, messagesIn: 3, messagesOut: 4, minutes: 4 });
    expect(byId[clean.id]).toMatchObject({ priceMicros: 700, partial: false, minutes: 1, messagesIn: null });
    expect(byId[voice.id]).toMatchObject({ kind: "voice", direction: "inbound", minutes: 2, priceMicros: 0, messagesIn: null });
    expect(r.body.totalCostMicros).toBe(3600);
    expect(r.body.totalPartial).toBe(true);
    // senza costi mancanti il totale non e' parziale
    expect((await a.get("/admin/api/report/sessions?from=2031-03-10&to=2031-03-10&dataMode=real&stato=in-corso")).body.totalPartial).toBe(false);
    // «Costi aggiornati»: l'ultimo giro di riconciliazione (traccia nell'audit)
    await db.insert(eventsAudit).values({ type: "report.reconcile", actorRole: "system", entityType: "report", entityId: auditMarker, payload: {} });
    expect((await a.get("/admin/api/report/sessions?from=2031-03-10&to=2031-03-10&dataMode=real")).body.costsUpdatedAt).not.toBeNull();
  });

  it("pagina per data di inizio e id, dal piu' recente", async () => {
    const a = await adminAgent();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push((await session({ startedAt: day(20 + i), pertinence: "relevant" })).id);
    const url = "/admin/api/report/sessions?from=2031-03-20&to=2031-03-24&dataMode=real&limit=2";
    const p1 = await a.get(url);
    expect(ids(p1)).toEqual([made[4], made[3]]);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await a.get(`${url}&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(ids(p2)).toEqual([made[2], made[1]]);
    const p3 = await a.get(`${url}&cursor=${encodeURIComponent(p2.body.nextCursor)}`);
    expect(ids(p3)).toEqual([made[0]]);
    expect(p3.body.nextCursor).toBeNull();
    // il riepilogo c'e' solo sulla prima pagina
    expect(p1.body.counts).toEqual({ relevant: 5, notRelevant: 0 });
    for (const p of [p2, p3]) expect(p.body).toMatchObject({ counts: null, totalCostMicros: null, totalPartial: null, costsUpdatedAt: null });
  });

  it("due sessioni nello stesso millisecondo (microsecondi diversi): il cursore non ne perde ne' ne ripete", async () => {
    const a = await adminAgent();
    const made: string[] = [];
    // stessi millisecondi, microsecondi diversi: come le chiamate vocali (startedAt dal database)
    for (const us of ["100", "900", "500"]) {
      const [row] = await db
        .insert(agentSessions)
        .values({ kind: "chat", channel: "whatsapp", actorRole: "player", dataMode: "real", pertinence: "relevant", startedAt: sql.raw(`'2031-03-28 10:00:00.123${us}+00'::timestamptz`) as never })
        .returning({ id: agentSessions.id });
      made.push(row!.id);
      created.push(row!.id);
    }
    const url = "/admin/api/report/sessions?from=2031-03-28&to=2031-03-28&dataMode=real&limit=1";
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const r: request.Response = await a.get(cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url);
      seen.push(...ids(r));
      cursor = r.body.nextCursor;
      if (!cursor) break;
    }
    expect([...seen].sort()).toEqual([...made].sort());
    expect(new Set(seen).size).toBe(3);
  });
});

describe("GET /admin/api/report/sessions/:id/explanation", () => {
  it("restituisce stato, motivi e sommario, e lascia una riga nell'audit", async () => {
    const a = await adminAgent();
    const s = await session({ startedAt: day(25), blockedAt: day(25, 10, 5), blockReason: "agent_error", explanation: "L'utente cercava un campo.", explanationSource: "llm", explanationAt: day(25, 10, 6) });
    const r = await a.get(`/admin/api/report/sessions/${s.id}/explanation`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: "blocked", blockReason: "agent_error", endReason: null, summary: "L'utente cercava un campo.", source: "llm" });
    expect(r.body.explanationAt).toBe(day(25, 10, 6).toISOString());
    const audit = await db.select().from(eventsAudit).where(eq(eventsAudit.entityId, s.id));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ type: "report.session_explanation", entityType: "agent_session", actorRole: "admin" });

    const fb = await session({ startedAt: day(26), endedAt: day(26, 11), endReason: "reset", explanationSource: "fallback" });
    expect((await a.get(`/admin/api/report/sessions/${fb.id}/explanation`)).body).toMatchObject({ state: "closed", endReason: "reset", summary: null, source: "fallback" });
    expect((await a.get(`/admin/api/report/sessions/${randomUUID()}/explanation`)).status).toBe(404);
    expect((await a.get("/admin/api/report/sessions/nope/explanation")).status).toBe(404);
  });
});

describe("GET /admin/api/report/price-list", () => {
  it("espone i costi Telnyx non ancora abbinati", async () => {
    const a = await adminAgent();
    const r = await a.get("/admin/api/report/price-list");
    expect(typeof r.body.unmatchedCostRecords).toBe("number");
  });
});
