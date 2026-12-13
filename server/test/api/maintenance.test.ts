import request from "supertest";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { getMaintenance, setMaintenance } from "../../src/domain/maintenance";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { totp } from "../../src/http/totp";
import { envDefaults } from "../../src/domain/settings";
import { resetConfig } from "../domain/helpers";
import { app, as, closeDb, db, World } from "./helpers";

const world = new World();

async function adminAgent() {
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  const m = await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
  expect(m.status).toBe(200);
  return agent;
}

const clean = async () => {
  await db.execute(sql`update admin_settings set values = '{}'::jsonb, version = 1, maintenance_player = false, maintenance_gestore = false where id = 1`);
  setMaintenance({ player: false, gestore: false });
  resetConfig();
};

beforeAll(clean);
beforeEach(() => resetAdminLockouts());
afterEach(clean);
afterAll(async () => {
  await clean();
  await world.cleanup();
  await closeDb();
});

describe("manutenzione per ruolo (API)", () => {
  it("GET /api/status e' pubblico e riflette gli interruttori", async () => {
    expect((await request(app).get("/api/status")).body).toEqual({ player: false, gestore: false });
    setMaintenance({ player: true, gestore: false });
    const r = await request(app).get("/api/status");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ player: true, gestore: false });
  });

  it("il giocatore in manutenzione riceve 503 su API, chat, eventi e conflitto; il gestore passa", async () => {
    const s = await world.structure();
    const p = await world.player({});
    setMaintenance({ player: true, gestore: false });
    for (const path of ["/api/catalog", "/api/searches/active", "/api/chat/history", "/api/events"]) {
      const r = await as(p.id).get(path);
      expect(r.status, path).toBe(503);
      expect(r.body).toEqual({ error: "maintenance" });
    }
    expect((await as(p.id).post("/api/events/presence?tab=x&visible=1")).status).toBe(503);
    expect((await as(p.id).post(`/api/bookings/${p.id}/conflict`).send({})).status).toBe(503);
    // il gestore non e' fermo
    expect((await as(s.gestoreId).get("/api/gestore/checks")).status).not.toBe(503);
  });

  it("il gestore in manutenzione riceve 503 sul portale; il giocatore passa", async () => {
    const s = await world.structure();
    const p = await world.player({});
    setMaintenance({ player: false, gestore: true });
    const r = await as(s.gestoreId).get("/api/gestore/checks");
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: "maintenance" });
    expect((await as(s.gestoreId).get("/api/chat/history")).status).toBe(503);
    expect((await as(p.id).get("/api/catalog")).status).toBe(200);
  });

  it("restano aperti: /me, logout, status, anonimi (401 come sempre); l'accesso funziona", async () => {
    const p = await world.player({});
    setMaintenance({ player: true, gestore: true });
    expect((await as(p.id).get("/api/me")).status).toBe(200);
    expect((await as(p.id).post("/api/auth/logout")).status).toBe(200);
    expect((await as(p.id).get("/api/status")).status).toBe(200);
    expect((await request(app).get("/api/catalog")).status).toBe(401);
    const bad = await request(app).post("/api/auth/login").send({ email: "nessuno@test.local", password: "sbagliata123" });
    expect(bad.status).toBe(401);
  });

  it("la registrazione del ruolo e' bloccata (503), l'altra no", async () => {
    setMaintenance({ player: true, gestore: false });
    const reg = await request(app).post("/api/auth/register").send({});
    expect(reg.status).toBe(503);
    expect(reg.body).toEqual({ error: "maintenance" });
    expect((await request(app).post("/api/gestore/register").send({})).status).toBe(400);
    setMaintenance({ player: false, gestore: true });
    expect((await request(app).post("/api/gestore/register").send({})).status).toBe(503);
    expect((await request(app).post("/api/auth/register").send({})).status).toBe(400);
  });

  it("l'admin non e' mai fermato e salva gli interruttori con le impostazioni", async () => {
    setMaintenance({ player: true, gestore: true });
    const agent = await adminAgent();
    const g = await agent.get("/admin/api/settings");
    expect(g.status).toBe(200);
    expect(g.body.maintenance).toEqual({ player: false, gestore: false });
    const r = await agent.put("/admin/api/settings").send({ ...envDefaults(), version: g.body.version, maintenance: { player: true, gestore: false } });
    expect(r.status).toBe(200);
    expect(r.body.maintenance).toEqual({ player: true, gestore: false });
    expect(getMaintenance()).toEqual({ player: true, gestore: false });
    expect((await agent.get("/admin/api/settings")).body.maintenance).toEqual({ player: true, gestore: false });
    // senza `maintenance` nel corpo gli interruttori restano
    const r2 = await agent.put("/admin/api/settings").send({ ...envDefaults(), version: r.body.version });
    expect(r2.body.maintenance).toEqual({ player: true, gestore: false });
    const off = await agent.put("/admin/api/settings").send({ ...envDefaults(), version: r2.body.version, maintenance: { player: false, gestore: false } });
    expect(off.body.maintenance).toEqual({ player: false, gestore: false });
    expect(getMaintenance()).toEqual({ player: false, gestore: false });
  });
});
