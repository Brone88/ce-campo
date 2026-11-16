import { randomUUID } from "node:crypto";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { saveCallToken, setVoiceContext } from "../../src/channels/voice-context";
import { app, bookingOfSearch, closeDb, db, slot, World } from "./helpers";
import { candidatesOf, checkFor, delegate, search } from "../domain/helpers";
import { getCallToken } from "../../src/channels/voice-context";

const SECRET = `test-secret-${randomUUID()}`;
const base = "/webhooks/telnyx/assistant/tools";
const world = new World();

beforeAll(() => {
  env.TELNYX_TOOLS_SECRET = SECRET;
});
afterAll(async () => {
  await world.cleanup();
  await closeDb();
});

const post = (path: string, token: string | null, body: unknown, bearer: string | null = SECRET) => {
  let r = request(app).post(`${base}/${path}`).set("Content-Type", "application/json");
  if (bearer) r = r.set("Authorization", `Bearer ${bearer}`);
  if (token) r = r.set("x-call-token", token);
  return r.send(JSON.stringify(body));
};

/** Una chiamata registrata: contesto + token, come dopo /init. */
async function callOf(opts: { outboxId?: string; kind?: string; structureIds?: string[]; userId?: string | null }) {
  const callControlId = `v3:${randomUUID()}`;
  const token = randomUUID().replace(/-/g, "");
  await setVoiceContext(callControlId, {
    outboxId: opts.outboxId,
    kind: opts.kind,
    structureIds: opts.structureIds,
    gestoreUserId: opts.userId ?? null,
  });
  await saveCallToken(token, { callControlId, outboxId: opts.outboxId, result: null });
  return { callControlId, token };
}

async function noticeScenario() {
  const s = await world.structure();
  const f = await world.field(s.id, { name: `Campo ${randomUUID().slice(0, 4)}` });
  const start = slot(10 + Math.floor(Math.random() * 300), 20);
  await delegate(s, f.id, start);
  const p = await world.player({ order: [f.id], auto: true });
  const { createSearch } = await import("../../src/domain");
  const r = await createSearch(p.id, { startAt: start });
  if (!r.ok) throw new Error("search failed");
  const booking = (await bookingOfSearch(r.search.id))!;
  const [row] = await db
    .insert(schema.notificationsOutbox)
    .values({ kind: "booking.notice", userId: s.gestoreId, structureId: s.id, bookingId: booking.id, payload: { bookingId: booking.id } })
    .returning();
  return { s, f, booking, outboxId: row!.id };
}

describe("assistant tools: autenticazione", () => {
  it("rifiuta bearer errato o assente, token mancante o sconosciuto", async () => {
    for (const path of ["report-conflict", "record-external-event"]) {
      expect((await post(path, "x", {}, "sbagliato")).status).toBe(401);
      expect((await post(path, "x", {}, null)).status).toBe(401);
      expect((await post(path, null, {})).status).toBe(400);
      const unknown = await post(path, "token-inesistente", { reason: "other" });
      expect(unknown.status).toBe(404);
      expect(unknown.body.error).toBe("CALL_NOT_FOUND");
    }
  });
});

describe("report-conflict", () => {
  it("booking.notice: la prenotazione diventa CONFLICT_REPORTED, la ripetizione e idempotente", async () => {
    const sc = await noticeScenario();
    const call = await callOf({ outboxId: sc.outboxId, kind: "booking.notice" });

    expect((await post("report-conflict", call.token, { reason: "boh" })).status).toBe(422);

    const ok = await post("report-conflict", call.token, { reason: "already_busy", details: "occupato da Stefano" });
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    expect(ok.body.message).toMatch(/^Segnalazione ricevuta\./);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id));
    expect(b!.status).toBe("CONFLICT_REPORTED");

    const again = await post("report-conflict", call.token, { reason: "already_busy" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ ok: true, duplicate: true });

    // audit del tool nell'operazione della chiamata
    const audits = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.entityId, sc.booking.id), eq(schema.eventsAudit.type, "voice.tool.report_conflict")));
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0]!.operationId).not.toBeNull();
    expect(audits[0]!.actorRole).toBe("gestore");
  });

  it("rifiuta una chiamata di verifica", async () => {
    const sc = await noticeScenario();
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: sc.s.gestoreId, structureId: sc.s.id, payload: { checkId: randomUUID() } })
      .returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call" });
    const r = await post("report-conflict", call.token, { reason: "closure" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("NOT_A_BOOKING_NOTICE_CALL");
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id));
    expect(b!.status).toBe("BOOKED");
  });

  it("rifiuta una chiamata in ingresso (senza prenotazione)", async () => {
    const s = await world.structure();
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    expect((await post("report-conflict", call.token, { reason: "other" })).status).toBe(409);
  });
});

