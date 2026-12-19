/** Regression tests for the code-review findings (atomicity, ownership of state, rollbacks, copy). */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { saveCallToken, setVoiceContext, getCallToken } from "../../src/channels/voice-context";
import { conflictReportReply } from "../../src/channels/templates";
import { startOperation } from "../../src/metering";
import { openOp } from "../../src/domain/metering";
import {
  acceptAlternative,
  recordExternalEvent,
  removeExternalEvent,
  reportConflict,
  updateExternalEvent,
} from "../../src/domain";
import { runTx } from "../../src/domain/tx";
import { loadConversation, saveScope } from "../../src/agent/state";
import { migrateOnce, checkFor, delegate, gestoreActor, optionState, search, bookingOfSearch, answer, slot, plus } from "../domain/helpers";
import { legacyReportConflict } from "../domain/legacy-conflict";
import { app, as, closeDb, confirmedSessionCookie, db, lastEmailCode, World } from "./helpers";

const worlds: World[] = [];
const world = () => {
  const w = new World();
  worlds.push(w);
  return w;
};
beforeAll(async () => {
  await migrateOnce();
  env.TELNYX_TOOLS_SECRET = "review-fixes-secret";
});
afterAll(async () => {
  for (const w of worlds) await w.cleanup();
  await closeDb();
});

const { externalEvents, bookings, operations, users, authMethods } = schema;

/** Temporary trigger that raises for one specific row, to force a failure late in a transaction. */
async function failOn(table: string, name: string, condition: string, fn: () => Promise<void>) {
  await db.execute(sql.raw(`create or replace function ${name}_fn() returns trigger language plpgsql as $$ begin if ${condition} then raise exception 'forced %', '${name}'; end if; return new; end $$`));
  await db.execute(sql.raw(`create trigger ${name} before insert on ${table} for each row execute function ${name}_fn()`));
  try {
    await fn();
  } finally {
    await db.execute(sql.raw(`drop trigger if exists ${name} on ${table}`));
    await db.execute(sql.raw(`drop function if exists ${name}_fn()`));
  }
}

describe("1. updateExternalEvent is atomic and does not arbitrate the window that stays busy", () => {
  it("editing a note on a delegated slot never auto-commits a booking in between", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const t = slot(10, 20);
    const actor = gestoreActor(s.gestoreId);
    await delegate(s, f.id, t);
    const ev = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: t, to: plus(t, 90), actor });
    const p = await w.player({ order: [f.id], auto: true });
    const sr = await search(p.id, t);
    expect((await optionState(sr.id, f.id))?.state).toBe("external");

    const r = await updateExternalEvent({ eventId: ev.eventId!, from: t, to: plus(t, 90), kind: "busy", note: "nuova nota", actor });
    expect(r.status).toBe("applied");
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
    expect((await optionState(sr.id, f.id))?.state).toBe("external");
    const evs = await db.select().from(externalEvents).where(eq(externalEvents.fieldId, f.id));
    expect(evs.filter((e) => !e.releasedAt)).toHaveLength(1);
    expect(evs.find((e) => e.id === ev.eventId)?.releasedAt).toBeTruthy();
  });

  it("a failure while recording the replacement keeps the original block", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const t = slot(11, 20);
    const actor = gestoreActor(s.gestoreId);
    const ev = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: t, to: plus(t, 90), actor });
    await failOn("events_audit", "trg_fail_upd_ev", `new.type = 'external.booking.recorded' and new.payload->>'replaces' = '${ev.eventId}'`, async () => {
      await expect(updateExternalEvent({ eventId: ev.eventId!, from: plus(t, 30), to: plus(t, 120), kind: "busy", actor })).rejects.toThrow();
    });
    const rows = await db.select().from(externalEvents).where(eq(externalEvents.fieldId, f.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.releasedAt).toBeNull();
    expect(rows[0]!.startAt.getTime()).toBe(t.getTime());
  });

  it("PATCH route uses it and replaces the event", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const t = slot(12, 20);
    const g = s.gestoreId;
    const ev = await as(g).post("/api/gestore/external-events").send({ fieldId: f.id, from: t.toISOString(), to: plus(t, 90).toISOString() });
    expect(ev.status).toBe(201);
    const p = await as(g).patch(`/api/gestore/external-events/${ev.body.eventId}`).send({ to: plus(t, 120).toISOString() });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ status: "applied", replacedEventId: ev.body.eventId });
  });
});

