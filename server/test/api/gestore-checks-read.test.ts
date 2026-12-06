/** Trello #104 phase 1: pending count, started slots out of the list, single read, and the `ifUnanswered` answer over HTTP. */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../../src/db/client";
import { answerCheck } from "../../src/domain";
import { insertBooking, search } from "../domain/helpers";
import { moveCheckSlot } from "../domain/check-fixtures";
import { as, checkFor, closeDb, db, slot, World } from "./helpers";

afterAll(closeDb);

describe("GET /api/gestore/checks and /checks/:id", () => {
  it("pending: 100 rows but the real total; started slots are in neither; answered and all keep their shape without total", async () => {
    const w = new World();
    const s = await w.structure();
    await w.field(s.id);
    const base = Date.now() + 3 * 86_400_000;
    const rows = Array.from({ length: 105 }, (_, i) => ({ structureId: s.id, footballType: 5 as const, startAt: new Date(base + i * 60_000), endAt: new Date(base + i * 60_000 + 5_400_000) }));
    await db.insert(schema.availabilityChecks).values(rows);
    await db.insert(schema.availabilityChecks).values({ structureId: s.id, footballType: 5, startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 3_000_000) }); // started
    await db.insert(schema.availabilityChecks).values({ structureId: s.id, footballType: 5, status: "ANSWERED", answer: "no", startAt: new Date(base - 86_400_000), endAt: new Date(base - 86_400_000 + 5_400_000) });

    const pending = await as(s.gestoreId).get("/api/gestore/checks");
    expect(pending.status).toBe(200);
    expect(pending.body.checks).toHaveLength(100);
    expect(pending.body.total).toBe(105);
    expect(pending.body.checks.every((c: { status: string; startAt: string }) => c.status === "CHECKING" && new Date(c.startAt).getTime() > Date.now())).toBe(true);

    const answered = await as(s.gestoreId).get("/api/gestore/checks?status=answered");
    expect(answered.body.checks).toHaveLength(1);
    expect(answered.body).not.toHaveProperty("total");
    const all = await as(s.gestoreId).get("/api/gestore/checks?status=all");
    expect(all.body.checks).toHaveLength(100); // «all» is unchanged: still limited to 100, started slots included
    expect(all.body).not.toHaveProperty("total");
  });

  it("a gestore without structures gets total 0", async () => {
    const w = new World();
    const p = await w.player();
    const lone = await db.insert(schema.users).values({ role: "gestore", name: "Senza", email: `n-${randomUUID()}@test.local`, emailVerifiedAt: new Date(), phoneE164: `+39333${Math.floor(1000000 + Math.random() * 8999999)}`, phoneVerifiedAt: new Date() }).returning();
    const r = await as(lone[0]!.id).get("/api/gestore/checks");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ checks: [], total: 0 });
    expect(p.id).toBeTruthy();
  });

  it("single read: any status, same item as the list; 404 unknown, 403 for another manager's check, 404 bad id", async () => {
    const w = new World();
    const s = await w.structure();
    const other = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    const start = slot(400);
    await search(p.id, start);
    const check = (await checkFor(f.id, start))!;
    const listed = (await as(s.gestoreId).get("/api/gestore/checks")).body.checks.find((c: { id: string }) => c.id === check.id);
    const one = await as(s.gestoreId).get(`/api/gestore/checks/${check.id}`);
    expect(one.status).toBe(200);
    expect(one.body).toEqual({ check: listed });
    await answerCheck({ checkId: check.id, answer: "no", actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
    const closed = await as(s.gestoreId).get(`/api/gestore/checks/${check.id}`);
    expect(closed.body.check).toMatchObject({ id: check.id, status: "ANSWERED", answer: "no" });
    expect((await as(s.gestoreId).get(`/api/gestore/checks/${randomUUID()}`)).status).toBe(404);
    expect((await as(other.gestoreId).get(`/api/gestore/checks/${check.id}`)).status).toBe(403);
    expect((await as(s.gestoreId).get("/api/gestore/checks/not-a-uuid")).status).toBe(404);
  });
});

describe("onGrid nelle verifiche (Trello #117)", () => {
  it("true su uno slot della griglia ancorata, false su un ritaglio o su un orario fuori griglia; la griglia segue la prenotazione delle 18:00", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    await insertBooking(w, s, f.id, slot(405, 18));
    // 15:00-16:30 e' uno slot della griglia ancorata (non lo sarebbe dall'apertura); 15:30-17:00 no
    await search((await w.player({ order: [f.id] })).id, slot(405, 15));
    await search((await w.player({ order: [f.id] })).id, slot(405, 15, 30));
    const list = (await as(s.gestoreId).get("/api/gestore/checks")).body.checks as Array<{ startAt: string; onGrid?: boolean }>;
    expect(list.find((c) => c.startAt === slot(405, 15).toISOString())?.onGrid).toBe(true);
    expect(list.find((c) => c.startAt === slot(405, 15, 30).toISOString())?.onGrid).toBe(false);
  });
});

describe("POST /api/gestore/checks/:id/answer", () => {
  it("a started slot answers 409 stale and changes nothing; ifUnanswered after a yes pending its field answers 409 and keeps the yes", async () => {
    const w = new World();
    const s = await w.structure();
    const a = await w.field(s.id);
    await w.field(s.id);
    const p = await w.player({ order: [a.id] });
    const start = slot(401);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    const actor = { userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const };
    await answerCheck({ checkId: check.id, answer: "yes", actor });
    const st = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
    const before = await st();

    const guarded = await as(s.gestoreId).post(`/api/gestore/checks/${check.id}/answer`).send({ answer: "no", ifUnanswered: true });
    expect(guarded.status).toBe(409);
    expect(guarded.body.error).toBe("stale");
    expect(await st()).toEqual(before);

    // the slot starts: coherent move, so the refusal can only come from the clock guard
    await moveCheckSlot(check.id, new Date(Date.now() - 1000));
    const beforeLate = await st();
    const late = await as(s.gestoreId).post(`/api/gestore/checks/${check.id}/answer`).send({ answer: "no" });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("stale");
    expect(await st()).toEqual(beforeLate);
    expect(await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id))).toHaveLength(0);
  });

  it("control: a «no» on a slot moved the same way, with the start still ahead, is applied with its real effect", async () => {
    const w = new World();
    const s = await w.structure();
    const a = await w.field(s.id);
    const p = await w.player({ order: [a.id] });
    const start = slot(402);
    await search(p.id, start);
    const check = (await checkFor(a.id, start))!;
    await moveCheckSlot(check.id, new Date(Date.now() + 3_600_000));
    const r = await as(s.gestoreId).post(`/api/gestore/checks/${check.id}/answer`).send({ answer: "no" });
    expect(r.status).toBe(200);
    expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]).toMatchObject({ status: "ANSWERED", answer: "no" });
    expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.structureId, s.id))).length).toBeGreaterThan(0);
  });
});
