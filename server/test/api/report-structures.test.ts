/**
 * Trello #115: GET /admin/api/report/structures. Operazioni e prenotazioni inserite a mano in una finestra di date lontana (2032),
 * cosi' i test non si mescolano con le altre suite che usano lo stesso database.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { totp } from "../../src/http/totp";
import { app, closeDb, db, World, plus } from "./helpers";
import { insertBooking } from "../domain/helpers";
import { schema } from "../../src/db/client";

const { operations, usageEvents, bookings } = schema;

const w = new World();
const opIds: string[] = [];
const window = "from=2032-05-01&to=2032-05-31&dataMode=real";
const at = (d: number) => new Date(Date.UTC(2032, 4, d, 10));

afterAll(async () => {
  if (opIds.length) {
    await db.delete(usageEvents).where(inArray(usageEvents.operationId, opIds));
    await db.delete(operations).where(inArray(operations.id, opIds));
  }
  await w.cleanup();
  await closeDb();
});
beforeAll(async () => {
  const { migrateOnce } = await import("../domain/helpers");
  await migrateOnce();
});
beforeEach(() => resetAdminLockouts());

async function adminAgent() {
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
  return agent;
}

async function usage(structureId: string | null, actorRole: "player" | "gestore", e: { provider: "openai" | "telnyx_whatsapp"; metric: string; model?: string; cost: number | null; missing?: boolean }) {
  const [op] = await db
    .insert(operations)
    .values({ type: "conversation_free", actorRole, structureId, dataMode: "real", startedAt: at(10) })
    .returning({ id: operations.id });
  opIds.push(op!.id);
  await db.insert(usageEvents).values({
    operationId: op!.id,
    provider: e.provider,
    metric: e.metric,
    quantity: 1,
    unit: "x",
    model: e.model ?? null,
    costMicros: e.cost,
    missing: e.missing ?? false,
    providerRef: `rs-${randomUUID()}`,
    dataMode: "real",
  });
}

describe("GET /admin/api/report/structures", () => {
  it("richiede l'accesso admin", async () => {
    expect((await request(app).get("/admin/api/report/structures")).status).toBe(401);
  });

  it("somma AI dei giocatori, WhatsApp messaggi e template per struttura; il non attribuito resta a parte; i costi mancanti fuori dai totali", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const b = await insertBooking(w, s, f.id, plus(new Date(), 60 * 24));
    await db.update(bookings).set({ createdAt: at(12) }).where(inArray(bookings.id, [b.id]));

    await usage(s.id, "player", { provider: "openai", metric: "input_tokens", cost: 1000 });
    await usage(s.id, "gestore", { provider: "openai", metric: "input_tokens", cost: 7777 }); // AI del gestore: fuori dalla colonna
    await usage(s.id, "player", { provider: "openai", metric: "input_tokens", cost: null, missing: true });
    await usage(s.id, "player", { provider: "telnyx_whatsapp", metric: "message_out", model: "session", cost: 300 });
    await usage(s.id, "player", { provider: "telnyx_whatsapp", metric: "message_out", model: "template", cost: 500 });
    await usage(null, "player", { provider: "openai", metric: "input_tokens", cost: 40 });

    const res = await (await adminAgent()).get(`/admin/api/report/structures?${window}`);
    expect(res.status).toBe(200);
    const row = res.body.rows.find((r: { structureId: string }) => r.structureId === s.id);
    expect(row).toMatchObject({ name: s.name, bookings: 1, playerAiMicros: 1000, whatsappMessageMicros: 300, whatsappTemplateMicros: 500, totalMicros: 1800, missingEvents: 1 });
    expect(res.body.unattributed).toMatchObject({ structureId: null, bookings: 0, playerAiMicros: 40, totalMicros: 40 });
    expect(res.body.totals).toMatchObject({ bookings: 1, playerAiMicros: 1040, whatsappMessageMicros: 300, whatsappTemplateMicros: 500, totalMicros: 1840, missingEvents: 1 });
  });

  it("fuori dal periodo non conta", async () => {
    const res = await (await adminAgent()).get("/admin/api/report/structures?from=2032-07-01&to=2032-07-31&dataMode=real");
    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([]);
    expect(res.body.totals.totalMicros).toBe(0);
  });
});