describe("7. removing an event only reopens options nothing else still occupies", () => {
  it("an option under two overlapping events stays untouched when one is released", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const t = slot(13, 20);
    const actor = gestoreActor(s.gestoreId);
    const e1 = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: t, to: plus(t, 90), actor });
    const e2 = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: plus(t, 30), to: plus(t, 120), actor });
    // a second structure keeps the search open (a search with nothing pending would be closed already)
    const s2 = await w.structure();
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f.id, f2.id] });
    const sr = await search(p.id, t);
    const before = await optionState(sr.id, f.id);
    expect(before?.state).toBe("external");

    const r1 = await removeExternalEvent(e1.eventId!, actor);
    expect(r1).toMatchObject({ status: "applied", reopenedOptions: 0 });
    const after = await optionState(sr.id, f.id);
    expect(after?.state).toBe("external");
    expect(after?.updatedAt.getTime()).toBe(before!.updatedAt.getTime());

    const r2 = await removeExternalEvent(e2.eventId!, actor);
    expect(r2).toMatchObject({ status: "applied", reopenedOptions: 1 });
  });
});

describe("3. acceptAlternative only accepts what proposeAlternatives offers", () => {
  it("rejects a field outside the snapshot, an excluded one and the reporting structure", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const s3 = await w.structure();
    const f1 = await w.field(s1.id, { priceCents: 10000 });
    const f2 = await w.field(s2.id, { priceCents: 9000 });
    const f3 = await w.field(s3.id, { priceCents: 8000 });
    const start = slot(14, 20);
    for (const [s, f] of [[s1, f1], [s2, f2], [s3, f3]] as const) await delegate(s, f.id, start);
    const p = await w.player({ order: [f1.id, f2.id], excluded: [f3.id], auto: true });
    const sr = await search(p.id, start);
    const b = await bookingOfSearch(sr.id);
    expect(b?.fieldId).toBe(f1.id);
    await legacyReportConflict({ bookingId: b!.id, reason: "already_busy", actor: gestoreActor(s1.gestoreId) });

    expect(await acceptAlternative({ bookingId: b!.id, fieldId: f3.id, userId: p.id, authorized: true })).toEqual({ status: "not_offered" });
    expect(await acceptAlternative({ bookingId: b!.id, fieldId: f1.id, userId: p.id, authorized: true })).toEqual({ status: "not_offered" });
    expect(await acceptAlternative({ bookingId: b!.id, fieldId: randomUUID(), userId: p.id, authorized: true })).toEqual({ status: "not_offered" });
    expect((await db.select().from(bookings).where(eq(bookings.id, b!.id)))[0]!.status).toBe("CONFLICT_REPORTED");
    const ok = await acceptAlternative({ bookingId: b!.id, fieldId: f2.id, userId: p.id, authorized: true });
    expect(ok.status).toBe("replaced");
  });

  it("HTTP: a non-offered field is a 409", async () => {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    // un'alternativa vera nella ricerca (senza, il conflitto si chiude subito); f2 non e' tra quelle offerte
    const s3 = await w.structure();
    const f3 = await w.field(s3.id);
    const start = slot(15, 20);
    await delegate(s1, f1.id, start);
    await delegate(s3, f3.id, start);
    const p = await w.player({ order: [f1.id, f3.id], excluded: [f2.id], auto: true });
    const b = await bookingOfSearch((await search(p.id, start)).id);
    await legacyReportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s1.gestoreId) });
    const r = await as(p.id).post(`/api/bookings/${b!.id}/alternatives/accept`).send({ fieldId: f2.id, authorized: true });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("not_offered");
  });
});

