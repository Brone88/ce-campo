import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { totp } from "../../src/http/totp";
import { app, as, closeDb, db, World } from "./helpers";

async function adminAgent() {
  const agent = request.agent(app);
  const l = await agent.post("/admin/api/auth/login").send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  expect(l.status).toBe(200);
  const m = await agent.post("/admin/api/auth/mfa").send({ mfaToken: l.body.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) });
  expect(m.status).toBe(200);
  return agent;
}

const w = new World();
beforeEach(() => resetAdminLockouts());
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const ids = (r: { body: { players: Array<{ id: string }> } }) => r.body.players.map((x) => x.id);

describe("admin players", () => {
  it("requires an admin session", async () => {
    const p = await w.player();
    expect((await request(app).get("/admin/api/players")).status).toBe(401);
    expect((await as(p.id).get("/admin/api/players")).status).toBe(403);
  });

  it("lists players only, searches by name/email/phone, and returns the plan", async () => {
    const p = await w.player();
    const s = await w.structure();
    const agent = await adminAgent();
    const r = await agent.get("/admin/api/players").query({ q: p.email });
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    expect(r.body.players[0]).toMatchObject({ id: p.id, name: p.name, email: p.email, phoneE164: p.phoneE164, plan: "trial" });
    expect(ids(await agent.get("/admin/api/players").query({ q: p.name }))).toContain(p.id);
    expect(ids(await agent.get("/admin/api/players").query({ q: p.phoneE164! }))).toContain(p.id);
    const all = await agent.get("/admin/api/players");
    expect(all.body.players.length).toBeLessThanOrEqual(50);
    expect(ids(all)).not.toContain(s.gestoreId);
    expect((await agent.get("/admin/api/players").query({ q: "%" })).body.total).toBe(0);
  });

  it("sets the plan, demotes WhatsApp on free, rejects bad input, 404/403 for a non-player", async () => {
    const p = await w.player();
    await db.insert(schema.channelLinks).values({ userId: p.id, provider: "whatsapp", externalUserId: `wa-${p.id}`, isPrimary: true });
    const agent = await adminAgent();
    const r = await agent.put(`/admin/api/players/${p.id}/plan`).send({ plan: "free" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: p.id, plan: "free" });
    expect(r.body.planChangedAt).not.toBeNull();
    const [link] = await db.select().from(schema.channelLinks).where(eq(schema.channelLinks.userId, p.id));
    expect(link).toMatchObject({ status: "active", isPrimary: false });
    expect((await as(p.id).get("/api/me/plan")).body).toMatchObject({ plan: "free", whatsappIncluded: false });
    expect((await as(p.id).get("/api/me")).body.playerPlan).toBe("free");
    expect((await agent.put(`/admin/api/players/${p.id}/plan`).send({ plan: "gold" })).status).toBe(400);
    const s = await w.structure();
    expect((await agent.put(`/admin/api/players/${s.gestoreId}/plan`).send({ plan: "paid" })).status).toBe(404);
    expect((await as(s.gestoreId).get("/api/me/plan")).status).toBe(403);
  });
});