describe("record-external-event", () => {
  async function inbound() {
    const s = await world.structure();
    const a = await world.field(s.id, { name: "Campo A" });
    const b = await world.field(s.id, { name: "Campo B" });
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    return { s, a, b, call };
  }
  const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));

  it("registra l'occupazione (nome senza distinzione maiuscole), orari Europe/Rome corretti con l'ora legale, idempotente", async () => {
    const { a, call } = await inbound();
    const body = { field_name: "campo a", date: "2037-07-15", from: "19:00", to: "20:30", note: "torneo" };
    const r = await post("record-external-event", call.token, body);
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.message).toContain("Campo A");
    const evs = await eventsOf(a.id);
    expect(evs).toHaveLength(1);
    expect(evs[0]!.startAt.toISOString()).toBe("2037-07-15T17:00:00.000Z"); // CEST
    expect(evs[0]!.endAt.toISOString()).toBe("2037-07-15T18:30:00.000Z");
    expect(evs[0]!.note).toBe("torneo");

    expect((await post("record-external-event", call.token, body)).body).toMatchObject({ ok: true, duplicate: true });
    expect(await eventsOf(a.id)).toHaveLength(1);
  });

  it("orario solare e giorno del cambio ora", async () => {
    const { b, call } = await inbound();
    await post("record-external-event", call.token, { field_id: b.id, date: "2037-01-15", from: "19:00", to: "20:00" });
    await post("record-external-event", call.token, { field_id: b.id, date: "2037-03-29", from: "10:00", to: "11:00" }); // dopo il cambio: CEST
    const evs = (await eventsOf(b.id)).map((e) => e.startAt.toISOString()).sort();
    expect(evs).toEqual(["2037-01-15T18:00:00.000Z", "2037-03-29T08:00:00.000Z"]);
  });

  it("nome ambiguo: chiede chiarimento elencando i campi e non scrive", async () => {
    const { a, b, call } = await inbound();
    const r = await post("record-external-event", call.token, { field_name: "campo", date: "2037-07-16", from: "19:00", to: "20:00" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: false, needs_clarification: true });
    expect(r.body.message).toContain("Campo A");
    expect(r.body.message).toContain("Campo B");
    expect(await eventsOf(a.id)).toHaveLength(0);
    expect(await eventsOf(b.id)).toHaveLength(0);
  });

  it("non risolve campi di altre strutture e valida i parametri", async () => {
    const { call } = await inbound();
    const other = await world.structure();
    const foreign = await world.field(other.id, { name: "Campo Altrui" });
    const r = await post("record-external-event", call.token, { field_id: foreign.id, date: "2037-07-16", from: "19:00", to: "20:00" });
    expect(r.body.ok).toBe(false);
    expect(await eventsOf(foreign.id)).toHaveLength(0);

    for (const bad of [
      { field_name: "Campo A", date: "16/07/2037", from: "19:00", to: "20:00" },
      { field_name: "Campo A", date: "2037-02-31", from: "19:00", to: "20:00" },
      { field_name: "Campo A", date: "2037-07-16", from: "25:00", to: "20:00" },
      { field_name: "Campo A", date: "2037-07-16", from: "19:00", to: "19:00" },
    ]) {
      expect((await post("record-external-event", call.token, bad)).status).toBe(422);
    }
  });

  it("funziona anche in una chiamata di verifica in uscita (struttura dall'outbox)", async () => {
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Unico" });
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: {} }).returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call" });
    const r = await post("record-external-event", call.token, { date: "2037-07-17", from: "21:00", to: "22:30" });
    expect(r.body.ok).toBe(true);
    expect(await eventsOf(f.id)).toHaveLength(1);
  });
});