describe("4. email change is applied only after OTP verification", () => {
  it("users.email stays until the code is verified; a taken address at verify time is a 409", async () => {
    const w = world();
    const p = await w.player();
    const [before] = await db.select().from(users).where(eq(users.id, p.id));
    const next = `nuova-${randomUUID().slice(0, 8)}@test.local`;
    const req = await request(app).post("/api/auth/email/otp/request").set("Cookie", await confirmedSessionCookie(p.id)).send({ email: next });
    expect(req.status).toBe(200);
    expect((await db.select().from(users).where(eq(users.id, p.id)))[0]!.email).toBe(before!.email);
    const code = lastEmailCode(next);
    expect(code).toBeTruthy();

    const bad = await as(p.id).post("/api/auth/email/otp/verify").send({ code: code === "000000" ? "111111" : "000000" });
    expect(bad.status).toBe(400);
    expect((await db.select().from(users).where(eq(users.id, p.id)))[0]!.email).toBe(before!.email);

    const ok = await as(p.id).post("/api/auth/email/otp/verify").send({ code });
    expect(ok.status).toBe(200);
    const [after] = await db.select().from(users).where(eq(users.id, p.id));
    expect(after).toMatchObject({ email: next });
    expect(after!.emailVerifiedAt).toBeTruthy();
  });

  it("someone else takes the address between request and verify -> 409 email_in_use, email unchanged", async () => {
    const w = world();
    const p = await w.player();
    const other = await w.player();
    const next = `race-${randomUUID().slice(0, 8)}@test.local`;
    expect((await request(app).post("/api/auth/email/otp/request").set("Cookie", await confirmedSessionCookie(p.id)).send({ email: next })).status).toBe(200);
    const code = lastEmailCode(next);
    await db.update(users).set({ email: next }).where(eq(users.id, other.id));
    const r = await as(p.id).post("/api/auth/email/otp/verify").send({ code });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("email_in_use");
    expect((await db.select().from(users).where(eq(users.id, p.id)))[0]!.email).not.toBe(next);
  });
});

describe("5. metering operations written during a domain transaction roll back with it", () => {
  it("startOperation/openOp through the tx leave no row after a rollback", async () => {
    const w = world();
    const p = await w.player();
    await expect(
      runTx(async (c) => {
        await startOperation({ type: "search", userId: p.id }, c.tx);
        await openOp("booking_commit", { userId: p.id }, c.tx);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await db.select().from(operations).where(eq(operations.userId, p.id))).toHaveLength(0);
  });

  it("createSearch failing late leaves no orphan search operation", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id] });
    await failOn("events_audit", "trg_fail_search", `new.type = 'search.created' and new.actor_user_id = '${p.id}'`, async () => {
      await expect(search(p.id, slot(16, 20))).rejects.toThrow();
    });
    expect(await db.select().from(operations).where(and(eq(operations.userId, p.id), eq(operations.type, "search")))).toHaveLength(0);
  });

  it("a booking commit that fails leaves no booking_commit/booking_notice operation", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const t = slot(17, 20);
    await delegate(s, f.id, t);
    const p = await w.player({ order: [f.id], auto: true });
    await failOn("notifications_outbox", "trg_fail_commit", `new.kind = 'player.booked' and new.user_id = '${p.id}'`, async () => {
      await expect(search(p.id, t)).rejects.toThrow();
    });
    expect(await db.select().from(bookings).where(eq(bookings.fieldId, f.id))).toHaveLength(0);
    const ops = await db.select().from(operations).where(eq(operations.structureId, s.id));
    expect(ops.filter((o) => o.type === "booking_commit" || o.type === "booking_notice")).toHaveLength(0);
  });
});

describe("6. DELETE /me/auth-methods/:id cannot remove the last method concurrently", () => {
  it("two concurrent deletes: exactly one succeeds, one is 409", async () => {
    const w = world();
    const p = await w.player();
    const [a, b] = await db
      .insert(authMethods)
      .values([
        { userId: p.id, type: "password", passwordHash: "x" },
        { userId: p.id, type: "google", googleSub: `sub-${randomUUID()}` },
      ])
      .returning();
    const [r1, r2] = await Promise.all([
      as(p.id).delete(`/api/me/auth-methods/${a!.id}`),
      as(p.id).delete(`/api/me/auth-methods/${b!.id}`),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(await db.select().from(authMethods).where(eq(authMethods.userId, p.id))).toHaveLength(1);
  });
});

describe("8. PUT /gestore/structure drops coordinatesVerified when the coordinates change", () => {
  it("changed lat/lng -> false; unrelated edit or same coordinates -> unchanged", async () => {
    const w = world();
    const s = await w.structure();
    const g = s.gestoreId;
    // Le coordinate dei test world sono sparse per il mondo; l'API accetta solo l'Italia.
    await db.update(schema.structures).set({ lat: 41.9, lng: 12.5 }).where(eq(schema.structures.id, s.id));
    const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, s.id));
    expect(row!.coordinatesVerified).toBe(true);
    const same = await as(g).put(`/api/gestore/structure?structureId=${s.id}`).send({ name: s.name, lat: row!.lat, lng: row!.lng });
    expect(same.status).toBe(200);
    expect(same.body.structure.coordinatesVerified).toBe(true);
    const moved = await as(g).put(`/api/gestore/structure?structureId=${s.id}`).send({ lat: row!.lat! + 0.01 });
    expect(moved.status).toBe(200);
    expect(moved.body.structure.coordinatesVerified).toBe(false);
  });
});

describe("9. conflict callback replies depend on the reportConflict result", () => {
  it("applied / duplicate / booking_not_active / forbidden render different messages", async () => {
    const w = world();
    const s = await w.structure();
    const other = await w.structure();
    const f = await w.field(s.id);
    const t = slot(18, 20);
    await delegate(s, f.id, t);
    const p = await w.player({ order: [f.id], auto: true });
    const b = await bookingOfSearch((await search(p.id, t)).id);

    const key = `k-${randomUUID()}`;
    const forbidden = await reportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(other.gestoreId) });
    expect(forbidden).toMatchObject({ status: "rejected", reason: "forbidden" });
    const applied = await reportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s.gestoreId), idempotencyKey: key });
    expect(applied.status).toBe("applied");
    const dup = await reportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s.gestoreId), idempotencyKey: key });
    expect(dup.status).toBe("duplicate");
    await db.update(bookings).set({ status: "CANCELLED", cancelReason: "player" }).where(eq(bookings.id, b!.id));
    const inactive = await reportConflict({ bookingId: b!.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(s.gestoreId) });
    expect(inactive).toMatchObject({ status: "rejected", reason: "booking_not_active" });

    const brand = { agentName: "Agentina" } as never;
    const texts = [applied, dup, inactive, forbidden].map((r) => conflictReportReply(r, brand));
    expect(texts[0]).toContain("Agentina");
    expect(new Set(texts).size).toBe(4);
    expect(texts[2]).toMatch(/non è più attiva/);
  });
});

describe("10. the session cookie slides together with the DB expiry", () => {
  it("re-issues cc_session with the same attributes once the expiry was extended", async () => {
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send({
      firstName: "Sliding",
      lastName: "Test",
      email: `slide-${randomUUID().slice(0, 8)}@test.local`,
      password: "una-password-lunga-123",
      terms: true,
    });
    expect(reg.status).toBe(201);
    const first = (reg.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("cc_session="))!;
    const fresh = await agent.get("/api/me");
    expect(fresh.status).toBe(200);
    expect(fresh.headers["set-cookie"]).toBeUndefined();

    await db.update(schema.sessions).set({ lastSeenAt: new Date(Date.now() - 3600_000) }).where(eq(schema.sessions.userId, reg.body.user?.id ?? reg.body.id));
    const slid = await agent.get("/api/me");
    expect(slid.status).toBe(200);
    const again = (slid.headers["set-cookie"] as unknown as string[] | undefined)?.find((c) => c.startsWith("cc_session="));
    expect(again).toBeTruthy();
    expect(again).toMatch(/Max-Age=2592000/);
    expect(again).toMatch(/HttpOnly/);
    expect(again!.split(";")[0]).toBe(first.split(";")[0]);
  });
});

describe("2. record-structure-response stores the result only after answerCheck succeeded", () => {
  it("a failed answerCheck can be retried; the replay afterwards is a duplicate", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const t = slot(19, 20);
    const p = await w.player({ order: [f.id] });
    await search(p.id, t);
    const check = (await checkFor(f.id, t))!;
    const [ob] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.request", structureId: s.id, channel: "phone", payload: { checkId: check.id } })
      .returning();
    const callControlId = `v3:${randomUUID()}`;
    const token = randomUUID().replace(/-/g, "");
    await setVoiceContext(callControlId, { outboxId: ob!.id, kind: "check.request", structureIds: [s.id] });
    await saveCallToken(token, { callControlId, outboxId: ob!.id, result: null });
    const post = () =>
      request(app)
        .post("/webhooks/telnyx/assistant/tools/record-structure-response")
        .set("Authorization", `Bearer ${env.TELNYX_TOOLS_SECRET}`)
        .set("Content-Type", "application/json")
        .set("x-call-token", token)
        .send(JSON.stringify({ availability: "available" }));

    await failOn("events_audit", "trg_fail_voice", `new.type = 'availability.check.answered' and new.entity_id = '${check.id}'`, async () => {
      expect((await post()).status).toBe(500);
    });
    expect((await getCallToken(token))?.result).toBeNull();

    const ok = await post();
    expect(ok.status).toBe(200);
    expect(ok.body.duplicate).toBeUndefined();
    expect((await getCallToken(token))?.result).toMatchObject({ availability: "available" });
    expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!.status).toBe("ANSWERED");

    const again = await post();
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
  });
});