describe("record-structure-response: campo da scegliere (Trello #47)", () => {
  it("più campi voluti: senza nome o con nome ambiguo chiede chiarimento senza consumare il risultato; col nome registra il campo", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: `Alfa ${randomUUID().slice(0, 4)}` });
    const b = await world.field(s.id, { name: `Beta ${randomUUID().slice(0, 4)}` });
    const p = await world.player({ order: [a.id, b.id] });
    const t = slot(30 + Math.floor(Math.random() * 200), 20);
    await search(p.id, t);
    const check = (await checkFor(a.id, t))!;
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } })
      .returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    const state = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;

    for (const body of [{ availability: "available" }, { availability: "available", field_name: "Gamma" }]) {
      const r = await post("record-structure-response", call.token, body);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: false, needs_clarification: true, options: [a.name, b.name] });
      expect((await getCallToken(call.token))?.result).toBeNull();
      // the bare «sì» is recorded: the check waits for the field
      expect(await state()).toMatchObject({ status: "CHECKING", yesAt: expect.any(Date) });
    }

    const ok = await post("record-structure-response", call.token, { availability: "available", field_name: b.name.toLowerCase() });
    expect(ok.body).toMatchObject({ ok: true });
    expect(await state()).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: b.id });
    expect((await candidatesOf(check.id)).length).toBe(2);
  });

  it("un solo campo voluto: nessun field_name richiesto", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: `Solo ${randomUUID().slice(0, 4)}` });
    const b = await world.field(s.id, { name: `Altro ${randomUUID().slice(0, 4)}` });
    const p = await world.player({ order: [a.id], excluded: [b.id] });
    const t = slot(240 + Math.floor(Math.random() * 100), 20);
    await search(p.id, t);
    const check = (await checkFor(a.id, t))!;
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } })
      .returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    const r = await post("record-structure-response", call.token, { availability: "available" });
    expect(r.body.ok).toBe(true);
    expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]).toMatchObject({ status: "ANSWERED", fieldId: a.id });
  });

  it("un solo campo voluto: un nome di un campo che nessuno ha chiesto non registra quello voluto; il nome giusto sì", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: `Solo ${randomUUID().slice(0, 4)}` });
    const b = await world.field(s.id, { name: `Altro ${randomUUID().slice(0, 4)}` });
    const p = await world.player({ order: [a.id], excluded: [b.id] });
    const t = slot(350 + Math.floor(Math.random() * 100), 20);
    await search(p.id, t);
    const check = (await checkFor(a.id, t))!;
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } })
      .returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    const r = await post("record-structure-response", call.token, { availability: "available", field_name: b.name });
    expect(r.body).toMatchObject({ ok: false, needs_clarification: true, options: [a.name] });
    expect((await getCallToken(call.token))?.result).toBeNull();
    expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]).toMatchObject({ status: "CHECKING" });
    const ok = await post("record-structure-response", call.token, { availability: "available", field_name: a.name });
    expect(ok.body.ok).toBe(true);
  });

  it("fase choose_field: «non è più libero» ritira il sì (NO) e la chiamata registra", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: `Alfa ${randomUUID().slice(0, 4)}` });
    const b = await world.field(s.id, { name: `Beta ${randomUUID().slice(0, 4)}` });
    const p = await world.player({ order: [a.id, b.id] });
    const t = slot(460 + Math.floor(Math.random() * 100), 20);
    await search(p.id, t);
    const check = (await checkFor(a.id, t))!;
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } })
      .returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    expect((await post("record-structure-response", call.token, { availability: "available" })).body.needs_clarification).toBe(true);
    const no = await post("record-structure-response", call.token, { availability: "unavailable" });
    expect(no.body).toMatchObject({ ok: true, message: expect.stringContaining("registrata") });
    expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]).toMatchObject({ status: "ANSWERED", answer: "no" });
  });
});