describe("REST «Annulla la prenotazione» (POST /bookings/:id/alternatives/decline)", () => {
  async function conflicted(day: number) {
    const w = world();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const start = slot(day, 20);
    await delegate(s1, f1.id, start);
    await delegate(s2, f2.id, start);
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    return { w, s1, p, b };
  }

  it("200 and the booking is CANCELLED; idempotent; cancelledAfterConflict in both booking responses; the chat loses the notice and gets a note", async () => {
    const x = await conflicted(40);
    await legacyReportConflict({ bookingId: x.b.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(x.s1.gestoreId) });
    // the chat holds the notice of the problem
    const conv = await loadConversation("pwa", x.p.id, { id: x.p.id, role: "player" });
    conv.scope.proposals.c1 = { kind: "conflict", id: "c1", bookingId: x.b.id, createdAt: new Date().toISOString() };
    await saveScope(conv);

    const r1 = await as(x.p.id).post(`/api/bookings/${x.b.id}/alternatives/decline`).send({});
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({ status: "declined" });
    expect((await db.select().from(bookings).where(eq(bookings.id, x.b.id)))[0]!.status).toBe("CANCELLED");
    const r2 = await as(x.p.id).post(`/api/bookings/${x.b.id}/alternatives/decline`).send({});
    expect(r2.status).toBe(200);

    const one = await as(x.p.id).get(`/api/bookings/${x.b.id}`);
    expect(one.body.booking).toMatchObject({ status: "CANCELLED", cancelledAfterConflict: true });
    const list = await as(x.p.id).get("/api/bookings");
    expect(list.body.bookings.find((b: { id: string }) => b.id === x.b.id)).toMatchObject({ cancelledAfterConflict: true });

    const [row] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conv.id));
    const scope = (row!.scope as { agent: { proposals: Record<string, unknown>; notes: string[] } }).agent;
    expect(Object.keys(scope.proposals)).toEqual([]);
    expect(scope.notes.join(" ")).toContain("pagina della prenotazione");
  });

  it("409 when the booking is not in conflict, 404 for another player's booking", async () => {
    const x = await conflicted(41);
    expect((await as(x.p.id).post(`/api/bookings/${x.b.id}/alternatives/decline`).send({})).status).toBe(409);
    await legacyReportConflict({ bookingId: x.b.id, reason: "other", details: "Campo non disponibile", actor: gestoreActor(x.s1.gestoreId) });
    const other = await x.w.player({});
    expect((await as(other.id).post(`/api/bookings/${x.b.id}/alternatives/decline`).send({})).status).toBe(404);
    expect((await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking.cancelledAfterConflict).toBe(false);
  });
});

describe("markBusy -> openConflict with no alternative", () => {
  it("an external occupation over a booking with no alternative cancels it at once (conflict declined, player told)", async () => {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(42, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], excluded: (await db.select({ id: schema.fields.id }).from(schema.fields)).map((r) => r.id).filter((id) => id !== f.id), auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    const ev = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: start, to: plus(start, 90), actor: gestoreActor(s.gestoreId) });
    expect(ev).toMatchObject({ status: "applied", conflictBookingIds: [b.id] });
    expect((await db.select().from(bookings).where(eq(bookings.id, b.id)))[0]!.status).toBe("CANCELLED");
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, b.id));
    expect(cf!.status).toBe("declined");
    const notes = await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.kind, "player.conflict"), eq(schema.notificationsOutbox.bookingId, b.id)));
    expect(notes).toHaveLength(1);
    expect((notes[0]!.payload as { alternatives: number }).alternatives).toBe(0);
  });
});
