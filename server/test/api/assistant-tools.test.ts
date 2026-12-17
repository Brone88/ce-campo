import { randomUUID } from "node:crypto";
import request from "supertest";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addStructureNotice, createRecurringEvents, dayRange, domainCommands, installScheduler, recordExternalEvent, requestMove, runChangeRequestFallback, setDomainConfig } from "../../src/domain";
import { brand, env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { formatSlot } from "../../src/channels/templates";
import { recentActions, VOICE_SIDE_CHANNELS } from "../../src/channels/recent-actions";
import { getVoiceContext, saveCallToken, setVoiceContext, storeCallResult } from "../../src/channels/voice-context";
import { app, bookingOfSearch, closeDb, db, plus, slot, World } from "./helpers";
import { bookedSlot, candidatesOf, checkFor, closeSeen, delegate, outbox, search } from "../domain/helpers";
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

const hangups: { id: string; reason: string; at: Date }[] = [];
beforeEach(() => {
  hangups.length = 0;
  installScheduler({
    async scheduleVoiceHangup(id, _peer, at, reason) {
      hangups.push({ id, reason, at });
    },
  });
});
afterEach(() => installScheduler({ async scheduleVoiceHangup() {} }));

/** La World allontana ogni struttura nuova (0,0005° a oggetto): a fine file il campo del test esce dal raggio di 5 km. Questi scenari usano un raggio ampio e tengono solo le proprie strutture. */
const onlyStructures = async (keep: string[]) => {
  const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
  return { orderedStructureIds: keep, excludedStructureIds: everyone.filter((id) => !keep.includes(id)) };
};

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
  // un'alternativa in un'altra struttura: senza, un problema segnalato chiude subito la prenotazione
  const s2 = await world.structure();
  const f2 = await world.field(s2.id);
  await delegate(s2, f2.id, start);
  const p = await world.player({ order: [f.id, f2.id], auto: true, radiusKm: 40 });
  const { createSearch } = await import("../../src/domain");
  const r = await createSearch(p.id, { startAt: start }, await onlyStructures([s.id, s2.id]));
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
  it("booking.notice: la prenotazione si annulla subito (S3b), la ripetizione e idempotente", async () => {
    const sc = await noticeScenario();
    const call = await callOf({ outboxId: sc.outboxId, kind: "booking.notice" });

    expect((await post("report-conflict", call.token, { reason: "boh" })).status).toBe(422);

    // «Altro» senza motivo: l'assistente lo chiede, nessuna segnalazione e nessun riaggancio
    for (const body of [{ reason: "other" }, { reason: "other", details: "  " }]) {
      const ask = await post("report-conflict", call.token, body);
      expect(ask.status).toBe(200);
      expect(ask.body).toMatchObject({ ok: false, needs_clarification: true, message: "Qual è il motivo? E si può giocare lo stesso?" });
    }
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id)))[0]!.status).toBe("BOOKED");

    expect(hangups).toHaveLength(0);
    const ok = await post("report-conflict", call.token, { reason: "already_busy", details: "occupato da Stefano" });
    expect(ok.status).toBe(200);
    // segnalazione applicata: riaggancio di sicurezza tra ~90 s
    expect(hangups).toHaveLength(1);
    expect(hangups[0]).toMatchObject({ id: call.callControlId, reason: "outcome" });
    expect(hangups[0]!.at.getTime() - Date.now()).toBeGreaterThan(25_000);
    expect(ok.body.ok).toBe(true);
    expect(ok.body.message).toBe("Fatto: la prenotazione è annullata e il giocatore riceve il motivo.");
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id));
    expect(b!.status).toBe("CANCELLED");
    expect(b!.cancelReason).toBe("structure");

    const again = await post("report-conflict", call.token, { reason: "already_busy" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ ok: true, duplicate: true });
    // la ripetizione è un altro tool dopo l'esito: rinvia soltanto il riaggancio, sempre per "outcome"
    expect(hangups).toHaveLength(2);
    expect(hangups[1]).toMatchObject({ id: call.callControlId, reason: "outcome" });

    // audit del tool nell'operazione della chiamata
    const audits = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.entityId, sc.booking.id), eq(schema.eventsAudit.type, "voice.tool.report_conflict")));
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0]!.operationId).not.toBeNull();
    expect(audits[0]!.actorRole).toBe("gestore");
  });

  it("«altro» a voce: chiede se impedisce di giocare; non bloccante = avviso e prenotazione valida, bloccante = annullamento", async () => {
    const sc = await noticeScenario();
    const call = await callOf({ outboxId: sc.outboxId, kind: "booking.notice" });
    const ask = await post("report-conflict", call.token, { reason: "other", details: "le docce non funzionano" });
    expect(ask.body).toMatchObject({ ok: false, needs_clarification: true, message: "Si può giocare lo stesso, oppure impedisce di giocare?" });
    expect((await post("report-conflict", call.token, { reason: "other", details: "docce", blocking: "no" })).status).toBe(422);

    const note = await post("report-conflict", call.token, { reason: "other", details: "le docce non funzionano", blocking: false });
    expect(note.body).toMatchObject({ ok: true, message: "Va bene, avviso il giocatore. La prenotazione resta valida." });
    const [b1] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id));
    expect(b1!.status).toBe("BOOKED");
    const notes = await db.select().from(schema.notices).where(eq(schema.notices.bookingId, sc.booking.id));
    expect(notes.map((n) => n.text)).toEqual(["le docce non funzionano"]);

    const cancel = await post("report-conflict", call.token, { reason: "other", details: "campo allagato", blocking: true });
    expect(cancel.body).toMatchObject({ ok: true });
    const [b2] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id));
    expect(b2!.status).toBe("CANCELLED");
  });

  it("«altro» a voce senza `blocking` due volte: avviso (testo ≤ 300), mai annullamento; «true»/«false» come testo sono accettati", async () => {
    const sc = await noticeScenario();
    const call = await callOf({ outboxId: sc.outboxId, kind: "booking.notice" });
    const long = "docce rotte ".repeat(40);
    const first = await post("report-conflict", call.token, { reason: "other", details: long });
    expect(first.body).toMatchObject({ ok: false, needs_clarification: true });
    const second = await post("report-conflict", call.token, { reason: "other", details: long });
    expect(second.body).toMatchObject({ ok: true, message: "Ho avvisato il giocatore, la prenotazione resta valida. Se impedisce di giocare puoi annullarla dalla chat o dall'app." });
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id));
    expect(b!.status).toBe("BOOKED");
    const notes = await db.select().from(schema.notices).where(eq(schema.notices.bookingId, sc.booking.id));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.text.length).toBeLessThanOrEqual(300);
    expect(notes[0]!.text.length).toBeGreaterThan(290);

    const sc2 = await noticeScenario();
    const call2 = await callOf({ outboxId: sc2.outboxId, kind: "booking.notice" });
    expect((await post("report-conflict", call2.token, { reason: "other", details: "campo allagato", blocking: "false" })).body).toMatchObject({ ok: true, message: "Va bene, avviso il giocatore. La prenotazione resta valida." });
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc2.booking.id)))[0]!.status).toBe("BOOKED");
    const sc3 = await noticeScenario();
    const call3 = await callOf({ outboxId: sc3.outboxId, kind: "booking.notice" });
    expect((await post("report-conflict", call3.token, { reason: "other", details: "campo allagato", blocking: "true" })).body.ok).toBe(true);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc3.booking.id)))[0]!.status).toBe("CANCELLED");
  });

  it("chiamata di verifica con un gestore: report-conflict vale come in ingresso e senza find-booking non scrive; solo il giocatore di uno spostamento riceve 409", async () => {
    const sc = await noticeScenario();
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: sc.s.gestoreId, structureId: sc.s.id, payload: { checkId: randomUUID() } })
      .returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call" });
    const r = await post("report-conflict", call.token, { reason: "closure" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: false, error: "BOOKING_NOT_SELECTED", needs_clarification: true });
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, sc.booking.id));
    expect(b!.status).toBe("BOOKED");
    // la chiamata al giocatore resta esclusa
    const [prow] = await db.insert(schema.notificationsOutbox).values({ kind: "move.fallback_call", userId: sc.s.gestoreId, structureId: sc.s.id, payload: { requestId: randomUUID(), recipientRole: "player" } }).returning();
    const player = await callOf({ outboxId: prow!.id, kind: "move.fallback_call", structureIds: [sc.s.id] });
    const pr = await post("report-conflict", player.token, { reason: "closure" });
    expect(pr.status).toBe(409);
    expect(pr.body.error).toBe("NOT_A_GESTORE_CALL");
  });

  it("chiamata in ingresso senza find-booking: nessuna prenotazione selezionata (Trello #101)", async () => {
    const s = await world.structure();
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const r = await post("report-conflict", call.token, { reason: "already_busy" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: false, error: "BOOKING_NOT_SELECTED", needs_clarification: true, message: "Prima devo trovare la prenotazione. Di che giorno parli?" });
    // senza struttura riconosciuta
    const none = await callOf({ userId: s.gestoreId });
    expect((await post("report-conflict", none.token, { reason: "already_busy" })).status).toBe(403);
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

  it("kind: «closed» si registra chiuso, predefinito occupato, valore non valido rifiutato; il registro porta canale voice e struttura (D38)", async () => {
    const { s, a, b, call } = await inbound();
    const closed = await post("record-external-event", call.token, { field_id: a.id, date: "2037-08-15", from: "00:00", to: "23:59", kind: "closed" });
    expect(closed.body.ok).toBe(true);
    expect(closed.body.message).toContain("chiuso");
    expect((await eventsOf(a.id))[0]!.kind).toBe("closed");
    const busy = await post("record-external-event", call.token, { field_id: b.id, date: "2037-08-15", from: "19:00", to: "20:00" });
    expect(busy.body.message).toContain("occupato");
    expect((await eventsOf(b.id))[0]!.kind).toBe("busy");
    expect((await post("record-external-event", call.token, { field_id: b.id, date: "2037-08-16", from: "19:00", to: "20:00", kind: "boh" })).status).toBe(422);
    expect(await eventsOf(b.id)).toHaveLength(1);
    const audits = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, (await eventsOf(a.id))[0]!.id));
    expect(audits.find((x) => x.type === "external.booking.recorded")!.payload).toMatchObject({ channel: "voice", structureId: s.id, kind: "closed" });
  });

  it("ripetizione con un altro kind: risponde con quello registrato davvero", async () => {
    const { a, call } = await inbound();
    const body = { field_id: a.id, date: "2037-09-10", from: "15:00", to: "17:00" };
    await post("record-external-event", call.token, { ...body, kind: "closed" });
    const again = await post("record-external-event", call.token, { ...body, kind: "busy" });
    expect(again.body).toMatchObject({ ok: true, duplicate: true });
    expect(again.body.message).toContain("chiuso");
    expect((await eventsOf(a.id))).toHaveLength(1);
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
      expect(hangups).toHaveLength(0); // needs_clarification: la chiamata continua
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: false, needs_clarification: true, options: [a.name, b.name] });
      expect((await getCallToken(call.token))?.result).toBeNull();
      // the bare «sì» is recorded: the check waits for the field
      expect(await state()).toMatchObject({ status: "CHECKING", yesAt: expect.any(Date) });
    }

    const ok = await post("record-structure-response", call.token, { availability: "available", field_name: b.name.toLowerCase() });
    expect(ok.body).toMatchObject({ ok: true });
    expect(hangups).toEqual([{ id: call.callControlId, reason: "outcome", at: expect.any(Date) }]);
    expect(await state()).toMatchObject({ status: "ANSWERED", answer: "yes", fieldId: b.id });
    expect((await candidatesOf(check.id)).length).toBe(2);
    // the yes booked the first choice and no notice call follows: the answer says so, in one sentence
    const [bk] = await db.select().from(schema.bookings).where(eq(schema.bookings.searchId, (await db.select().from(schema.searches).where(eq(schema.searches.userId, p.id)))[0]!.id));
    expect(bk?.fieldId).toBe(b.id);
    expect(ok.body.message).toBe(`Prenotazione effettuata: ${b.name}, ${formatSlot(bk!.startAt, bk!.endAt)}, a nome di ${p.name}.`);
    expect(ok.body.message).not.toContain("Nessuna prenotazione confermata");
    // a replay (the first answer may have been lost) gets the same sentence again
    const replay = await post("record-structure-response", call.token, { availability: "available", field_name: b.name.toLowerCase() });
    expect(replay.body).toMatchObject({ ok: true, duplicate: true, message: ok.body.message });
    expect(await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.bookingId, bk!.id), eq(schema.notificationsOutbox.kind, "booking.notice")))).toHaveLength(0);
  });

  it("un sì che non prenota (il campo non è la prima scelta del giocatore) risponde ancora «Nessuna prenotazione confermata»", async () => {
    const s0 = await world.structure();
    const s = await world.structure();
    const f0 = await world.field(s0.id);
    const a = await world.field(s.id, { name: `Solo ${randomUUID().slice(0, 4)}` });
    const p = await world.player({ order: [f0.id, a.id], auto: false });
    const t = slot(100 + Math.floor(Math.random() * 100), 20);
    await search(p.id, t);
    const check = (await checkFor(a.id, t))!;
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } })
      .returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    const r = await post("record-structure-response", call.token, { availability: "available" });
    expect(r.body).toMatchObject({ ok: true, message: "Risposta registrata. Nessuna prenotazione confermata." });
  });

  /** Search over every field of the structure, then the unwanted candidates leave the check (the field stays active). */
  async function dropCandidates(checkId: string, fieldIds: string[]) {
    for (const f of fieldIds) {
      await db
        .update(schema.availabilityCheckFields)
        .set({ droppedAt: new Date(), droppedReason: "test" })
        .where(and(eq(schema.availabilityCheckFields.checkId, checkId), eq(schema.availabilityCheckFields.fieldId, f)));
    }
  }

  it("un solo campo voluto: nessun field_name richiesto", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: `Solo ${randomUUID().slice(0, 4)}` });
    const b = await world.field(s.id, { name: `Altro ${randomUUID().slice(0, 4)}` });
    const p = await world.player({ order: [a.id, b.id] });
    const t = slot(240 + Math.floor(Math.random() * 100), 20);
    await search(p.id, t);
    const check = (await checkFor(a.id, t))!;
    await dropCandidates(check.id, [b.id]);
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
    const p = await world.player({ order: [a.id, b.id] });
    const t = slot(350 + Math.floor(Math.random() * 100), 20);
    await search(p.id, t);
    const check = (await checkFor(a.id, t))!;
    await dropCandidates(check.id, [b.id]);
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

  async function checkCall(names: string[], wantedIdx: number[], day: number) {
    const s = await world.structure();
    const fs: Awaited<ReturnType<typeof world.field>>[] = [];
    for (const n of names) fs.push(await world.field(s.id, { name: n }));
    const p = await world.player({ order: fs.map((f) => f.id) });
    const t = slot(day + Math.floor(Math.random() * 40), 20);
    await search(p.id, t);
    const check = (await checkFor(fs[wantedIdx[0]!]!.id, t))!;
    await dropCandidates(check.id, fs.filter((_, i) => !wantedIdx.includes(i)).map((f) => f.id));
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } }).returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    const state = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
    return { s, fs, check, call, state };
  }

  it("record-structure-response su una chiamata di verifica funziona ancora (il 409 e' solo per lo spostamento)", async () => {
    const x = await checkCall([`Solo ${randomUUID().slice(0, 4)}`], [0], 820);
    const ok = await post("record-structure-response", x.call.token, { availability: "available" });
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    expect((await x.state()).status).toBe("ANSWERED");
  });

  it("nome tra tutti i campi: «Campo 10» non è «Campo 1»; un campo che nessuno ha chiesto non si registra", async () => {
    const tag = randomUUID().slice(0, 4);
    const x = await checkCall([`Campo ${tag} 1`, `Campo ${tag} 10`, `Campo ${tag} 2`], [0, 1], 560);
    // third field exists but nobody wants it
    const other = await post("record-structure-response", x.call.token, { availability: "available", field_name: `Campo ${tag} 2` });
    expect(other.body).toMatchObject({ ok: false, needs_clarification: true, options: [`Campo ${tag} 1`, `Campo ${tag} 10`] });
    expect((await x.state()).status).toBe("CHECKING");
    const ok = await post("record-structure-response", x.call.token, { availability: "available", field_name: `campo ${tag} 10` });
    expect(ok.body.ok).toBe(true);
    expect(await x.state()).toMatchObject({ status: "ANSWERED", fieldId: x.fs[1]!.id });
  });

  it("risposta già registrata: un'altra disponibilità non cambia nulla e lo dice", async () => {
    const x = await checkCall([`A ${randomUUID().slice(0, 4)}`, `B ${randomUUID().slice(0, 4)}`], [0, 1], 620);
    expect((await post("record-structure-response", x.call.token, { availability: "available", field_name: x.fs[0]!.name })).body.ok).toBe(true);
    const again = await post("record-structure-response", x.call.token, { availability: "unavailable" });
    expect(again.body).toEqual({ ok: false, message: "La risposta è già registrata: per cambiarla usa l'app." });
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "yes" });
    expect((await post("record-structure-response", x.call.token, { availability: "available" })).body.duplicate).toBe(true);
  });

  it("verifica già chiusa altrove: nessun successo dichiarato", async () => {
    const x = await checkCall([`A ${randomUUID().slice(0, 4)}`, `B ${randomUUID().slice(0, 4)}`], [0, 1], 680);
    const { answerCheck } = await import("../../src/domain");
    await answerCheck({ checkId: x.check.id, answer: "no", actor: { userId: x.s.gestoreId, role: "gestore", channel: "pwa" } });
    const r = await post("record-structure-response", x.call.token, { availability: "available", field_name: x.fs[0]!.name });
    expect(r.body).toEqual({ ok: false, message: "Verifica non più attiva." });
    expect((await getCallToken(x.call.token))?.result).toBeNull();
  });

  it("più campi voluti e un nome che è un campo vero ma non voluto: chiarimento PRIMA di registrare il sì", async () => {
    const tag = randomUUID().slice(0, 4);
    const x = await checkCall([`Uno ${tag}`, `Due ${tag}`, `Tre ${tag}`], [0, 1], 740);
    const r = await post("record-structure-response", x.call.token, { availability: "available", field_name: `Tre ${tag}` });
    expect(r.body).toMatchObject({ ok: false, needs_clarification: true });
    expect([...r.body.options].sort()).toEqual([`Due ${tag}`, `Uno ${tag}`]);
    expect(await x.state()).toMatchObject({ status: "CHECKING", yesAt: null });
  });

  it("chiamata ripetuta con un altro campo dopo il risultato: non cambia nulla e lo dice; lo stesso campo è un duplicato", async () => {
    const tag = randomUUID().slice(0, 4);
    const x = await checkCall([`Uno ${tag}`, `Due ${tag}`], [0, 1], 800);
    expect((await post("record-structure-response", x.call.token, { availability: "available", field_name: `Uno ${tag}` })).body.ok).toBe(true);
    const other = await post("record-structure-response", x.call.token, { availability: "available", field_name: `Due ${tag}` });
    expect(other.body).toEqual({ ok: false, message: "La risposta è già registrata: per cambiarla usa l'app." });
    expect((await post("record-structure-response", x.call.token, { availability: "available", field_name: `uno ${tag}` })).body.duplicate).toBe(true);
    expect(await x.state()).toMatchObject({ fieldId: x.fs[0]!.id });
  });
});

describe("answer-move-request (Trello #79/#80 S6b)", () => {
  beforeAll(() => setDomainConfig({ moveRequests: true }));
  afterAll(() => setDomainConfig({ moveRequests: false }));

  /** Prenotazione con richiesta di spostamento in attesa e la sua riga `move.fallback_call` (il gestore ha il telefono come canale principale). */
  async function moveScenario(day: number) {
    const s = await world.structure();
    const f = await world.field(s.id, { name: `Campo ${randomUUID().slice(0, 4)}` });
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await world.player({ order: [f.id], auto: true });
    const booking = (await bookingOfSearch((await search(p.id, start)).id))!;
    const to = slot(day, 22);
    const r = await requestMove({ bookingId: booking.id, startAt: to, actor: { userId: p.id, role: "player", channel: "pwa" } });
    if (r.status !== "requested") throw new Error(`request failed: ${r.status}`);
    const fb = await runChangeRequestFallback(r.requestId, new Date());
    if (fb.status !== "enqueued") throw new Error(`fallback failed: ${JSON.stringify(fb)}`);
    const row = (await outbox({ kind: "move.fallback_call", structureId: s.id })).find((o) => (o.payload as { requestId: string }).requestId === r.requestId)!;
    const call = await callOf({ outboxId: row.id, kind: "move.fallback_call", structureIds: [s.id] });
    const requestRow = async () => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, r.requestId)))[0]!;
    const bookingRow = async () => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, booking.id)))[0]!;
    return { s, f, p, booking, start, to, requestId: r.requestId, call, requestRow, bookingRow };
  }

  it("autenticazione e parametri: answer accept|decline, reason testo", async () => {
    const x = await moveScenario(300);
    expect((await post("answer-move-request", x.call.token, { answer: "accept" }, "sbagliato")).status).toBe(401);
    expect((await post("answer-move-request", null, { answer: "accept" })).status).toBe(400);
    expect((await post("answer-move-request", "token-inesistente", { answer: "accept" })).status).toBe(404);
    for (const body of [{}, { answer: "forse" }, { answer: "accept", reason: 5 }]) {
      expect((await post("answer-move-request", x.call.token, body)).status).toBe(422);
    }
    expect((await x.requestRow()).status).toBe("pending");
  });

  it("fuori dalle chiamate move.fallback_call: su una chiamata di avviso o in ingresso senza richieste in attesa lo dice a voce", async () => {
    const sc = await noticeScenario();
    const notice = await callOf({ outboxId: sc.outboxId, kind: "booking.notice" });
    const r = await post("answer-move-request", notice.token, { answer: "accept" });
    // fuori dalla chiamata di spostamento (Trello #136): nessuna richiesta in attesa, lo dice a voce senza scrivere
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: false, message: "Non ci sono richieste di spostamento in attesa di una tua risposta." });
    const inbound = await callOf({ structureIds: [sc.s.id], userId: sc.s.gestoreId });
    expect((await post("answer-move-request", inbound.token, { answer: "decline" })).body).toMatchObject({ ok: false, message: "Non ci sono richieste di spostamento in attesa di una tua risposta." });
    expect(hangups).toHaveLength(0);
    // la chiamata di spostamento al gestore: report-conflict vale come negli altri casi (serve find-booking), la verifica resta solo delle chiamate di verifica
    const x = await moveScenario(301);
    expect((await post("report-conflict", x.call.token, { reason: "closure" })).body).toMatchObject({ ok: false, error: "BOOKING_NOT_SELECTED" });
    const check = await post("record-structure-response", x.call.token, { availability: "available" });
    expect(check.status).toBe(409);
    expect((await x.requestRow()).status).toBe("pending");
  });

  it("record-structure-response: 409 su una chiamata di spostamento", async () => {
    const x = await moveScenario(307);
    expect((await post("record-structure-response", x.call.token, { availability: "available" })).status).toBe(409);
  });

  it("dopo «non piu libero» la ripetizione ripete la stessa frase (esito sul token), con riaggancio", async () => {
    const x = await moveScenario(308);
    await storeCallResult(x.call.token, { moveStatus: "not_available" });
    const r = await post("answer-move-request", x.call.token, { answer: "accept" });
    expect(r.body).toEqual({ ok: false, error: "NOT_AVAILABLE", message: `Quell'orario non è più libero: la prenotazione resta ${formatSlot(x.booking.startAt, x.booking.endAt)}.` });
    expect((await x.requestRow()).status).toBe("pending");
    expect(hangups).toHaveLength(1);
  });

  it("anche un esito non definitivo (flag spento) pianifica il riaggancio", async () => {
    const x = await moveScenario(309);
    setDomainConfig({ moveRequests: false });
    const r = await post("answer-move-request", x.call.token, { answer: "accept" });
    expect(r.body).toMatchObject({ ok: false, error: "DISABLED" });
    expect(hangups).toHaveLength(1);
    setDomainConfig({ moveRequests: true });
  });

  it("accept: la prenotazione si sposta (stesso codice), riaggancio di sicurezza, ripetizione idempotente", async () => {
    const x = await moveScenario(302);
    const r = await post("answer-move-request", x.call.token, { answer: "accept" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, message: `Perfetto, la prenotazione è spostata a ${formatSlot(x.to, new Date(x.to.getTime() + 90 * 60_000))}.` });
    const b = await x.bookingRow();
    expect(b).toMatchObject({ status: "BOOKED", code: x.booking.code });
    expect(b.startAt.getTime()).toBe(x.to.getTime());
    expect((await x.requestRow()).status).toBe("accepted");
    expect(hangups).toHaveLength(1);
    expect(hangups[0]).toMatchObject({ id: x.call.callControlId, reason: "outcome" });
    expect(hangups[0]!.at.getTime() - Date.now()).toBeGreaterThan(25_000);
    const audit = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.entityId, x.booking.id), eq(schema.eventsAudit.type, "voice.tool.answer_move_request")));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorRole: "gestore" });

    const again = await post("answer-move-request", x.call.token, { answer: "accept" });
    expect(again.body).toMatchObject({ ok: true, duplicate: true, message: r.body.message });
    expect((await x.bookingRow()).startAt.getTime()).toBe(x.to.getTime());
    // accettata, poi «rifiuto»: la richiesta non e' piu' in attesa
    const late = await post("answer-move-request", x.call.token, { answer: "decline" });
    expect(late.body).toEqual({ ok: false, message: "Questa richiesta non è più in attesa.", error: "NOT_PENDING" });
  });

  it("decline: la prenotazione resta com'e', il motivo va al giocatore; la ripetizione e' un duplicato", async () => {
    const x = await moveScenario(303);
    const r = await post("answer-move-request", x.call.token, { answer: "decline", reason: "  Il campo è già occupato  " });
    expect(r.body).toMatchObject({ ok: true, message: `Va bene, la prenotazione resta ${formatSlot(x.booking.startAt, x.booking.endAt)}.` });
    expect((await x.bookingRow()).startAt.getTime()).toBe(x.booking.startAt.getTime());
    expect(await x.requestRow()).toMatchObject({ status: "declined", declineReason: "Il campo è già occupato" });
    expect(hangups).toHaveLength(1);
    expect((await post("answer-move-request", x.call.token, { answer: "decline" })).body).toMatchObject({ ok: true, duplicate: true });
  });

  it("richiesta e ruolo vengono dall'outbox, mai dall'input: una richiesta altrui nel corpo non viene toccata", async () => {
    const mine = await moveScenario(304);
    const other = await moveScenario(305);
    const r = await post("answer-move-request", mine.call.token, { answer: "accept", requestId: other.requestId, recipientRole: "player", request_id: other.requestId });
    expect(r.body.ok).toBe(true);
    expect((await mine.requestRow()).status).toBe("accepted");
    expect((await other.requestRow()).status).toBe("pending");
    expect((await other.bookingRow()).startAt.getTime()).toBe(other.booking.startAt.getTime());
  });

  it("richiesta gia' chiusa (ritirata dal giocatore): «non e' piu' in attesa», nessuna modifica, riaggancio comunque", async () => {
    const x = await moveScenario(306);
    const { cancelMoveRequest } = await import("../../src/domain");
    await cancelMoveRequest({ requestId: x.requestId, actor: { userId: x.p.id, role: "player", channel: "pwa" } });
    const r = await post("answer-move-request", x.call.token, { answer: "accept" });
    expect(r.body).toEqual({ ok: false, message: "Questa richiesta non è più in attesa.", error: "NOT_PENDING" });
    expect((await x.bookingRow()).startAt.getTime()).toBe(x.booking.startAt.getTime());
    expect(hangups).toHaveLength(1);
  });
});

describe("chiamata di spostamento AL GIOCATORE (Trello #79/#80 S7)", () => {
  beforeAll(() => setDomainConfig({ moveRequests: true }));
  afterAll(() => setDomainConfig({ moveRequests: false }));

  /** Prenotazione con la richiesta del gestore (campo 2 a € 95) in attesa e la riga `move.fallback_call` del giocatore. */
  async function playerScenario(day: number) {
    const s = await world.structure();
    const f = await world.field(s.id, { name: `Campo ${randomUUID().slice(0, 4)}` });
    const f2 = await world.field(s.id, { name: `Arena ${randomUUID().slice(0, 4)}`, priceCents: 9500 });
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await world.player({ order: [f.id], auto: true });
    const booking = (await bookingOfSearch((await search(p.id, start)).id))!;
    const to = slot(day, 22);
    const r = await requestMove({ bookingId: booking.id, startAt: to, fieldId: f2.id, oldSlot: { outcome: "open" }, actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
    if (r.status !== "requested") throw new Error(`request failed: ${r.status}`);
    const fb = await runChangeRequestFallback(r.requestId, new Date(Date.now() + 20 * 60_000));
    if (fb.status !== "enqueued") throw new Error(`fallback failed: ${JSON.stringify(fb)}`);
    const row = (await outbox({ kind: "move.fallback_call", userId: p.id })).find((o) => (o.payload as { requestId: string }).requestId === r.requestId)!;
    // come dopo /init di una chiamata composta dal dispatcher: contesto dell'outbox, nessuna struttura
    const call = await callOf({ outboxId: row.id, kind: "move.fallback_call" });
    const requestRow = async () => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, r.requestId)))[0]!;
    const bookingRow = async () => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, booking.id)))[0]!;
    return { s, f, f2, p, booking, start, to, requestId: r.requestId, row, call, requestRow, bookingRow };
  }

  it("la riga del giocatore non ha struttura: il ruolo e' player e i tool del gestore rispondono 409", async () => {
    const x = await playerScenario(320);
    expect(x.row.structureId).toBeNull();
    expect((await post("record-external-event", x.call.token, { field_name: x.f.name, date: "2037-06-05", from: "10:00", to: "11:00" })).body).toMatchObject({ ok: false, error: "NOT_A_GESTORE_CALL" });
    expect((await post("record-external-event", x.call.token, { field_name: x.f.name, date: "2037-06-05", from: "10:00", to: "11:00" })).status).toBe(409);
    expect((await post("report-conflict", x.call.token, { reason: "closure" })).status).toBe(409);
    expect((await post("record-structure-response", x.call.token, { availability: "available" })).status).toBe(409);
    expect(await x.requestRow()).toMatchObject({ status: "pending" });
    expect(await db.select().from(schema.externalEvents).where(and(eq(schema.externalEvents.fieldId, x.f.id), eq(schema.externalEvents.source, "gestore")))).toHaveLength(0);
  });

  it("accept: attore player, la prenotazione si sposta sul campo nuovo con il prezzo nuovo; esito al gestore; audit con ruolo player", async () => {
    const x = await playerScenario(321);
    const r = await post("answer-move-request", x.call.token, { answer: "accept" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true });
    expect(r.body.message).toContain(formatSlot(x.to, new Date(x.to.getTime() + 90 * 60_000)));
    expect(r.body.message).toMatch(/, sul campo Arena /);
    const b = await x.bookingRow();
    expect(b).toMatchObject({ status: "BOOKED", code: x.booking.code, fieldId: x.f2.id, priceCents: 9500 });
    expect(b.startAt.getTime()).toBe(x.to.getTime());
    expect(await x.requestRow()).toMatchObject({ status: "accepted", resolvedByUserId: x.p.id, resolvedChannel: "voice" });
    expect(hangups).toHaveLength(1);
    const audit = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.entityId, x.booking.id), eq(schema.eventsAudit.type, "voice.tool.answer_move_request")));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorRole: "player", actorUserId: x.p.id });
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === x.requestId);
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["accepted"]);
    expect((await post("answer-move-request", x.call.token, { answer: "accept" })).body).toMatchObject({ ok: true, duplicate: true });
  });

  it("decline: la prenotazione resta com'e', il gestore riceve l'esito; richiesta e ruolo dall'outbox, mai dall'input", async () => {
    const x = await playerScenario(322);
    const other = await playerScenario(323);
    const r = await post("answer-move-request", x.call.token, { answer: "decline", reason: " non posso ", requestId: other.requestId, recipientRole: "gestore" });
    expect(r.body).toMatchObject({ ok: true, message: `Va bene, la prenotazione resta ${formatSlot(x.booking.startAt, x.booking.endAt)}.` });
    expect(await x.requestRow()).toMatchObject({ status: "declined", declineReason: "non posso", resolvedByUserId: x.p.id });
    expect((await x.bookingRow()).startAt.getTime()).toBe(x.booking.startAt.getTime());
    expect((await other.requestRow()).status).toBe("pending");
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === x.requestId);
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["declined"]);
  });

});

describe("answer-move-request: rifiuto che annulla (Trello #111)", () => {
  // un mondo a parte: nello stesso mondo delle altre prove la ricerca del giocatore non arriva piu' alla prenotazione
  const w3 = new World();
  beforeAll(() => setDomainConfig({ moveRequests: true }));
  afterAll(async () => {
    setDomainConfig({ moveRequests: false });
    await w3.cleanup();
  });

  async function cancelScenario(day: number, onDecline: "keep" | "cancel") {
    const s = await w3.structure();
    const f = await w3.field(s.id, { name: `Campo ${randomUUID().slice(0, 4)}` });
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w3.player({ order: [f.id], auto: true });
    const booking = (await bookingOfSearch((await search(p.id, start)).id))!;
    const r = await requestMove({ bookingId: booking.id, startAt: slot(day, 22), oldSlot: { outcome: "open" }, onDecline, actor: { userId: s.gestoreId, role: "gestore", channel: "pwa" } });
    if (r.status !== "requested") throw new Error(`request failed: ${r.status}`);
    const fb = await runChangeRequestFallback(r.requestId, new Date(Date.now() + 20 * 60_000));
    if (fb.status !== "enqueued") throw new Error(`fallback failed: ${JSON.stringify(fb)}`);
    const row = (await outbox({ kind: "move.fallback_call", userId: p.id })).find((o) => (o.payload as { requestId: string }).requestId === r.requestId)!;
    const call = await callOf({ outboxId: row.id, kind: "move.fallback_call" });
    const requestRow = async () => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, r.requestId)))[0]!;
    const bookingRow = async () => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, booking.id)))[0]!;
    return { s, p, booking, call, requestId: r.requestId, requestRow, bookingRow };
  }

  it("decline senza confirmed non rifiuta: chiede «Confermi?» (needs_confirmation), nessun riaggancio, tutto com'e'", async () => {
    const x = await cancelScenario(310, "cancel");
    const r = await post("answer-move-request", x.call.token, { answer: "decline" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: false, message: "Se rifiuti, la prenotazione viene annullata. Confermi?", needs_confirmation: true });
    const r2 = await post("answer-move-request", x.call.token, { answer: "decline", confirmed: false });
    expect(r2.body).toMatchObject({ needs_confirmation: true });
    expect(await x.requestRow()).toMatchObject({ status: "pending" });
    expect(await x.bookingRow()).toMatchObject({ status: "BOOKED" });
    expect(hangups).toHaveLength(0);
  });

  it("decline con confirmed true annulla la prenotazione e lo dice; la ripetizione e' un duplicato con lo stesso esito; il gestore riceve declined_cancelled", async () => {
    const x = await cancelScenario(311, "cancel");
    const r = await post("answer-move-request", x.call.token, { answer: "decline", confirmed: true, reason: " non posso " });
    expect(r.body).toMatchObject({ ok: true, cancelled: true, message: `Ok, la prenotazione di ${formatSlot(x.booking.startAt, x.booking.endAt)} è annullata.` });
    expect(await x.requestRow()).toMatchObject({ status: "declined", declineReason: "non posso", resolvedByUserId: x.p.id });
    expect(await x.bookingRow()).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore" });
    expect(hangups).toHaveLength(1);
    const again = await post("answer-move-request", x.call.token, { answer: "decline", confirmed: true });
    expect(again.body).toMatchObject({ ok: true, duplicate: true, cancelled: true, message: r.body.message });
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === x.requestId);
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["declined_cancelled"]);
  });

  it("confirmed come testo «true» annulla", async () => {
    const x = await cancelScenario(314, "cancel");
    const r = await post("answer-move-request", x.call.token, { answer: "decline", confirmed: "true" });
    expect(r.body).toMatchObject({ ok: true, cancelled: true });
    expect(await x.bookingRow()).toMatchObject({ status: "CANCELLED" });
  });

  it("accept non vuole confirmed; confirmed non booleano e' 422; con keep decline rifiuta subito, come prima", async () => {
    const a = await cancelScenario(312, "cancel");
    expect((await post("answer-move-request", a.call.token, { answer: "decline", confirmed: "si" })).status).toBe(422);
    // anche come testo: «false» non conferma, «true» annulla
    expect((await post("answer-move-request", a.call.token, { answer: "decline", confirmed: "false" })).body).toMatchObject({ needs_confirmation: true });
    expect(await a.requestRow()).toMatchObject({ status: "pending" });
    const acc = await post("answer-move-request", a.call.token, { answer: "accept" });
    expect(acc.body).toMatchObject({ ok: true });
    expect(await a.requestRow()).toMatchObject({ status: "accepted" });
    const k = await cancelScenario(313, "keep");
    const r = await post("answer-move-request", k.call.token, { answer: "decline" });
    expect(r.body).toMatchObject({ ok: true, message: `Va bene, la prenotazione resta ${formatSlot(k.booking.startAt, k.booking.endAt)}.` });
    expect(r.body.cancelled).toBeUndefined();
    expect(await k.bookingRow()).toMatchObject({ status: "BOOKED" });
  });
});

describe("get-calendar (Trello #96)", () => {
  const dayOf = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(d);
  async function inbound() {
    const s = await world.structure();
    const a = await world.field(s.id, { name: "Campo A" });
    const b = await world.field(s.id, { name: "Campo B" });
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    return { s, a, b, call };
  }

  it("auth, token, chiamata del giocatore (409), nessuna struttura (403), parametri non validi (422)", async () => {
    const { call } = await inbound();
    const body = { date: "2037-07-15" };
    expect((await post("get-calendar", call.token, body, "sbagliato")).status).toBe(401);
    expect((await post("get-calendar", call.token, body, null)).status).toBe(401);
    expect((await post("get-calendar", null, body)).status).toBe(400);
    expect((await post("get-calendar", "sconosciuto", body)).status).toBe(404);

    const none = await callOf({ structureIds: [], userId: null });
    expect((await post("get-calendar", none.token, body)).status).toBe(403);

    const s = await world.structure();
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "move.fallback_call", userId: s.gestoreId, payload: { requestId: randomUUID(), recipientRole: "player" } }).returning();
    const pc = await callOf({ outboxId: row!.id, kind: "move.fallback_call", structureIds: [s.id] });
    expect((await post("get-calendar", pc.token, body)).status).toBe(409);

    for (const bad of [{}, { date: "15/07/2037" }, { date: "2037-02-31" }, { date: "2037-07-15", from_time: "25:00" }, { date: "2037-07-15", from_time: "10:00", to_time: "10:00" }, { date: "2037-07-15", field_name: 5 }]) {
      expect((await post("get-calendar", call.token, bad)).status).toBe(422);
    }
  });

  it("campo di un'altra struttura non risolvibile, nome ambiguo chiede chiarimento, nome senza campo e' tutta la struttura", async () => {
    const { call } = await inbound();
    const other = await world.structure();
    await world.field(other.id, { name: "Campo Altrui" });
    const nf = await post("get-calendar", call.token, { date: "2037-07-15", field_name: "Campo Altrui" });
    expect(nf.body).toMatchObject({ ok: false, needs_clarification: true });
    expect(JSON.stringify(nf.body)).not.toContain("Altrui, ");
    expect(nf.body.options).toEqual(["Campo A", "Campo B"]);

    const amb = await post("get-calendar", call.token, { date: "2037-07-15", field_name: "campo" });
    expect(amb.body).toMatchObject({ ok: false, needs_clarification: true, options: ["Campo A", "Campo B"] });

    const all = await post("get-calendar", call.token, { date: "2037-07-15" });
    expect(all.body.ok).toBe(true);
    expect(all.body.fields.map((f: { field: string }) => f.field)).toEqual(["Campo A", "Campo B"]);
    const one = await post("get-calendar", call.token, { date: "2037-07-15", field_name: "campo b" });
    expect(one.body.fields.map((f: { field: string }) => f.field)).toEqual(["Campo B"]);
  });

  it("unisce le fasce contigue con lo stesso stato, a voce «14» e «14:30»; audit senza il contenuto", async () => {
    const { a, b, call } = await inbound();
    await post("record-external-event", call.token, { field_id: b.id, date: "2037-07-15", from: "18:30", to: "21:30" });
    const r = await post("get-calendar", call.token, { date: "2037-07-15", field_name: "Campo B" });
    expect(r.status).toBe(200);
    expect(r.body.message).toBe("Mercoledì 15 luglio, Campo B: da verificare dalle 14 alle 18:30, occupato dalle 18:30 alle 21:30, poi da verificare fino alle 23.");
    expect(r.body.fields).toEqual([
      { field: "Campo B", ranges: [{ from: "14:00", to: "18:30", state: "da verificare" }, { from: "18:30", to: "21:30", state: "occupato" }, { from: "21:30", to: "23:00", state: "da verificare" }] },
    ]);
    // delegata = libera: due fasce libere contigue diventano una
    const { delegate } = await import("../domain/helpers");
    const sRow = (await db.select().from(schema.structures).where(eq(schema.structures.id, a.structureId)))[0]!;
    await delegate({ id: sRow.id, gestoreId: sRow.managerUserId!, name: sRow.name }, a.id, slot(44, 14));
    await delegate({ id: sRow.id, gestoreId: sRow.managerUserId!, name: sRow.name }, a.id, slot(44, 15, 30));
    const free = await post("get-calendar", call.token, { date: dayOf(slot(44, 14)), field_name: "Campo A", from_time: "14:00", to_time: "17:00" });
    expect(free.body.message).toContain("disponibile dalle 14 alle 17.");

    const audits = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.get_calendar"));
    const mine = audits.filter((x) => (x.payload as { callControlId?: string }).callControlId === call.callControlId);
    expect(mine.length).toBe(2);
    const ofB = mine.find((x) => (x.payload as { fieldId?: string }).fieldId === b.id)!;
    expect(ofB.payload).toMatchObject({ date: "2037-07-15", from: "00:00", to: "23:59", fieldId: b.id });
    expect(Object.keys(ofB.payload as object).sort()).toEqual(["callControlId", "date", "fieldId", "from", "to"]);
  });

  it("una fascia prenotata e' «prenotato» e la risposta non contiene codice, nome o telefono del giocatore", async () => {
    // own world: the search must not see the unverified fields the other tests of this file leave nearby
    const w = new World();
    const s = await w.structure();
    const bookedField = await w.field(s.id, { name: "Campo Prenotato" });
    const start = slot(60 + Math.floor(Math.random() * 200), 20);
    await delegate(s, bookedField.id, start);
    const p = await w.player({ order: [bookedField.id], auto: true });
    const { createSearch } = await import("../../src/domain");
    const found = await createSearch(p.id, { startAt: start });
    if (!found.ok) throw new Error("search failed");
    const booking = (await bookingOfSearch(found.search.id))!;
    expect(booking).toBeTruthy();
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const [player] = await db.select().from(schema.users).where(eq(schema.users.id, booking.userId!));
    const r = await post("get-calendar", call.token, { date: dayOf(booking.startAt), field_name: bookedField.name });
    expect(r.status).toBe(200);
    expect(r.body.message).toContain(`prenotato con ${env.BRAND_SERVICE_NAME} dalle 20 alle 21:30`);
    const json = JSON.stringify(r.body);
    expect(json).not.toContain(booking.code);
    expect(json).not.toContain(player!.name);
    expect(json).not.toContain(player!.phoneE164!);
    expect(json).not.toContain(player!.email);
    await w.cleanup();
  });

  it("il giorno si dice una volta sola; fuori dall'orario di apertura lo dice; con due strutture il campo porta il nome della struttura", async () => {
    const { call } = await inbound();
    const all = await post("get-calendar", call.token, { date: "2037-07-15", from_time: "20:00", to_time: "23:00" });
    expect(all.body.message).toBe("Mercoledì 15 luglio, Campo A: da verificare dalle 20 alle 23. Campo B: da verificare dalle 20 alle 23.");
    const early = await post("get-calendar", call.token, { date: "2037-07-15", from_time: "08:00", to_time: "10:00" });
    expect(early.body).toMatchObject({ ok: true, message: "Mercoledì 15 luglio: fuori dall'orario di apertura." });
    const one = await post("get-calendar", call.token, { date: "2037-07-15", from_time: "08:00", to_time: "10:00", field_name: "Campo A" });
    expect(one.body.message).toBe("Mercoledì 15 luglio, Campo A: fuori dall'orario di apertura.");

    const s1 = await world.structure();
    const s2 = await world.structure();
    await world.field(s1.id, { name: "Campo A" });
    await world.field(s2.id, { name: "Campo A" });
    const both = await callOf({ structureIds: [s1.id, s2.id], userId: s1.gestoreId });
    const amb = await post("get-calendar", both.token, { date: "2037-07-15", field_name: "Campo A" });
    expect(amb.body).toMatchObject({ ok: false, needs_clarification: true });
    expect([...amb.body.options].sort()).toEqual([`${s1.name} Campo A`, `${s2.name} Campo A`].sort());
    const picked = await post("get-calendar", both.token, { date: "2037-07-15", field_name: `${s2.name} Campo A` });
    expect(picked.body.fields.map((f: { field: string }) => f.field)).toEqual([`${s2.name} Campo A`]);
  });

  it("oltre il tetto di caratteri tronca e invita a chiedere un campo solo o un orario piu' preciso", async () => {
    const s = await world.structure();
    for (let i = 0; i < 12; i++) await world.field(s.id, { name: `Campo numero ${String(i + 1).padStart(2, "0")}` });
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const r = await post("get-calendar", call.token, { date: "2037-07-15" });
    const { VOICE_CALENDAR_MAX_CHARS, VOICE_CALENDAR_TRUNCATED } = await import("../../src/channels/voice-calendar");
    expect(r.body.ok).toBe(true);
    expect(r.body.message.length).toBeLessThanOrEqual(VOICE_CALENDAR_MAX_CHARS);
    expect(r.body.message.endsWith(VOICE_CALENDAR_TRUNCATED)).toBe(true);
    expect(r.body.message).toContain("Campo numero 01");
    expect(r.body.fields).toHaveLength(12);
  });
});

describe("find-booking + report-conflict in ingresso (Trello #101)", () => {
  const ymd = (day: number) => new Date(Date.UTC(2037, 5, 1 + day)).toISOString().slice(0, 10);
  const label = (day: number) => new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(Date.UTC(2037, 5, 1 + day, 12)));
  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  const pending = async (callControlId: string) => (await getVoiceContext(callControlId))?.pendingBookingId ?? null;
  const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;

  async function book(s: { id: string }, fieldId: string, start: Date, minutes = 90) {
    const player = await world.player();
    const [b] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId, startAt: start, endAt: plus(start, minutes), priceCents: 6000 })
      .returning();
    return { ...b!, player };
  }
  async function scene() {
    const s = await world.structure();
    const a = await world.field(s.id, { name: "Campo A" });
    const b = await world.field(s.id, { name: "Campo B" });
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    return { s, a, b, call };
  }
  const find = (token: string, body: Record<string, unknown>) => post("find-booking", token, body);

  it("403 senza struttura, 409 chiamata del giocatore, 422 parametri non validi", async () => {
    const s = await world.structure();
    const none = await callOf({ userId: s.gestoreId });
    expect((await find(none.token, { date: ymd(10) })).status).toBe(403);
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "move.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { requestId: randomUUID(), recipientRole: "player" } }).returning();
    const player = await callOf({ outboxId: row!.id, kind: "move.fallback_call", structureIds: [s.id] });
    const r = await find(player.token, { date: ymd(10) });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("NOT_A_GESTORE_CALL");
    const { call } = await scene();
    for (const bad of [{}, { date: "30/11/2037" }, { date: "2037-02-31" }, { date: ymd(10), from_time: "25:00" }, { date: ymd(10), field_name: 5 }, { date: ymd(10), field_name: "x".repeat(201) }]) {
      expect((await find(call.token, bad)).status).toBe(422);
    }
  });

  it("una prenotazione: la dice con campo, giorno e orario, mai codice, nome o telefono; salva la selezione", async () => {
    const { s, b, call } = await scene();
    const bk = await book(s, b.id, slot(11, 15));
    const r = await find(call.token, { date: ymd(11), from_time: "15:30", field_name: "campo b" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, message: `Ho trovato una prenotazione: Campo B, ${label(11)} dalle 15 alle 16:30. È questa?` });
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(bk.code);
    expect(text).not.toContain(bk.player.name!);
    expect(text).not.toContain(bk.player.phoneE164!);
    expect(await pending(call.callControlId)).toBe(bk.id);
    // senza orario né campo, una sola prenotazione quel giorno: la trova lo stesso
    const bare = await find(call.token, { date: ymd(11), from_time: "" });
    expect(bare.body.ok).toBe(true);
    // audit: solo cosa è stato chiesto e quante ne sono uscite
    const audits = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.type, "voice.tool.find_booking"), eq(schema.eventsAudit.entityId, b.id)));
    expect(audits).toHaveLength(1);
    const payload = audits[0]!.payload as Record<string, unknown>;
    expect(payload).toMatchObject({ date: ymd(11), from: "15:30", fieldId: b.id, matches: 1 });
    expect(JSON.stringify(payload)).not.toContain(bk.code);
    expect(JSON.stringify(payload)).not.toContain(bk.player.name!);
  });

  it("due prenotazioni: chiede quale; nessuna a quell'ora ma altre quel giorno: le elenca; nessuna quel giorno: lo dice", async () => {
    const { s, a, b, call } = await scene();
    const b1 = await book(s, a.id, slot(12, 15));
    const b2 = await book(s, b.id, slot(12, 18));
    // senza orario: due prenotazioni, si chiede quale
    const two = await find(call.token, { date: ymd(12) });
    expect(two.body).toMatchObject({ ok: false, needs_clarification: true, options: ["Campo A dalle 15 alle 16:30", "Campo B dalle 18 alle 19:30"] });
    expect(two.body.message).toBe(`${cap(label(12))} ho più prenotazioni: Campo A dalle 15 alle 16:30, Campo B dalle 18 alle 19:30. Quale intendi?`);
    expect(await pending(call.callControlId)).toBeNull();

    // un orario preciso ne sceglie una
    expect((await find(call.token, { date: ymd(12), from_time: "18:00" })).body.ok).toBe(true);
    expect(await pending(call.callControlId)).toBe(b2.id);

    // nessuna a quell'ora: elenca quelle del giorno (anche di altri campi) e azzera la selezione
    const miss = await find(call.token, { date: ymd(12), from_time: "20:00", field_name: "Campo A" });
    expect(miss.body.message).toBe(`Non trovo una prenotazione con quel campo e quell'orario. ${cap(label(12))} ci sono: Campo A dalle 15 alle 16:30, Campo B dalle 18 alle 19:30. Quale intendi?`);
    expect(miss.body.needs_clarification).toBe(true);
    expect(await pending(call.callControlId)).toBeNull();
    expect((await find(call.token, { date: ymd(12), from_time: "20:00" })).body.message).toContain("Non trovo una prenotazione con quell'orario.");
    // una sola altra prenotazione quel giorno: «È questa?» e la seleziona
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, b1.id));
    const onField = await find(call.token, { date: ymd(12), field_name: "Campo A" });
    expect(onField.body.message).toBe(`Non trovo una prenotazione su quel campo. ${cap(label(12))} c'è solo: Campo B dalle 18 alle 19:30. È questa?`);
    expect(await pending(call.callControlId)).toBe(b2.id); // la frase dice campo, giorno e orario per intero: un sì la seleziona

    const empty = await find(call.token, { date: ymd(13) });
    expect(empty.body).toMatchObject({ ok: false, needs_clarification: true });
    expect(empty.body.message).toContain(`${cap(label(13))} non trovo prenotazioni`);
    expect(empty.body.message).toContain("Vuoi controllare un altro giorno?");
    // campo non trovato / ambiguo
    expect((await find(call.token, { date: ymd(12), field_name: "Gamma" })).body.message).toBe("Non trovo quel campo. I campi sono: Campo A, Campo B.");
    expect((await find(call.token, { date: ymd(12), field_name: "campo" })).body.options).toEqual(["Campo A", "Campo B"]);
  });

  it("più di 5 prenotazioni: chiede campo e orario", async () => {
    const { s, a, call } = await scene();
    for (let h = 8; h < 8 + 6 * 2; h += 2) await book(s, a.id, slot(14, h), 60);
    const r = await find(call.token, { date: ymd(14) });
    expect(r.body).toMatchObject({ ok: false, needs_clarification: true, message: `${cap(label(14))} ci sono 6 prenotazioni. Dimmi il campo e l'orario.` });
  });

  it("giorno già passato: solo prenotazioni ancora da giocare", async () => {
    const { call } = await scene();
    const past = await find(call.token, { date: "2020-01-15" });
    expect(past.body).toMatchObject({ ok: false, needs_clarification: true, message: "Posso cercare solo le prenotazioni ancora da giocare. Di che giorno parli?" });
    const d = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Rome" });
    // oggi con un orario già passato non è «passato»: le partite già iniziate sono escluse dalla ricerca, il resto si cerca
    const earlier = await find(call.token, { date: d, from_time: "00:00" });
    expect(earlier.body.message).not.toBe("Posso cercare solo le prenotazioni ancora da giocare. Di che giorno parli?");
  });

  it("una prenotazione di un'altra struttura non si trova e report-conflict non la annulla", async () => {
    const { call } = await scene();
    const other = await world.structure();
    const f = await world.field(other.id, { name: "Campo A" });
    const foreign = await book(other, f.id, slot(15, 15));
    const r = await find(call.token, { date: ymd(15), from_time: "15:00" });
    expect(r.body.message).toContain("non trovo prenotazioni");
    expect(await pending(call.callControlId)).toBeNull();
    // anche forzando un id estraneo nel contesto (non arriva mai dal modello) la prenotazione non si tocca
    await setVoiceContext(call.callControlId, { pendingBookingId: foreign.id, pendingBookingAt: new Date().toISOString() });
    expect((await post("report-conflict", call.token, { reason: "already_busy" })).status).toBe(404);
    expect(await statusOf(foreign.id)).toBe("BOOKED");
  });

  it("report-conflict senza find-booking non scrive; dopo find-booking annulla; una seconda prenotazione nella stessa chiamata si annulla a sua volta; nessun riaggancio", async () => {
    const { s, a, b, call } = await scene();
    const b1 = await book(s, a.id, slot(16, 15));
    const b2 = await book(s, b.id, slot(16, 18));

    const noSel = await post("report-conflict", call.token, { reason: "already_busy" });
    expect(noSel.body).toMatchObject({ ok: false, error: "BOOKING_NOT_SELECTED" });
    expect(await statusOf(b1.id)).toBe("BOOKED");

    await find(call.token, { date: ymd(16), from_time: "15:00" });
    expect(await pending(call.callControlId)).toBe(b1.id);
    expect((await post("report-conflict", call.token, { reason: "boh" })).status).toBe(422);
    const ok = await post("report-conflict", call.token, { reason: "already_busy", details: "campo occupato da un torneo" });
    expect(ok.body).toMatchObject({ ok: true, message: "Fatto: la prenotazione è annullata e il giocatore riceve il motivo." });
    expect(await statusOf(b1.id)).toBe("CANCELLED");
    expect(await statusOf(b2.id)).toBe("BOOKED");
    expect(hangups).toHaveLength(0);
    expect(await pending(call.callControlId)).toBeNull();
    // la selezione è consumata: una ripetizione senza nuova ricerca è solo un duplicato dell'esito già registrato
    expect((await post("report-conflict", call.token, { reason: "already_busy" })).body).toMatchObject({ ok: true, duplicate: true });

    await find(call.token, { date: ymd(16), from_time: "18:00" });
    expect((await post("report-conflict", call.token, { reason: "closure" })).body.ok).toBe(true);
    expect(await statusOf(b2.id)).toBe("CANCELLED");
    expect(hangups).toHaveLength(0);
  });

  it("«altro» non bloccante: avviso e prenotazione valida; senza blocking due volte: avviso con il testo in ingresso", async () => {
    const { s, a, b, call } = await scene();
    const b1 = await book(s, a.id, slot(17, 15));
    await find(call.token, { date: ymd(17) });
    expect(await pending(call.callControlId)).toBe(b1.id);
    const note = await post("report-conflict", call.token, { reason: "other", details: "le docce non funzionano", blocking: false });
    expect(note.body).toMatchObject({ ok: true, message: "Va bene, avviso il giocatore. La prenotazione resta valida." });
    expect(await statusOf(b1.id)).toBe("BOOKED");
    expect((await db.select().from(schema.notices).where(eq(schema.notices.bookingId, b1.id))).map((n) => n.text)).toEqual(["le docce non funzionano"]);
    expect(hangups).toHaveLength(0);

    const b2 = await book(s, b.id, slot(17, 18));
    await find(call.token, { date: ymd(17), from_time: "18:00" });
    expect(await pending(call.callControlId)).toBe(b2.id);
    const first = await post("report-conflict", call.token, { reason: "other", details: "campo bagnato" });
    expect(first.body).toMatchObject({ ok: false, needs_clarification: true });
    const second = await post("report-conflict", call.token, { reason: "other", details: "campo bagnato" });
    expect(second.body.message).toBe("Ho avvisato il giocatore, la prenotazione resta valida. Se impedisce di giocare dimmelo e la annullo.");
    expect(await statusOf(b2.id)).toBe("BOOKED");
    expect(hangups).toHaveLength(0);
    // la selezione resta: «dimmelo e la annullo» vale per la stessa prenotazione
    expect(await pending(call.callControlId)).toBe(b2.id);
    const cancel = await post("report-conflict", call.token, { reason: "other", details: "campo bagnato, non si gioca", blocking: true });
    expect(cancel.body.ok).toBe(true);
    expect(await statusOf(b2.id)).toBe("CANCELLED");
  });

  it("prenotazione trovata e poi annullata altrove o già iniziata: BOOKING_NOT_ACTIVE, nessuna scrittura", async () => {
    const { s, a, call } = await scene();
    const b1 = await book(s, a.id, slot(18, 15));
    await find(call.token, { date: ymd(18) });
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, b1.id));
    const r = await post("report-conflict", call.token, { reason: "other", details: "campo allagato", blocking: true });
    expect(r.body).toMatchObject({ ok: false, error: "BOOKING_NOT_ACTIVE", message: "Questa prenotazione risulta già annullata: non c'è altro da fare." });
    expect(await db.select().from(schema.notices).where(eq(schema.notices.bookingId, b1.id))).toHaveLength(0);
    const b2 = await book(s, a.id, slot(19, 15));
    await find(call.token, { date: ymd(19) });
    await db.update(schema.bookings).set({ startAt: new Date(Date.now() - 600_000), endAt: new Date(Date.now() + 3_000_000) }).where(eq(schema.bookings.id, b2.id));
    const started = await post("report-conflict", call.token, { reason: "already_busy" });
    expect(started.body).toMatchObject({ ok: false, error: "BOOKING_NOT_ACTIVE", message: "Questa partita è già iniziata: non posso più segnalarla." });
    expect(await statusOf(b2.id)).toBe("BOOKED");
  });

  it("il registro del dominio porta canale voice e struttura, e il ponte D38 lo legge", async () => {
    const { s, a, call } = await scene();
    const b1 = await book(s, a.id, slot(20, 15));
    await find(call.token, { date: ymd(20) });
    expect((await post("report-conflict", call.token, { reason: "already_busy" })).body.ok).toBe(true);
    const audits = await db.select().from(schema.eventsAudit).where(and(eq(schema.eventsAudit.entityId, b1.id), eq(schema.eventsAudit.type, "booking.conflict.reported")));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.payload).toMatchObject({ channel: "voice", structureId: s.id });
    const actions = await recentActions({ structureIds: [s.id], channels: VOICE_SIDE_CHANNELS });
    expect(actions.some((x) => x.type === "booking.conflict.reported" && x.fieldName === "Campo A")).toBe(true);
  });

  it("ripetizione dopo l'esito: stesso messaggio con duplicate; un secondo avviso diverso è un avviso vero", async () => {
    const { s, a, b, call } = await scene();
    const b1 = await book(s, a.id, slot(21, 15));
    await find(call.token, { date: ymd(21) });
    const first = await post("report-conflict", call.token, { reason: "already_busy" });
    expect(first.body).toMatchObject({ ok: true });
    const again = await post("report-conflict", call.token, { reason: "already_busy" });
    expect(again.body).toMatchObject({ ok: true, duplicate: true, message: "Fatto: la prenotazione è annullata e il giocatore riceve il motivo." });
    expect(await statusOf(b1.id)).toBe("CANCELLED");

    const b2 = await book(s, b.id, slot(22, 15));
    await find(call.token, { date: ymd(22) });
    const n1 = await post("report-conflict", call.token, { reason: "other", details: "docce rotte", blocking: false });
    expect(n1.body).toMatchObject({ ok: true });
    expect(n1.body.duplicate).toBe(false);
    const n1again = await post("report-conflict", call.token, { reason: "other", details: "  Docce   rotte ", blocking: false });
    expect(n1again.body).toMatchObject({ ok: true, duplicate: true });
    await find(call.token, { date: ymd(22) });
    const n2 = await post("report-conflict", call.token, { reason: "other", details: "manca la luce", blocking: false });
    expect(n2.body).toMatchObject({ ok: true });
    expect(n2.body.duplicate).toBe(false);
    expect((await db.select().from(schema.notices).where(eq(schema.notices.bookingId, b2.id))).map((n) => n.text).sort()).toEqual(["docce rotte", "manca la luce"]);
  });

  it("selezione scaduta (oltre 10 minuti) o azzerata da un find-booking non valido: BOOKING_NOT_SELECTED", async () => {
    const { s, a, call } = await scene();
    const b1 = await book(s, a.id, slot(23, 15));
    await find(call.token, { date: ymd(23) });
    expect(await pending(call.callControlId)).toBe(b1.id);
    expect((await find(call.token, { date: "boh" })).status).toBe(422);
    expect(await pending(call.callControlId)).toBeNull();
    expect((await post("report-conflict", call.token, { reason: "already_busy" })).body.error).toBe("BOOKING_NOT_SELECTED");

    await find(call.token, { date: ymd(23) });
    await setVoiceContext(call.callControlId, { pendingBookingAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    expect((await post("report-conflict", call.token, { reason: "already_busy" })).body.error).toBe("BOOKING_NOT_SELECTED");
    expect(await statusOf(b1.id)).toBe("BOOKED");
  });

  it("booking.notice: dopo find-booking mai l'avviso di ripiego; la ripetizione resta sulla prenotazione scelta", async () => {
    const { s, a, b } = await scene();
    const ba = await book(s, a.id, slot(24, 15));
    const bb = await book(s, b.id, slot(24, 18));
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "booking.notice", userId: s.gestoreId, structureId: s.id, bookingId: ba.id, payload: { bookingId: ba.id } }).returning();
    const call = await callOf({ outboxId: row!.id, kind: "booking.notice" });
    // find-booking sceglie B: report_conflict annulla B, la ripetizione e' ancora B (duplicato), A resta prenotata
    expect((await find(call.token, { date: ymd(24), from_time: "18:00" })).body.ok).toBe(true);
    expect((await post("report-conflict", call.token, { reason: "already_busy" })).body).toMatchObject({ ok: true });
    expect(await statusOf(bb.id)).toBe("CANCELLED");
    expect((await post("report-conflict", call.token, { reason: "already_busy" })).body).toMatchObject({ ok: true, duplicate: true });
    expect(await statusOf(ba.id)).toBe("BOOKED");

    // find-booking senza risultati (o con tante): niente selezione e niente ripiego sull'avviso
    const [row2] = await db.insert(schema.notificationsOutbox).values({ kind: "booking.notice", userId: s.gestoreId, structureId: s.id, bookingId: ba.id, payload: { bookingId: ba.id } }).returning();
    const call2 = await callOf({ outboxId: row2!.id, kind: "booking.notice" });
    expect((await find(call2.token, { date: ymd(25) })).body.ok).toBe(false);
    expect((await post("report-conflict", call2.token, { reason: "already_busy" })).body).toMatchObject({ ok: false, error: "BOOKING_NOT_SELECTED", needs_clarification: true });
    expect(await statusOf(ba.id)).toBe("BOOKED");
  });

  it("in ogni chiamata con un gestore (booking.cancelled, spostamento al gestore, outbox mancante) find-booking e report-conflict valgono come in ingresso (Trello #136)", async () => {
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Campo A" });
    const bs = [await book(s, f.id, slot(24, 15)), await book(s, f.id, slot(24, 18)), await book(s, f.id, slot(24, 20))];
    const rows = await db
      .insert(schema.notificationsOutbox)
      .values([
        { kind: "booking.cancelled", userId: s.gestoreId, structureId: s.id, bookingId: bs[0]!.id, payload: { bookingId: bs[0]!.id } },
        { kind: "move.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { requestId: randomUUID(), recipientRole: "gestore" } },
      ])
      .returning();
    const calls = [
      await callOf({ outboxId: rows[0]!.id, kind: "booking.cancelled", structureIds: [s.id], userId: s.gestoreId }),
      await callOf({ outboxId: rows[1]!.id, kind: "move.fallback_call", structureIds: [s.id], userId: s.gestoreId }),
      await callOf({ outboxId: randomUUID(), structureIds: [s.id], userId: s.gestoreId }),
    ];
    const starts = ["15:00", "18:00", "20:00"];
    for (const [i, call] of calls.entries()) {
      const fb = await find(call.token, { date: ymd(24), from_time: starts[i] });
      expect(fb.status).toBe(200);
      expect(await pending(call.callControlId)).toBe(bs[i]!.id);
      const r = await post("report-conflict", call.token, { reason: "already_busy" });
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(true);
      expect(await statusOf(bs[i]!.id)).toBe("CANCELLED");
    }
    expect(hangups).toHaveLength(0);
  });

  it("chiamata di verifica: find-booking e report-conflict valgono; booking.notice: la prenotazione scelta con find-booking vince, senza scelta vale quella dell'avviso", async () => {
    const sc = await noticeScenario();
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ kind: "check.fallback_call", userId: sc.s.gestoreId, structureId: sc.s.id, payload: { checkId: randomUUID() } })
      .returning();
    const check = await callOf({ outboxId: row!.id, kind: "check.fallback_call", userId: sc.s.gestoreId });
    const other = await book(sc.s, sc.f.id, slot(26, 15));
    expect((await find(check.token, { date: ymd(26), from_time: "15:00" })).body.ok).toBe(true);
    expect((await post("report-conflict", check.token, { reason: "closure" })).body.ok).toBe(true);
    expect(await statusOf(other.id)).toBe("CANCELLED");
    expect(hangups).toHaveLength(0);

    // avviso con selezione di un'altra prenotazione: agisce su quella, come in ingresso (nessun riaggancio), la notificata resta
    const other2 = await book(sc.s, sc.f.id, slot(27, 15));
    const notice = await callOf({ outboxId: sc.outboxId, kind: "booking.notice", userId: sc.s.gestoreId });
    await find(notice.token, { date: ymd(27), from_time: "15:00" });
    expect((await post("report-conflict", notice.token, { reason: "closure" })).body.ok).toBe(true);
    expect(await statusOf(other2.id)).toBe("CANCELLED");
    expect(await statusOf(sc.booking.id)).toBe("BOOKED");
    expect(hangups).toHaveLength(0);
    expect(await pending(notice.callControlId)).toBeNull();

    // senza selezione vale la prenotazione dell'avviso, con il riaggancio di sicurezza
    const plain = await callOf({ outboxId: sc.outboxId, kind: "booking.notice", userId: sc.s.gestoreId });
    expect((await post("report-conflict", plain.token, { reason: "closure" })).body.ok).toBe(true);
    expect(await statusOf(sc.booking.id)).toBe("CANCELLED");
    expect(hangups).toHaveLength(1);
    expect(hangups[0]).toMatchObject({ id: plain.callControlId, reason: "outcome" });
  });

  it("gestore con due strutture: i campi portano il nome della struttura; un campo non attivo con una prenotazione si trova lo stesso", async () => {
    const s1 = await world.structure();
    const s2 = await world.structure();
    const f1 = await world.field(s1.id, { name: "Campo A" });
    const f2 = await world.field(s2.id, { name: "Campo A" });
    const call = await callOf({ structureIds: [s1.id, s2.id], userId: s1.gestoreId });
    const b1 = await book(s1, f1.id, slot(25, 15));
    await book(s2, f2.id, slot(25, 18));
    const two = await find(call.token, { date: ymd(25) });
    expect(two.body.options).toEqual([`${s1.name} Campo A dalle 15 alle 16:30`, `${s2.name} Campo A dalle 18 alle 19:30`]);
    const amb = await find(call.token, { date: ymd(25), field_name: "Campo A" });
    expect(amb.body.options).toHaveLength(2);
    const one = await find(call.token, { date: ymd(25), field_name: `${s1.name} Campo A` });
    expect(one.body.message).toContain(`${s1.name} Campo A, `);
    expect(await pending(call.callControlId)).toBe(b1.id);

    // il campo viene disattivato: la prenotazione resta da giocare e si trova, ma non è tra i campi elencati
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, f1.id));
    const found = await find(call.token, { date: ymd(25), from_time: "15:00" });
    expect(found.body.ok).toBe(true);
    expect(await pending(call.callControlId)).toBe(b1.id);
    const unknown = await find(call.token, { date: ymd(25), field_name: "Gamma" });
    expect(unknown.body.options).toEqual([`${s2.name} Campo A`]);
  });
});

describe("prenotazioni sovrascritte a voce (Trello #103, D43)", () => {
  const ymd = (day: number) => new Date(Date.UTC(2037, 5, 1 + day)).toISOString().slice(0, 10);
  const dayWords = (day: number) => new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(Date.UTC(2037, 5, 1 + day, 12)));
  const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
  const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
  const pendingOf = async (callControlId: string) => (await getVoiceContext(callControlId))?.pendingOverwrite ?? null;
  const NOTHING = (n: number) => (n === 1 ? "Tolto l'orario della prenotazione non resta nulla da registrare. Confermi l'annullamento?" : "");
  let day = 1500;

  /** Una chiamata in ingresso, un campo con una prenotazione 21:30-23:00. */
  async function extScene() {
    const d = day++;
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Campo A" });
    const player = await world.player();
    const [b] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId: f.id, startAt: slot(d, 21, 30), endAt: slot(d, 23), priceCents: 6000 })
      .returning();
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const body = { field_id: f.id, date: ymd(d), from: "20:00", to: "23:00" };
    return { d, s, f, b: b!, player, call, body, ask: (extra: Record<string, unknown> = {}, from = body.from) => post("record-external-event", call.token, { ...body, from, ...extra }) };
  }
  const SAYS_ONE = (x: { d: number }) => `In quell'orario c'è una prenotazione: Campo A, ${dayWords(x.d)} dalle 21:30 alle 23. Se confermi la annullo e ${brand.agentNameMid} avvisa il giocatore. Confermi?`;

  it("1. record-external-event sopra una prenotazione: needs_confirmation con V1 (campo, giorno, orario; mai codice o nome), nulla scritto", async () => {
    const x = await extScene();
    const r = await x.ask();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: false, needs_confirmation: true, bookings: 1, can_skip_booked: true });
    expect(r.body.message).toBe(SAYS_ONE(x));
    expect(r.body.message).not.toContain(x.b.code);
    expect(r.body.message).not.toContain(x.player.name);
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await statusOf(x.b.id)).toBe("BOOKED");
    expect(await pendingOf(x.call.callControlId)).toMatchObject({ key: expect.stringContaining(`ext:${x.f.id}:`), token: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // la chiave non e' consumata: la stessa richiesta, ripetuta, chiede ancora
    expect((await x.ask()).body.needs_confirmation).toBe(true);
  });

  it("2. con confirm true: scritto, la prenotazione annullata, frase V3; l'audit porta confirmed, skipped, cancelled", async () => {
    const x = await extScene();
    await x.ask();
    const r = await x.ask({ confirm: true });
    expect(r.body).toMatchObject({ ok: true, conflicts: 1 });
    expect(r.body.message).toBe(`Perfetto, ho segnato Campo A occupato ${formatSlot(slot(x.d, 20), slot(x.d, 23))}. In quell'orario c'era una prenotazione: ${brand.agentNameMid} avvisa il giocatore.`);
    expect(await eventsOf(x.f.id)).toHaveLength(1);
    expect(await statusOf(x.b.id)).toBe("CANCELLED");
    expect(await pendingOf(x.call.callControlId)).toBeNull();
    const [ev] = await eventsOf(x.f.id);
    const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.record_external_event"))).filter((a) => (a.payload as { callControlId?: string }).callControlId === x.call.callControlId);
    expect(audit.some((a) => (a.payload as Record<string, unknown>).confirmed === true && (a.payload as Record<string, unknown>).cancelled === 1 && (a.payload as Record<string, unknown>).skipped === 0)).toBe(true);
    void ev;
  });

  it("3. con skip_booked true (implica confirm): due eventi attorno alla prenotazione, che resta BOOKED, frase V6", async () => {
    const x = await extScene();
    await x.ask();
    const r = await x.ask({ skip_booked: true });
    expect(r.body.ok).toBe(true);
    expect(r.body.message).toBe(`Perfetto, ho segnato Campo A occupato ${formatSlot(slot(x.d, 20), slot(x.d, 23))}, tranne l'orario della prenotazione, che resta valida.`);
    expect((await eventsOf(x.f.id)).map((e) => [e.startAt, e.endAt])).toEqual([[slot(x.d, 20), slot(x.d, 21, 30)]]);
    expect(await statusOf(x.b.id)).toBe("BOOKED");
  });

  it("4. confirm o skip_booked senza domanda aperta, con altri dati o dopo 10 minuti: chiede di nuovo e non scrive", async () => {
    // nessuna domanda aperta (una scena per prova: la prima risposta apre la domanda)
    for (const extra of [{ confirm: true }, { skip_booked: true }]) {
      const y = await extScene();
      const r = await y.ask(extra);
      expect(r.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(r.body.message).toBe(SAYS_ONE(y));
      expect(await eventsOf(y.f.id)).toHaveLength(0);
      expect(await statusOf(y.b.id)).toBe("BOOKED");
    }
    const x = await extScene();
    // altri dati: la domanda aperta e' per le 20:00
    await x.ask();
    const other = await x.ask({ confirm: true }, "19:00");
    expect(other.body.needs_confirmation).toBe(true);
    expect(other.body.message.startsWith("Le prenotazioni sono cambiate")).toBe(false);
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    // dopo 10 minuti
    await x.ask();
    const pending = (await pendingOf(x.call.callControlId))!;
    await setVoiceContext(x.call.callControlId, { pendingOverwrite: { ...pending, at: new Date(Date.now() - 11 * 60_000).toISOString() } });
    const late = await x.ask({ confirm: true });
    expect(late.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await statusOf(x.b.id)).toBe("BOOKED");
  });

  it("5. un'altra prenotazione tra le due chiamate: V2 «Le prenotazioni sono cambiate», nulla scritto", async () => {
    const x = await extScene();
    await x.ask();
    const player = await world.player();
    await db.insert(schema.bookings).values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: x.s.id, fieldId: x.f.id, startAt: slot(x.d, 20), endAt: slot(x.d, 21, 30), priceCents: 6000 });
    const r = await x.ask({ confirm: true });
    expect(r.body).toMatchObject({ ok: false, needs_confirmation: true, bookings: 2 });
    expect(r.body.message).toBe(
      `Le prenotazioni sono cambiate. In quell'orario ci sono 2 prenotazioni: Campo A, ${dayWords(x.d)} dalle 20 alle 21:30; Campo A, ${dayWords(x.d)} dalle 21:30 alle 23. Se confermi le annullo e ${brand.agentNameMid} avvisa i giocatori. Confermi?`,
    );
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    // la nuova domanda e' quella giusta: confermata scrive
    expect((await x.ask({ confirm: true })).body.ok).toBe(true);
    expect(await statusOf(x.b.id)).toBe("CANCELLED");
  });

  it("6. intervallo uguale alla prenotazione + skip_booked: V7, nulla scritto, la domanda resta; poi confirm scrive", async () => {
    const x = await extScene();
    await x.ask({}, "21:30");
    const r = await x.ask({ skip_booked: true }, "21:30");
    expect(r.body).toMatchObject({ ok: false, needs_confirmation: true, message: NOTHING(1) });
    expect(await eventsOf(x.f.id)).toHaveLength(0);
    expect(await pendingOf(x.call.callControlId)).not.toBeNull();
    const done = await x.ask({ confirm: true }, "21:30");
    expect(done.body.ok).toBe(true);
    expect(await statusOf(x.b.id)).toBe("CANCELLED");
  });

  it("7. «true» come testo e accettato, «boh» e 422", async () => {
    const x = await extScene();
    await x.ask();
    expect((await x.ask({ skip_booked: "true" })).body.ok).toBe(true);
    const y = await extScene();
    expect((await y.ask({ confirm: "boh" })).status).toBe(422);
    expect((await y.ask({ skip_booked: "boh" })).status).toBe(422);
    expect((await y.ask({ confirm: 1 })).status).toBe(422);
    expect(await eventsOf(y.f.id)).toHaveLength(0);
  });

  it("13. «sì, ma lascia» e poi «sì, annulla» nella stessa chiamata: due scritture; la parziale ripetuta e un duplicato con la stessa frase", async () => {
    const x = await extScene();
    await x.ask();
    const partial = await x.ask({ skip_booked: true });
    expect(partial.body.message).toContain("tranne l'orario della prenotazione");
    expect(await statusOf(x.b.id)).toBe("BOOKED");
    // la domanda resta aperta: la parziale ripetuta e un duplicato, un solo evento
    const again = await x.ask({ skip_booked: true });
    expect(again.body).toMatchObject({ ok: true, duplicate: true });
    expect(again.body.message).toContain("tranne l'orario della prenotazione");
    expect(await eventsOf(x.f.id)).toHaveLength(1);
    // «annulla anche quella»: scrive il pezzo che manca e annulla la prenotazione
    const full = await x.ask({ confirm: true });
    expect(full.body).toMatchObject({ ok: true, conflicts: 1 });
    expect(full.body.message).toContain("In quell'orario c'era una prenotazione");
    expect(await statusOf(x.b.id)).toBe("CANCELLED");
    expect(await pendingOf(x.call.callControlId)).toBeNull();
  });

  it("8. nessuna prenotazione: la risposta di sempre, anche con confirm", async () => {
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Campo A" });
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const d = day++;
    const r = await post("record-external-event", call.token, { field_id: f.id, date: ymd(d), from: "20:00", to: "21:30", confirm: true });
    expect(r.body).toMatchObject({ ok: true, message: `Perfetto, ho segnato Campo A occupato ${formatSlot(slot(d, 20), slot(d, 21, 30))}.`, conflicts: 0 });
    expect(await eventsOf(f.id)).toHaveLength(1);
  });

  it("16. skip_booked senza domanda aperta e senza prenotazioni: stessa chiave e stessa frase della scrittura normale, un solo evento", async () => {
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Campo A" });
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const d = day++;
    const body = { field_id: f.id, date: ymd(d), from: "20:00", to: "21:30" };
    const plain = `Perfetto, ho segnato Campo A occupato ${formatSlot(slot(d, 20), slot(d, 21, 30))}.`;
    const first = await post("record-external-event", call.token, { ...body, skip_booked: true });
    expect(first.body).toMatchObject({ ok: true, message: plain });
    const again = await post("record-external-event", call.token, { ...body, skip_booked: true });
    expect(again.body).toMatchObject({ ok: true, duplicate: true, message: plain });
    expect(again.body.skipped).toBeUndefined();
    const without = await post("record-external-event", call.token, body);
    expect(without.body).toMatchObject({ ok: true, duplicate: true, message: plain });
    expect(await eventsOf(f.id)).toHaveLength(1);
  });

  it("12. il riaggancio di sicurezza in attesa si porta a 60 s su una domanda di conferma", async () => {
    const x = await extScene();
    await setVoiceContext(x.call.callControlId, { hangupNotBefore: new Date(Date.now() + 5000).toISOString(), peerPhone: "+393331234567" });
    hangups.length = 0;
    await x.ask();
    const last = hangups[hangups.length - 1]!;
    expect(last.reason).toBe("outcome");
    const ms = last.at.getTime() - Date.now();
    expect(ms).toBeGreaterThan(85_000);
    expect(ms).toBeLessThanOrEqual(90_000);
  });

  it("15. la prenotazione e annullata dal giocatore dopo la domanda: la «no» confermata non dice che ne ha annullate", async () => {
    const x = await checkScene();
    await x.ask();
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, x.booked.b.id));
    const r = await x.ask({ confirm: true });
    expect(r.body).toMatchObject({ ok: true });
    expect(r.body.message).not.toContain("c'era una prenotazione");
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
  });

  it("14. le prenotazioni spariscono tra la risposta e l'anteprima: si riprova una volta e la «no» si registra", async () => {
    const x = await checkScene();
    const real = domainCommands.answerCheck.bind(domainCommands);
    const spy = vi.spyOn(domainCommands, "answerCheck").mockImplementationOnce(async (input) => {
      // il giocatore annulla proprio ora; la prima risposta e comunque quella di chi non ha visto la prenotazione
      await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, x.booked.b.id));
      return { status: "rejected", reason: "preview_required" } as never;
    });
    try {
      const r = await x.ask();
      expect(r.body).toMatchObject({ ok: true });
      expect(r.body.message).not.toContain("non più attiva");
      expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
      void real;
    } finally {
      spy.mockRestore();
    }
  });

  /** Una verifica a un solo campo con una prenotazione alle 21:30: «no, occupato dalle 18 alle 23» la copre. */
  async function checkScene(names = ["Campo A"]) {
    const d = day++;
    const s = await world.structure();
    const fs: Awaited<ReturnType<typeof world.field>>[] = [];
    for (const n of names) fs.push(await world.field(s.id, { name: n }));
    const booked = await bookedSlot(world, s, fs[0]!, slot(d, 21, 30));
    const p = await world.player({ order: fs.map((f) => f.id), radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    await search(p.id, slot(d, 20), { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
    const check = (await checkFor(fs[0]!.id, slot(d, 20)))!;
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } }).returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    const state = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
    const ask = (extra: Record<string, unknown> = {}) => post("record-structure-response", call.token, { availability: "unavailable", busy_from: "18:00", busy_to: "23:00", ...extra });
    return { d, s, fs, f: fs[0]!, booked, check, call, state, ask };
  }

  it("9. record-structure-response unavailable + intervallo: libero registra; sopra una prenotazione chiede (risultato non registrato, nessun riaggancio); confirm registra e aggancia", async () => {
    // libero: l'intervallo non copre prenotazioni
    const y = await checkScene();
    const free = await y.ask({ busy_from: "20:00", busy_to: "21:30" });
    expect(free.body).toMatchObject({ ok: true });
    expect(await y.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
    expect(await statusOf(y.booked.b.id)).toBe("BOOKED");

    hangups.length = 0;
    const x = await checkScene();
    const asked = await x.ask();
    expect(asked.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect(asked.body.message).toBe(SAYS_ONE_CHECK(x));
    expect((await getCallToken(x.call.token))?.result).toBeNull();
    expect(hangups).toHaveLength(0);
    expect(await x.state()).toMatchObject({ status: "CHECKING" });
    expect(await statusOf(x.booked.b.id)).toBe("BOOKED");
    expect(await pendingOf(x.call.callControlId)).toMatchObject({ key: expect.stringContaining(`chk:${x.check.id}:`) });

    const done = await x.ask({ confirm: true });
    expect(done.body).toMatchObject({ ok: true, message: `Risposta registrata. In quell'orario c'era una prenotazione: ${brand.agentNameMid} avvisa il giocatore.` });
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
    expect(await statusOf(x.booked.b.id)).toBe("CANCELLED");
    expect(hangups).toHaveLength(1);
    expect((await getCallToken(x.call.token))?.result).toMatchObject({ availability: "unavailable" });
  });

  it("Trello #106: «no» con motivo al telefono: la conferma senza reason e note usa quelli della domanda; il giocatore legge il motivo; un motivo sconosciuto si ignora", async () => {
    const x = await checkScene();
    expect((await x.ask({ reason: "closure", note: " Ferie " })).body).toMatchObject({ needs_confirmation: true });
    expect((await x.ask({ confirm: true })).body).toMatchObject({ ok: true });
    expect(await statusOf(x.booked.b.id)).toBe("CANCELLED");
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, x.booked.b.id));
    expect(cf).toMatchObject({ reasonCode: "closure", details: "Ferie" });
    expect((await eventsOf(x.f.id)).map((e) => e.note)).toContain("Ferie");

    const y = await checkScene();
    const odd = await y.ask({ busy_from: "20:00", busy_to: "21:30", reason: "external", note: "x".repeat(400) });
    expect(odd.status).toBe(200);
    expect(odd.body).toMatchObject({ ok: true });
    expect((await eventsOf(y.f.id))[0]).toMatchObject({ kind: "busy", note: null });
  });

  it("Trello #125 (D56): «Altro» al telefono: la domanda ricorda motivo e nota, la nota è il motivo dell'annullamento e il motivo pubblico; senza nota l'etichetta standard", async () => {
    const x = await checkScene();
    expect((await x.ask({ reason: "other", note: " Lavori al campo " })).body).toMatchObject({ needs_confirmation: true });
    expect(await pendingOf(x.call.callControlId)).toMatchObject({ reason: "other", note: "Lavori al campo" });
    expect((await x.ask({ confirm: true })).body).toMatchObject({ ok: true });
    expect(await statusOf(x.booked.b.id)).toBe("CANCELLED");
    const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, x.booked.b.id));
    expect(cf).toMatchObject({ reasonCode: "already_busy", details: "Lavori al campo" });
    expect((await eventsOf(x.f.id))[0]).toMatchObject({ kind: "busy", note: "Lavori al campo", publicNote: "Lavori al campo" });

    // senza nota: l'etichetta standard, mai «Altro» inventato; nessun motivo pubblico
    const y = await checkScene();
    expect((await y.ask({ reason: "other" })).body).toMatchObject({ needs_confirmation: true });
    expect((await y.ask({ confirm: true })).body).toMatchObject({ ok: true });
    const [cf2] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, y.booked.b.id));
    expect(cf2!.details ?? null).toBeNull();
    expect((await eventsOf(y.f.id))[0]).toMatchObject({ kind: "busy", note: null, publicNote: null });
  });

  it("Trello #125 (D56): il vecchio reason maintenance vale «Altro»: senza nota resta «Manutenzione», con nota la nota", async () => {
    const x = await checkScene();
    expect((await x.ask({ busy_from: "20:00", busy_to: "21:30", reason: "maintenance" })).body).toMatchObject({ ok: true });
    expect((await eventsOf(x.f.id))[0]).toMatchObject({ kind: "busy", note: "Manutenzione", publicNote: "Manutenzione" });
    const y = await checkScene();
    expect((await y.ask({ busy_from: "20:00", busy_to: "21:30", reason: "maintenance", note: "Lavori al manto" })).body).toMatchObject({ ok: true });
    expect((await eventsOf(y.f.id))[0]).toMatchObject({ note: "Lavori al manto", publicNote: "Lavori al manto" });
  });

  it("9. skip_booked: registrata attorno alla prenotazione (che resta BOOKED), frase V6; senza intervallo vale solo lo slot", async () => {
    const x = await checkScene();
    await x.ask();
    const r = await x.ask({ skip_booked: true });
    expect(r.body).toMatchObject({ ok: true, message: "Risposta registrata. La prenotazione resta valida." });
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no", occupiedFrom: slot(x.d, 18), occupiedTo: slot(x.d, 21, 30) });
    expect(await statusOf(x.booked.b.id)).toBe("BOOKED");
    expect(await eventsOf(x.f.id)).toHaveLength(1);

    const y = await checkScene();
    const bare = await post("record-structure-response", y.call.token, { availability: "unavailable" });
    expect(bare.body).toMatchObject({ ok: true });
    expect(await y.state()).toMatchObject({ occupiedFrom: slot(y.d, 20), occupiedTo: slot(y.d, 21, 30) });
    expect(await statusOf(y.booked.b.id)).toBe("BOOKED");
  });

  it("10. due campi ancora in gioco + intervallo: vale solo lo slot, interval_ignored", async () => {
    const x = await checkScene(["Campo A", "Campo B"]);
    const r = await x.ask();
    expect(r.body).toMatchObject({ ok: true, interval_ignored: true });
    expect(await x.state()).toMatchObject({ status: "ANSWERED", occupiedFrom: slot(x.d, 20), occupiedTo: slot(x.d, 21, 30) });
    expect(await statusOf(x.booked.b.id)).toBe("BOOKED");
  });

  it("11. intervallo fuori dallo slot: V4, nulla registrato; parametri non validi: 422", async () => {
    const x = await checkScene();
    const r = await x.ask({ busy_from: "10:00", busy_to: "11:00" });
    expect(r.body).toEqual({ ok: false, needs_clarification: true, message: "Non ho capito l'orario. Da che ora a che ora è occupato?" });
    expect((await getCallToken(x.call.token))?.result).toBeNull();
    expect(await x.state()).toMatchObject({ status: "CHECKING" });
    expect((await x.ask({ busy_from: "boh" })).status).toBe(422);
    expect((await x.ask({ busy_to: undefined })).status).toBe(422);
    expect((await x.ask({ confirm: "boh" })).status).toBe(422);
  });

  const SAYS_ONE_CHECK = (x: { d: number }) => `In quell'orario c'è una prenotazione: Campo A, ${dayWords(x.d)} dalle 21:30 alle 23. Se confermi la annullo e ${brand.agentNameMid} avvisa il giocatore. Confermi?`;
});

describe("open-slots (Trello #103, fase 4): «Segna disponibile» a voce", () => {
  const ymd = (day: number) => new Date(Date.UTC(2037, 5, 1 + day)).toISOString().slice(0, 10);
  const dayWords = (day: number) => new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(Date.UTC(2037, 5, 1 + day, 12)));
  const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
  const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
  const slotRows = async (fieldId: string) => (await db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId))).sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const openRows = async (fieldId: string) => (await slotRows(fieldId)).filter((r) => r.state === "VERIFIED_FREE");
  const pendingOf = async (callControlId: string) => (await getVoiceContext(callControlId))?.pendingOverwrite ?? null;
  let day = 1700;

  async function scene(opts: { booking?: boolean } = {}) {
    const d = day++;
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Campo A" });
    let b: { id: string; code: string } | undefined;
    const player = await world.player();
    if (opts.booking) {
      [b] = await db
        .insert(schema.bookings)
        .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId: f.id, startAt: slot(d, 21, 30), endAt: slot(d, 23), priceCents: 6000 })
        .returning();
    }
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const body = { field_id: f.id, date: ymd(d), from: "18:30", to: "21:30" };
    return { d, s, f, b, player, call, body, ask: (extra: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => post("open-slots", call.token, { ...body, ...over, ...extra }) };
  }
  const QUESTION = (what: string) => `Segno disponibile ${what}: ${brand.agentNameMid} può prenotarlo subito, senza chiederti conferma. Confermi?`;

  it("1-2. una fascia da verificare: needs_confirmation con la fascia della griglia (nulla scritto); confirm apre e dice NV2; audit con canale voice", async () => {
    const x = await scene();
    const r = await x.ask();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: false, needs_confirmation: true, bookings: 0, can_skip_booked: false });
    expect(r.body.message).toBe(QUESTION(`Campo A ${formatSlot(slot(x.d, 18, 30), slot(x.d, 21, 30))}`));
    expect(await slotRows(x.f.id)).toHaveLength(0);
    expect(await pendingOf(x.call.callControlId)).toMatchObject({ key: expect.stringContaining(`open:${x.f.id}:`), bookings: 0 });
    const done = await x.ask({ confirm: true });
    expect(done.body).toMatchObject({ ok: true, conflicts: 0 });
    expect(done.body.message).toBe(`Perfetto, ho segnato Campo A disponibile ${formatSlot(slot(x.d, 18, 30), slot(x.d, 21, 30))}.`);
    expect((await openRows(x.f.id)).map((q) => q.startAt)).toEqual([slot(x.d, 18, 30)]);
    const [a] = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "slots.opened"))).filter((q) => (q.payload as { structureId?: string }).structureId === x.s.id);
    expect(a!.payload).toMatchObject({ channel: "voice" });
    const tool = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.open_slots"))).filter((q) => (q.payload as { callControlId?: string }).callControlId === x.call.callControlId);
    expect(tool.some((q) => (q.payload as Record<string, unknown>).confirmed === true)).toBe(true);
    expect(await pendingOf(x.call.callControlId)).toBeNull();
  });

  it("3. confirm senza domanda aperta, con altri dati o dopo 10 minuti: chiede di nuovo e non scrive", async () => {
    const x = await scene();
    const first = await x.ask({ confirm: true });
    expect(first.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect(await openRows(x.f.id)).toHaveLength(0);
    const other = await x.ask({ confirm: true }, { from: "20:00", to: "21:30" });
    expect(other.body.needs_confirmation).toBe(true);
    expect(await openRows(x.f.id)).toHaveLength(0);
    await x.ask();
    const pending = (await pendingOf(x.call.callControlId))!;
    await setVoiceContext(x.call.callControlId, { pendingOverwrite: { ...pending, at: new Date(Date.now() - 11 * 60_000).toISOString() } });
    expect((await x.ask({ confirm: true })).body.needs_confirmation).toBe(true);
    expect(await openRows(x.f.id)).toHaveLength(0);
  });

  it("4. sopra una prenotazione: V1 (campo, giorno, orario; mai codice o nome), confirm annulla (NV2 + V3), skip_booked la lascia (V6)", async () => {
    const x = await scene({ booking: true });
    const r = await x.ask({}, { from: "20:00", to: "23:00" });
    expect(r.body).toMatchObject({ ok: false, needs_confirmation: true, bookings: 1, can_skip_booked: true });
    expect(r.body.message).toBe(`In quell'orario c'è una prenotazione: Campo A, ${dayWords(x.d)} dalle 21:30 alle 23. Se confermi la annullo e ${brand.agentNameMid} avvisa il giocatore. Confermi?`);
    expect(r.body.message).not.toContain(x.b!.code);
    expect(r.body.message).not.toContain(x.player.name);
    const done = await x.ask({ confirm: true }, { from: "20:00", to: "23:00" });
    expect(done.body).toMatchObject({ ok: true, conflicts: 1 });
    expect(done.body.message).toBe(`Perfetto, ho segnato Campo A disponibile ${formatSlot(slot(x.d, 20), slot(x.d, 23))}. In quell'orario c'era una prenotazione: ${brand.agentNameMid} avvisa il giocatore.`);
    expect(await statusOf(x.b!.id)).toBe("CANCELLED");

    const y = await scene({ booking: true });
    await y.ask({}, { from: "20:00", to: "23:00" });
    const part = await y.ask({ skip_booked: true }, { from: "20:00", to: "23:00" });
    expect(part.body).toMatchObject({ ok: true, skipped: 1 });
    expect(part.body.message).toBe(`Perfetto, ho segnato Campo A disponibile ${formatSlot(slot(y.d, 20), slot(y.d, 21, 30))}, tranne l'orario della prenotazione, che resta valida.`);
    expect(await statusOf(y.b!.id)).toBe("BOOKED");
    expect((await openRows(y.f.id)).map((q) => q.startAt)).toEqual([slot(y.d, 20)]);
  });

  it("5. una prenotazione in più tra le due chiamate: V2, nulla scritto; solo lo slot prenotato + skip_booked: V7, poi confirm scrive", async () => {
    const x = await scene({ booking: true });
    await x.ask({}, { from: "20:00", to: "23:00" });
    await db.insert(schema.bookings).values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: x.player.id, structureId: x.s.id, fieldId: x.f.id, startAt: slot(x.d, 20), endAt: slot(x.d, 21, 30), priceCents: 6000 });
    const r = await x.ask({ confirm: true }, { from: "20:00", to: "23:00" });
    expect(r.body).toMatchObject({ ok: false, needs_confirmation: true, bookings: 2 });
    expect(r.body.message.startsWith("Le prenotazioni sono cambiate. ")).toBe(true);
    expect(await openRows(x.f.id)).toHaveLength(0);

    const y = await scene({ booking: true });
    await y.ask({}, { from: "21:30", to: "23:00" });
    const left = await y.ask({ skip_booked: true }, { from: "21:30", to: "23:00" });
    expect(left.body).toMatchObject({ ok: false, needs_confirmation: true, message: "Tolto l'orario della prenotazione non resta nulla da registrare. Confermi l'annullamento?" });
    const full = await y.ask({ confirm: true }, { from: "21:30", to: "23:00" });
    expect(full.body).toMatchObject({ ok: true, conflicts: 1 });
    expect((await openRows(y.f.id)).map((q) => q.startAt)).toEqual([slot(y.d, 21, 30)]);
  });

  it("6. sopra una chiusura: dopo confirm gli slot sono disponibili e il resto della chiusura resta", async () => {
    const x = await scene();
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.f.id, startAt: slot(x.d, 15, 30), endAt: slot(x.d, 21, 30), kind: "closed", source: "gestore" });
    await x.ask();
    expect((await x.ask({ confirm: true })).body.ok).toBe(true);
    expect((await openRows(x.f.id)).map((q) => q.startAt)).toEqual([slot(x.d, 18, 30)]);
    expect((await eventsOf(x.f.id)).filter((e) => !e.releasedAt).map((e) => [e.startAt, e.endAt])).toEqual([[slot(x.d, 15, 30), slot(x.d, 18, 30)]]);
  });

  it("7. orari non alla mezz'ora: needs_clarification; tutto già aperto: «Nessun orario da segnare disponibile.» con ok true", async () => {
    const x = await scene();
    const r = await x.ask({}, { from: "18:40", to: "19:10" });
    expect(r.body).toMatchObject({ ok: false, needs_clarification: true, message: "Posso segnare solo orari che iniziano e finiscono all'ora esatta o alla mezza, per esempio dalle 18 alle 19 e 30. Da che ora a che ora è disponibile?" });
    await x.ask();
    await x.ask({ confirm: true });
    const again = await x.ask();
    expect(again.body).toMatchObject({ ok: true, nothing_to_open: true, message: "Nessun orario da segnare disponibile." });
  });

  it("8. 18:00-21:00: la domanda e la frase finale nominano esattamente la fascia chiesta", async () => {
    const x = await scene();
    const r = await x.ask({}, { from: "18:00", to: "21:00" });
    expect(r.body.message).toBe(QUESTION(`Campo A ${formatSlot(slot(x.d, 18), slot(x.d, 21))}`));
    const done = await x.ask({ confirm: true }, { from: "18:00", to: "21:00" });
    expect(done.body.message).toBe(`Perfetto, ho segnato Campo A disponibile ${formatSlot(slot(x.d, 18), slot(x.d, 21))}.`);
  });

  it("8b. non alla mezz'ora: chiede di nuovo e non scrive; «tutto il giorno» 00:00-23:59 vale la fascia di gioco", async () => {
    const x = await scene();
    const r = await x.ask({}, { from: "18:15", to: "19:30" });
    expect(r.body).toMatchObject({ ok: false, needs_clarification: true, message: "Posso segnare solo orari che iniziano e finiscono all'ora esatta o alla mezza, per esempio dalle 18 alle 19 e 30. Da che ora a che ora è disponibile?" });
    expect(await slotRows(x.f.id)).toHaveLength(0);
    const day = await x.ask({}, { from: "00:00", to: "23:59" });
    expect(day.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect(day.body.message).toBe(QUESTION(`Campo A ${formatSlot(slot(x.d, 14), slot(x.d, 23))}`));
    expect((await x.ask({ confirm: true }, { from: "00:00", to: "23:59" })).body.ok).toBe(true);
    expect((await openRows(x.f.id)).map((q) => [q.startAt, q.endAt])).toEqual([[slot(x.d, 14), slot(x.d, 23)]]);
  });

  it("9-10. campo ambiguo o sconosciuto, chiamata del giocatore, senza struttura: come record-external-event; \"true\" accettato, \"boh\" è 422; il riaggancio va a 60 s", async () => {
    const x = await scene();
    const unknown = await post("open-slots", x.call.token, { field_name: "zzz", date: ymd(x.d), from: "18:30", to: "20:00" });
    expect(unknown.body).toMatchObject({ ok: false, needs_clarification: true });
    const none = await callOf({ structureIds: [], userId: x.s.gestoreId });
    expect((await post("open-slots", none.token, x.body)).status).toBe(403);
    expect((await post("open-slots", x.call.token, { ...x.body, confirm: "boh" })).status).toBe(422);
    await x.ask();
    expect((await post("open-slots", x.call.token, { ...x.body, confirm: "true" })).body.ok).toBe(true);
    const y = await scene();
    await setVoiceContext(y.call.callControlId, { hangupNotBefore: new Date(Date.now() + 5000).toISOString(), peerPhone: "+393331234567" });
    hangups.length = 0;
    await y.ask();
    const ms = hangups[hangups.length - 1]!.at.getTime() - Date.now();
    expect(ms).toBeGreaterThan(85_000);
    expect(ms).toBeLessThanOrEqual(90_000);
  });

  it("12. stessa chiamata: apri, occupa, apri di nuovo scrive davvero tutte e tre le volte; e occupa, apri, occupa", async () => {
    const x = await scene();
    const rowsOpen = async () => (await openRows(x.f.id)).length;
    const liveEvents = async () => (await eventsOf(x.f.id)).filter((e) => !e.releasedAt).length;
    await x.ask();
    expect((await x.ask({ confirm: true })).body.ok).toBe(true);
    expect(await rowsOpen()).toBe(1);
    const busy = (extra: Record<string, unknown> = {}) => post("record-external-event", x.call.token, { ...x.body, ...extra });
    const b1 = await busy();
    expect(b1.body.ok).toBe(true);
    expect(await liveEvents()).toBe(1);
    expect(await rowsOpen()).toBe(0);
    await x.ask();
    expect((await x.ask({ confirm: true })).body).toMatchObject({ ok: true });
    // Trello #117: l'occupazione di 3 ore e' uno slot ancora solo: si riapre come una riga sola
    expect(await rowsOpen()).toBe(1);
    expect(await liveEvents()).toBe(0);
    // occupa -> apri -> occupa: la seconda occupazione non e' un duplicato della prima
    const b2 = await busy();
    expect(b2.body.ok).toBe(true);
    expect(await liveEvents()).toBe(1);
  });

  it("11. get-calendar legge «disponibile» per una riga DELEGATED_FREE inserita a mano", async () => {
    const x = await scene();
    await db.insert(schema.slotStates).values({ fieldId: x.f.id, startAt: slot(x.d, 20), endAt: slot(x.d, 21, 30), state: "DELEGATED_FREE", source: "delegation" } as never);
    const r = await post("get-calendar", x.call.token, { date: ymd(x.d), from_time: "20:00", to_time: "21:30", field_name: "Campo A" });
    expect(r.body.message).toContain("disponibile");
  });
});

describe("record-structure-response: orario libero alternativo (Trello #99)", () => {
  let day = 2600;
  const rows = (fieldId: string) => db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId));
  const freeOn = async (fieldId: string, d: number, fromH: number, fromM: number, toH: number, toM: number) =>
    (await rows(fieldId)).some((r) => r.state === "VERIFIED_FREE" && r.startAt <= slot(d, fromH, fromM) && r.endAt >= slot(d, toH, toM));
  const offered = async (userId: string) => (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.kind, "player.option_available"))).filter((r) => r.userId === userId);

  /** Una verifica delle 17:00 (fino alle 18:30) per un giocatore, su una struttura con i campi indicati. */
  async function scene(names = ["Campo A", "Campo B"], hour = 17) {
    const d = day++;
    const s = await world.structure();
    // (D65) a check starting at 23:00 or 00:00 needs the start inside the opening window: open all day
    if (hour === 23 || hour === 0) await db.update(schema.structures).set({ openingTime: "00:00", closingTime: "00:00" }).where(eq(schema.structures.id, s.id));
    const fs: Awaited<ReturnType<typeof world.field>>[] = [];
    for (const n of names) fs.push(await world.field(s.id, { name: n }));
    const p = await world.player({ order: fs.map((f) => f.id), radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const sr = await search(p.id, slot(d, hour), { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
    const check = (await checkFor(fs[0]!.id, slot(d, hour)))!;
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: check.id } }).returning();
    const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call", structureIds: [s.id] });
    const state = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!;
    const ask = (extra: Record<string, unknown> = {}) => post("record-structure-response", call.token, { availability: "unavailable", ...extra });
    return { d, s, fs, p, sr, check, call, state, ask };
  }
  const WHEN = { free_from: "19:00", free_to: "20:30" };

  it("un campo nominato: frase, orario Disponibile, opzione proposta, risultato con freeSlot", async () => {
    const x = await scene();
    const r = await x.ask({ ...WHEN, free_field_name: "campo b" });
    expect(r.body).toEqual({ ok: true, message: "Risposta registrata. Ho segnato disponibile il Campo B dalle 19:00 alle 20:30." });
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
    expect(await freeOn(x.fs[1]!.id, x.d, 19, 0, 20, 30)).toBe(true);
    expect(await freeOn(x.fs[0]!.id, x.d, 19, 0, 20, 30)).toBe(false);
    const offers = await offered(x.p.id);
    expect(offers).toHaveLength(1);
    expect(offers[0]!.payload).toMatchObject({ alternativeTo: slot(x.d, 17).toISOString() });
    expect((await getCallToken(x.call.token))?.result).toMatchObject({ availability: "unavailable", freeSlot: { fields: ["Campo B"], from: "19:00", to: "20:30", opened: true } });
    // la stessa chiamata ripetuta e un duplicato con la stessa frase
    const again = await x.ask({ ...WHEN, free_field_name: "Campo B" });
    expect(again.body).toMatchObject({ ok: true, duplicate: true, message: "Risposta registrata. Ho segnato disponibile il Campo B dalle 19:00 alle 20:30." });
    expect(JSON.stringify(r.body)).not.toContain(x.p.name);
    // the voice answer carries no search, user or option id
    const body = JSON.stringify(r.body);
    const optionIds = (await db.select({ id: schema.searchOptions.id }).from(schema.searchOptions).where(eq(schema.searchOptions.searchId, x.sr.id))).map((o) => o.id);
    for (const id of [x.sr.id, x.p.id, ...optionIds]) expect(body).not.toContain(id);
  });

  it("l'orario libero senza motivo: l'orario chiesto resta «Altro»; senza orario libero il motivo non c'e'", async () => {
    const x = await scene();
    await x.ask({ ...WHEN, free_field_name: "campo b" });
    expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no", reason: "other" });
    const y = await scene();
    await y.ask({});
    expect((await y.state()).reason).toBeNull();
  });

  it("un nome di campo o «tutti i campi» senza gli orari si ignora: il «no» si registra come semplice", async () => {
    for (const extra of [{ free_field_name: "Campo B" }, { free_all_fields: true }]) {
      const x = await scene();
      const r = await x.ask(extra);
      expect(r.body).toEqual({ ok: true, message: "Risposta registrata. Nessuna prenotazione confermata." });
      expect(await x.state()).toMatchObject({ status: "ANSWERED", answer: "no" });
      expect((await getCallToken(x.call.token))?.result).not.toHaveProperty("freeSlot");
      expect(await offered(x.p.id)).toHaveLength(0);
    }
  });

  it("un orario libero dopo la mezzanotte della verifica (23:00-00:30, libero 00:30-02:00) e il giorno dopo", async () => {
    const x = await scene(["Campo Unico"], 23);
    const r = await x.ask({ free_from: "00:30", free_to: "02:00" });
    expect(r.body).toMatchObject({ ok: true });
    const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, x.check.id))).find((e) => e.type === "availability.check.alternative");
    expect(audit).toBeDefined();
    expect(new Date((audit!.payload as { from: string }).from).getTime()).toBe(slot(x.d + 1, 0, 30).getTime());
    expect(new Date((audit!.payload as { to: string }).to).getTime()).toBe(slot(x.d + 1, 2, 0).getTime());
  });

  it("check 23:00-00:30, free 00:00-01:30: the interval starts after the check start so it is the next day", async () => {
    const x = await scene(["Campo Unico"], 23);
    const r = await x.ask({ free_from: "00:00", free_to: "01:30" });
    expect(r.body).toMatchObject({ ok: true });
    const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, x.check.id))).find((e) => e.type === "availability.check.alternative");
    expect(audit).toBeDefined();
    expect(new Date((audit!.payload as { from: string }).from).getTime()).toBe(slot(x.d + 1, 0, 0).getTime());
    expect(new Date((audit!.payload as { to: string }).to).getTime()).toBe(slot(x.d + 1, 1, 30).getTime());
  });

  it("check 00:00-01:30, free 22:00-23:30: the evening before the check, not 20 hours after it", async () => {
    const x = await scene(["Campo Unico"], 0);
    const r = await x.ask({ free_from: "22:00", free_to: "23:30" });
    expect(r.body).toMatchObject({ ok: true });
    const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, x.check.id))).find((e) => e.type === "availability.check.alternative");
    expect(audit).toBeDefined();
    expect(new Date((audit!.payload as { from: string }).from).getTime()).toBe(slot(x.d - 1, 22, 0).getTime());
    expect(new Date((audit!.payload as { to: string }).to).getTime()).toBe(slot(x.d - 1, 23, 30).getTime());
  });

  it("late path: the safety hangup is pushed on a clarification and on the recorded interval", async () => {
    const x = await scene();
    expect((await x.ask()).body).toMatchObject({ ok: true });
    await setVoiceContext(x.call.callControlId, { hangupNotBefore: new Date(Date.now() + 5000).toISOString(), peerPhone: "+393331234567" });
    hangups.length = 0;
    // two fields and no field name: the late branch asks, the call stays open for the answer
    expect((await x.ask(WHEN)).body).toMatchObject({ needs_clarification: true });
    let ms = hangups[hangups.length - 1]!.at.getTime() - Date.now();
    expect(ms).toBeGreaterThan(85_000);
    expect(ms).toBeLessThanOrEqual(90_000);
    hangups.length = 0;
    expect((await x.ask({ ...WHEN, free_all_fields: true })).body).toMatchObject({ ok: true });
    ms = hangups[hangups.length - 1]!.at.getTime() - Date.now();
    expect(ms).toBeGreaterThan(85_000);
    expect(ms).toBeLessThanOrEqual(90_000);
  });

  it("tutti i campi del formato", async () => {
    const x = await scene();
    const r = await x.ask({ ...WHEN, free_all_fields: true });
    expect(r.body).toEqual({ ok: true, message: "Risposta registrata. Ho segnato disponibili tutti i campi da calcio a 5 dalle 19:00 alle 20:30." });
    for (const f of x.fs) expect(await freeOn(f.id, x.d, 19, 0, 20, 30)).toBe(true);
    expect((await getCallToken(x.call.token))?.result).toMatchObject({ freeSlot: { fields: "all", opened: true } });
  });

  it("un solo campo del formato: il campo non serve", async () => {
    const x = await scene(["Campo Unico"]);
    const r = await x.ask(WHEN);
    expect(r.body).toEqual({ ok: true, message: "Risposta registrata. Ho segnato disponibile il Campo Unico dalle 19:00 alle 20:30." });
    expect(await freeOn(x.fs[0]!.id, x.d, 19, 0, 20, 30)).toBe(true);
  });

  it("più campi e nessun campo (o nome sconosciuto): chiede il campo, nulla registrato", async () => {
    const x = await scene();
    for (const extra of [{}, { free_field_name: "Gamma" }]) {
      const r = await x.ask({ ...WHEN, ...extra });
      expect(r.body).toEqual({ ok: false, needs_clarification: true, message: "Su quale campo è libero dalle 19:00 alle 20:30? Campo A, Campo B, oppure tutti?", options: ["Campo A", "Campo B", "tutti"] });
    }
    expect((await getCallToken(x.call.token))?.result).toBeNull();
    expect(await x.state()).toMatchObject({ status: "CHECKING" });
    expect(await freeOn(x.fs[0]!.id, x.d, 19, 0, 20, 30)).toBe(false);
  });

  it("orari non alla mezz'ora, mancanti o illeggibili: chiede di nuovo, nulla registrato", async () => {
    const x = await scene(["Campo Unico"]);
    const half = await x.ask({ free_from: "19:15", free_to: "20:30" });
    expect(half.body).toEqual({ ok: false, needs_clarification: true, message: "Gli orari vanno all'ora esatta o alla mezza. Da che ora a che ora è libero?" });
    for (const extra of [{ free_from: "19:00" }, { free_to: "20:30" }, { free_from: "boh", free_to: "20:30" }]) {
      const r = await x.ask(extra);
      expect(r.body).toEqual({ ok: false, needs_clarification: true, message: "Non ho capito l'orario. Da che ora a che ora è libero?" });
    }
    expect((await getCallToken(x.call.token))?.result).toBeNull();
    expect(await x.state()).toMatchObject({ status: "CHECKING" });
  });

  it("l'orario libero si sovrappone a quello occupato", async () => {
    const x = await scene(["Campo Unico"]);
    const r = await x.ask({ busy_from: "17:00", busy_to: "19:30", free_from: "19:00", free_to: "20:30" });
    expect(r.body).toEqual({ ok: false, needs_clarification: true, message: "L'orario libero si sovrappone a quello occupato. Da che ora a che ora è libero?" });
    expect(await x.state()).toMatchObject({ status: "CHECKING" });
  });

  it("l'orario libero comprende quello chiesto: chiede se l'orario chiesto e libero", async () => {
    const x = await scene(["Campo Unico"]);
    const r = await x.ask({ free_from: "16:30", free_to: "19:00" });
    expect(r.body).toEqual({ ok: false, needs_clarification: true, message: "Dalle 16:30 alle 19:00 comprende l'orario che ti ho chiesto. Allora dalle 17:00 alle 18:30 è libero, sì o no?" });
    expect(await x.state()).toMatchObject({ status: "CHECKING" });
  });

  it("conferma: il «no» sopra una prenotazione chiede conferma e il confirm porta l'orario libero", async () => {
    const x = await scene(["Campo Unico"]);
    const booked = await bookedSlot(world, x.s, x.fs[0]!, slot(x.d, 18, 30));
    const body = { busy_from: "17:00", busy_to: "20:00", free_from: "21:00", free_to: "22:30" };
    const asked = await x.ask(body);
    expect(asked.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect(await freeOn(x.fs[0]!.id, x.d, 21, 0, 22, 30)).toBe(false);
    expect((await getCallToken(x.call.token))?.result).toBeNull();
    const done = await x.ask({ ...body, confirm: true });
    expect(done.body.ok).toBe(true);
    expect(done.body.message).toContain("Ho segnato disponibile il Campo Unico dalle 21:00 alle 22:30.");
    expect(await freeOn(x.fs[0]!.id, x.d, 21, 0, 22, 30)).toBe(true);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, booked.b.id)))[0]!.status).toBe("CANCELLED");
  });

  it("dopo il «no» senza orario: l'orario libero detto dopo si registra una volta sola", async () => {
    const x = await scene();
    const first = await x.ask();
    expect(first.body).toMatchObject({ ok: true, message: "Risposta registrata. Nessuna prenotazione confermata." });
    expect(await offered(x.p.id)).toHaveLength(0);
    const late = await x.ask({ ...WHEN, free_all_fields: true });
    expect(late.body).toEqual({ ok: true, message: "Risposta registrata. Ho segnato disponibili tutti i campi da calcio a 5 dalle 19:00 alle 20:30." });
    expect(await freeOn(x.fs[1]!.id, x.d, 19, 0, 20, 30)).toBe(true);
    expect((await getCallToken(x.call.token))?.result).toMatchObject({ availability: "unavailable", freeSlot: { fields: "all", opened: true } });
    const again = await x.ask({ ...WHEN, free_all_fields: true });
    expect(again.body).toMatchObject({ ok: true, duplicate: true });
    // una disponibilita diversa dopo il risultato non cambia nulla
    expect((await x.ask({ availability: "available" })).body.ok).toBe(false);
  });
});

describe("answer-move-request fuori dalla chiamata di spostamento (Trello #136)", () => {
  beforeAll(() => setDomainConfig({ moveRequests: true }));
  afterAll(() => setDomainConfig({ moveRequests: false }));

  async function pendingMove(s: { id: string }, fieldId: string, day: number, hour = 20) {
    const player = await world.player();
    const start = slot(day, hour);
    const [booking] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
      .returning();
    const to = slot(day, hour + 2);
    const r = await requestMove({ bookingId: booking!.id, startAt: to, actor: { userId: player.id, role: "player", channel: "pwa" } });
    if (r.status !== "requested") throw new Error(`request failed: ${r.status}`);
    const row = async () => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, r.requestId)))[0]!;
    return { booking: booking!, start, to, requestId: r.requestId, row };
  }

  it("nessuna richiesta in attesa: lo dice; una sola: accettare chiede conferma, `confirmed: true` sposta; rifiutare non chiede conferma", async () => {
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Campo B" });
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    expect((await post("answer-move-request", call.token, { answer: "accept" })).body).toMatchObject({ ok: false, message: "Non ci sono richieste di spostamento in attesa di una tua risposta." });

    const m = await pendingMove(s, f.id, 330);
    const ask = await post("answer-move-request", call.token, { answer: "accept" });
    expect(ask.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect(ask.body.message).toBe(`Il giocatore chiede di spostare la prenotazione: Campo B, ${formatSlot(m.booking.startAt, m.booking.endAt)}. Nuovo orario: ${formatSlot(m.to, new Date(m.to.getTime() + 90 * 60_000))}. Se accetti la sposto subito. Confermi?`);
    expect(ask.body.message).not.toContain(m.booking.code);
    expect((await m.row()).status).toBe("pending");
    expect(hangups).toHaveLength(0);

    const done = await post("answer-move-request", call.token, { answer: "accept", confirmed: "true" });
    expect(done.body).toMatchObject({ ok: true });
    expect((await m.row()).status).toBe("accepted");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, m.booking.id)))[0]!.startAt.getTime()).toBe(m.to.getTime());
    expect(hangups).toHaveLength(0);

    // rifiuto senza prenotazione scelta né giorno: chiede conferma come l'accettazione
    const f2 = await world.field(s.id, { name: "Campo C" });
    const d = await pendingMove(s, f2.id, 331);
    const declAsk = await post("answer-move-request", call.token, { answer: "decline", reason: "occupato" });
    expect(declAsk.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect(declAsk.body.message).toMatch(/^Il giocatore chiede di spostare la prenotazione: Campo C, .*\. Nuovo orario: .*\. Se rifiuti la prenotazione resta com'è\. Confermi il rifiuto\?$/);
    expect((await d.row()).status).toBe("pending");
    const decl = await post("answer-move-request", call.token, { answer: "decline", reason: "occupato", confirmed: true });
    expect(decl.body).toMatchObject({ ok: true });
    expect(await d.row()).toMatchObject({ status: "declined", declineReason: "occupato" });
    expect((await post("answer-move-request", call.token, { answer: "accept", confirmed: "boh" })).status).toBe(422);
  });

  it("`confirmed: true` senza la domanda prima non sposta; più richieste: chiede quale, find-booking sceglie", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: "Campo A" });
    const b = await world.field(s.id, { name: "Campo B" });
    const m1 = await pendingMove(s, a.id, 332);
    const m2 = await pendingMove(s, b.id, 333);
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const which = await post("answer-move-request", call.token, { answer: "accept", confirmed: true });
    expect(which.body).toMatchObject({ ok: false, needs_clarification: true });
    expect(which.body.message).toMatch(/^Ci sono 2 richieste di spostamento in attesa: Campo A, .*; Campo B, .*\. Di quale parli\?$/);
    // giorno e ora della prenotazione nel parametro: sceglie quella
    const day = new Date(Date.UTC(2037, 5, 1 + 333)).toISOString().slice(0, 10);
    expect((await post("answer-move-request", call.token, { answer: "accept", date: day, from_time: "20:00" })).body).toMatchObject({ needs_confirmation: true });
    expect((await m1.row()).status).toBe("pending");
    await post("answer-move-request", call.token, { answer: "accept", date: "2037-01-01" }).then((r) => expect(r.body.message).toBe("Non ci sono richieste di spostamento in attesa di una tua risposta."));
    await post("find-booking", call.token, { date: day, from_time: "20:00" });
    // confirm senza domanda previa (quella fatta sopra e' stata dimenticata): chiede conferma e non sposta
    await setVoiceContext(call.callControlId, { pendingMoveAnswer: null });
    const first = await post("answer-move-request", call.token, { answer: "accept", confirmed: true });
    expect(first.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect((await m2.row()).status).toBe("pending");
    expect((await post("answer-move-request", call.token, { answer: "accept", confirmed: true })).body.ok).toBe(true);
    expect((await m2.row()).status).toBe("accepted");
    expect((await m1.row()).status).toBe("pending");
  });
});

describe("answer-move-request: rifiuto e prenotazione scelta (Trello #136)", () => {
  beforeAll(() => setDomainConfig({ moveRequests: true }));
  afterAll(() => setDomainConfig({ moveRequests: false }));

  async function pendingMove(s: { id: string }, fieldId: string, day: number, hour = 20) {
    const player = await world.player();
    const start = slot(day, hour);
    const [booking] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
      .returning();
    const r = await requestMove({ bookingId: booking!.id, startAt: slot(day, hour + 2), actor: { userId: player.id, role: "player", channel: "pwa" } });
    if (r.status !== "requested") throw new Error(`request failed: ${r.status}`);
    const row = async () => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, r.requestId)))[0]!;
    return { booking: booking!, start, row };
  }

  it("prenotazione scelta senza richiesta + rifiuto senza data: chiede quale, l'altra richiesta resta intatta", async () => {
    const s = await world.structure();
    const a = await world.field(s.id, { name: "Campo A" });
    const b = await world.field(s.id, { name: "Campo B" });
    const withRequest = await pendingMove(s, a.id, 336);
    // prenotazione senza richiesta
    const player = await world.player();
    const start = slot(337, 18);
    const [plain] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId: b.id, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
      .returning();
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const day = new Date(Date.UTC(2037, 5, 1 + 337)).toISOString().slice(0, 10);
    await post("find-booking", call.token, { date: day, from_time: "18:00" });
    const r = await post("answer-move-request", call.token, { answer: "decline", reason: "no" });
    expect(r.body).toMatchObject({ ok: false, needs_clarification: true });
    expect(r.body.message).toMatch(/^Per questa prenotazione non c'è nessuna richiesta di spostamento in attesa\. In attesa ci sono: Campo A, .*nuovo orario .*\. A quale rispondi\? Dimmi il giorno e l'orario\.$/);
    expect(r.body.message).not.toContain(player.name ?? "\u0000");
    expect((await withRequest.row()).status).toBe("pending");
    const again = await post("answer-move-request", call.token, { answer: "decline", confirmed: true });
    expect(again.body).toMatchObject({ ok: false, needs_clarification: true });
    expect((await withRequest.row()).status).toBe("pending");
    expect(plain!.id).toBeTruthy();
  });

  it("richiesta trovata per ripiego: anche il rifiuto chiede conferma e `confirmed: true` rifiuta", async () => {
    const s = await world.structure();
    const f = await world.field(s.id, { name: "Campo D" });
    const m = await pendingMove(s, f.id, 338);
    const call = await callOf({ structureIds: [s.id], userId: s.gestoreId });
    const ask = await post("answer-move-request", call.token, { answer: "decline" });
    expect(ask.body).toMatchObject({ ok: false, needs_confirmation: true });
    expect((await m.row()).status).toBe("pending");
    const done = await post("answer-move-request", call.token, { answer: "decline", confirmed: true });
    expect(done.body).toMatchObject({ ok: true });
    expect((await m.row()).status).toBe("declined");
  });
});

describe("pending_checks (Trello #136)", () => {
  it("elenca le altre verifiche in attesa, mai quella della chiamata, senza dati dei giocatori; non per il giocatore di uno spostamento", async () => {
    const { buildAssistantVariables } = await import("../../src/channels/voice-variables");
    const { baseVoiceVariables } = await import("../../src/channels/templates");
    const s = await world.structure();
    const f = await world.field(s.id, { name: `Arena ${randomUUID().slice(0, 4)}` });
    const p1 = await world.player({ order: [f.id], radiusKm: 40 });
    const p2 = await world.player({ order: [f.id], radiusKm: 40 });
    const t1 = slot(350, 19);
    const t2 = slot(351, 20);
    await search(p1.id, t1, await onlyStructures([s.id]));
    await search(p2.id, t2, await onlyStructures([s.id]));
    const c1 = (await checkFor(f.id, t1))!;
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { checkId: c1.id } }).returning();

    const inbound = await buildAssistantVariables(baseVoiceVariables("inbound"), { structureIds: [s.id] });
    const parts = inbound.pending_checks!.split("; ");
    expect(parts).toHaveLength(2);
    for (const part of parts) expect(part).toMatch(/^calcio a \d+ \S+ \d+ \S+ dalle \d+(:\d+)? alle \d+(:\d+)?$/);

    const outbound = await buildAssistantVariables(baseVoiceVariables("availability_check"), { outboxId: row!.id });
    expect(outbound.pending_checks!.split("; ")).toHaveLength(1);
    expect(outbound.pending_checks).toContain("dalle 20 alle");
    expect(outbound.pending_checks).not.toContain("dalle 19 alle");
    for (const v of [inbound.pending_checks!, outbound.pending_checks!]) {
      expect(v).not.toContain(p1.name ?? "\u0000");
      expect(v).not.toContain(p2.name ?? "\u0000");
    }
    const toPlayer = await buildAssistantVariables({ ...baseVoiceVariables("move_request"), callee_role: "player" }, { structureIds: [s.id] });
    expect(toPlayer.pending_checks ?? "").toBe("");
  });
});

/* ───────────────────────── Trello #136: ricorrenza, avvisi, liberare, spostare, verifiche ───────────────────────── */

describe("tool vocali del gestore (Trello #136)", () => {
  type Obj = Record<string, unknown>;
  const ymd = (day: number) => new Date(Date.UTC(2037, 5, 1 + day)).toISOString().slice(0, 10);
  const dayWords = (day: number) => new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(Date.UTC(2037, 5, 1 + day, 12)));
  const longDay = (day: number) => new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(Date.UTC(2037, 5, 1 + day, 12)));
  /** Il primo giorno d >= from con il giorno della settimana ISO `wd`. */
  const dayWith = (from: number, wd: number) => {
    let d = from;
    while (((new Date(Date.UTC(2037, 5, 1 + d)).getUTCDay() + 6) % 7) + 1 !== wd) d++;
    return d;
  };
  const gestoreCall = (s: { id: string; gestoreId: string }) => callOf({ structureIds: [s.id], userId: s.gestoreId });
  const actorOfStructure = (s: { gestoreId: string }) => ({ userId: s.gestoreId, role: "gestore" as const, channel: "pwa" as const });
  const rows = (fieldId: string) => db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId));
  const freeRows = async (fieldId: string) => (await rows(fieldId)).filter((r) => r.state === "VERIFIED_FREE");
  let day = 2400;

  describe("open-slots: ricorrenza settimanale", () => {
    async function scene() {
      const s = await world.structure();
      const f = await world.field(s.id, { name: "Campo A" });
      const d0 = dayWith(day, 4);
      day = d0 + 40;
      const call = await gestoreCall(s);
      const body = { field_id: f.id, date: ymd(d0), from: "21:00", to: "22:30", weekdays: [4], period_to: ymd(d0 + 21) };
      return { s, f, d0, call, body, ask: (extra: Obj = {}) => post("open-slots", call.token, { ...body, ...extra }) };
    }

    it("la domanda non scrive; confirm segna disponibili solo i giovedì; confirm con altri dati è una prima chiamata", async () => {
      const x = await scene();
      const q = await x.ask();
      expect(q.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(q.body.message).toBe(`Ogni giovedì dalle 21 alle 22:30, Campo A, fino al ${longDay(x.d0 + 21)}: ${brand.agentNameMid} lo prenota subito, senza chiederti conferma. Confermi?`);
      expect(await rows(x.f.id)).toHaveLength(0);
      // altri dati con confirm: di nuovo la domanda
      const other = await x.ask({ confirm: true, weekdays: [3] });
      expect(other.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(await rows(x.f.id)).toHaveLength(0);
      expect((await x.ask()).body.needs_confirmation).toBe(true);
      const done = await x.ask({ confirm: "true" });
      expect(done.body).toMatchObject({ ok: true });
      expect(done.body.message).toBe(`Perfetto, ho segnato Campo A disponibile ogni giovedì dalle 21 alle 22:30, fino al ${longDay(x.d0 + 21)}.`);
      const free = await freeRows(x.f.id);
      // una riga per giovedì, di 90 minuti
      expect(free).toHaveLength(4);
      expect(free.every((r) => r.endAt.getTime() - r.startAt.getTime() === 90 * 60_000)).toBe(true);
      const days = [...new Set(free.map((r) => r.startAt.toISOString().slice(0, 10)))].sort();
      expect(days).toEqual([0, 7, 14, 21].map((n) => ymd(x.d0 + n)));
      const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.open_slots"))).filter((q2) => (q2.payload as { callControlId?: string; status?: string }).callControlId === x.call.callControlId);
      expect(audit.some((q2) => (q2.payload as { status?: string }).status === "applied")).toBe(true);
      expect(audit[0]!.payload).toMatchObject({ recurring: true, weekdays: [4] });
    });

    it("non sovrascrive: l'orario occupato di un giovedì resta com'è e la domanda dice che li salta", async () => {
      const x = await scene();
      const start = slot(x.d0 + 7, 21);
      const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: start, to: plus(start, 60), actor: actorOfStructure(x.s) });
      const q = await x.ask();
      expect(q.body.message).toContain("Salto gli orari già occupati o chiusi.");
      const done = await x.ask({ confirm: true });
      expect(done.body.message).toContain("Ho saltato gli orari già occupati o chiusi.");
      const free = await freeRows(x.f.id);
      // il secondo giovedì resta aperto solo dopo l'occupazione (22:00-22:30)
      expect(free).toHaveLength(4);
      expect(free.some((r) => r.startAt < plus(start, 60) && r.endAt > start)).toBe(false);
      expect(free.filter((r) => r.endAt.getTime() - r.startAt.getTime() === 30 * 60_000).map((r) => r.startAt.getTime())).toEqual([plus(start, 60).getTime()]);
      const [e] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, ev.eventId!));
      expect(e!.releasedAt).toBeNull();
    });

    it("senza period_to chiede fino a quando; fine già passata o prima dell'inizio; oltre 400 giorni; non alla mezz'ora", async () => {
      const x = await scene();
      const { period_to: _drop, ...noEnd } = x.body;
      const missing = await post("open-slots", x.call.token, noEnd);
      expect(missing.body).toMatchObject({ ok: false, needs_clarification: true, message: "Fino a quando? Dimmi una data, per esempio fino a fine marzo." });
      const before = await x.ask({ period_to: ymd(x.d0 - 1) });
      expect(before.body).toMatchObject({ needs_clarification: true, message: "Quella data è già passata. Fino a quando lo segno disponibile?" });
      const past = await x.ask({ date: "2020-01-02", period_to: "2020-02-01" });
      expect(past.body.message).toBe("Quella data è già passata. Fino a quando lo segno disponibile?");
      const long = await x.ask({ period_to: ymd(x.d0 + 401) });
      expect(long.body).toMatchObject({ needs_clarification: true, message: `Posso arrivare al massimo fino al ${longDay(x.d0 + 400)}. Fino a quando lo segno disponibile?` });
      const half = await x.ask({ from: "21:10" });
      expect(half.body.needs_clarification).toBe(true);
      expect((await x.ask({ weekdays: [8] })).status).toBe(422);
      expect((await x.ask({ weekdays: [] })).status).not.toBe(422);
      expect(await rows(x.f.id)).toHaveLength(0);
    });

    it("tutto già aperto: nessun orario da segnare; senza weekdays vale il giorno singolo di sempre", async () => {
      const x = await scene();
      await x.ask();
      expect((await x.ask({ confirm: true })).body.ok).toBe(true);
      const again = await x.ask();
      expect(again.body).toMatchObject({ ok: true, nothing_to_open: true });
      expect(again.body.message).toContain("In quei giorni non c'è nessun orario da segnare disponibile");
      const single = await post("open-slots", x.call.token, { field_id: x.f.id, date: ymd(x.d0 + 1), from: "18:30", to: "21:30" });
      expect(single.body.message).toMatch(/^Segno disponibile Campo A /);
    });
  });

  describe("release-events", () => {
    it("un evento: la domanda non scrive, confirm lo libera; senza evento lo dice", async () => {
      const s = await world.structure();
      const f = await world.field(s.id, { name: "Campo A" });
      const d = day++;
      const start = slot(d, 20);
      const ev = await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: start, to: plus(start, 90), actor: actorOfStructure(s) });
      const call = await gestoreCall(s);
      const body = { date: ymd(d), from_time: "20:30", field_name: "campo a" };
      const q = await post("release-events", call.token, body);
      expect(q.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(q.body.message).toBe(`Libero Campo A, ${dayWords(d)} dalle 20 alle 21:30: torna disponibile e ${brand.agentNameMid} può prenotarlo subito. Confermi?`);
      expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, ev.eventId!)))[0]!.releasedAt).toBeNull();
      const done = await post("release-events", call.token, { ...body, confirm: true });
      expect(done.body).toMatchObject({ ok: true, message: `Perfetto, Campo A, ${dayWords(d)} dalle 20 alle 21:30 è di nuovo disponibile.` });
      expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, ev.eventId!)))[0]!.releasedAt).not.toBeNull();
      const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.release_events"))).filter((a) => (a.payload as { callControlId?: string }).callControlId === call.callControlId);
      expect(audit.length).toBeGreaterThanOrEqual(1);
      const none = await post("release-events", call.token, { date: ymd(d + 1) });
      expect(none.body).toMatchObject({ ok: false, message: "Non trovo orari occupati o chiusi da liberare. Vuoi controllare un altro giorno?" });
    });

    it("più eventi: chiede quale; confirm senza domanda non scrive", async () => {
      const s = await world.structure();
      const a = await world.field(s.id, { name: "Campo A" });
      const b = await world.field(s.id, { name: "Campo B" });
      const d = day++;
      for (const f of [a, b]) await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(d, 20), to: slot(d, 21, 30), actor: actorOfStructure(s) });
      const call = await gestoreCall(s);
      const which = await post("release-events", call.token, { date: ymd(d), confirm: true });
      expect(which.body).toMatchObject({ ok: false, needs_clarification: true });
      expect(which.body.message).toMatch(/^Ho più di un orario occupato o chiuso: Campo A, .*; Campo B, .*\. Quale intendi\?$/);
      const one = await post("release-events", call.token, { date: ymd(d), field_name: "Campo B", confirm: true });
      expect(one.body.needs_confirmation).toBe(true);
      expect(await db.select().from(schema.externalEvents).where(and(eq(schema.externalEvents.fieldId, b.id), isNull(schema.externalEvents.releasedAt)))).toHaveLength(1);
    });

    it("ricorrenza: senza series chiede una o tutte; series from libera da quella data in poi e lascia le precedenti", async () => {
      const s = await world.structure();
      const f = await world.field(s.id, { name: "Campo A" });
      const d0 = dayWith(day, 4);
      day = d0 + 40;
      const r = await createRecurringEvents(s.id, { kind: "busy", fieldId: f.id, weekdays: [4], fromTime: "21:00", toTime: "22:30", periodFrom: ymd(d0), periodTo: ymd(d0 + 21) }, actorOfStructure(s));
      expect(r.status).toBe("applied");
      const call = await gestoreCall(s);
      const second = ymd(d0 + 7);
      const ask = await post("release-events", call.token, { date: second });
      expect(ask.body).toMatchObject({ ok: false, needs_clarification: true, message: `Si ripete ogni settimana. Libero solo ${dayWords(d0 + 7)} o anche tutte le date dopo?` });
      const q = await post("release-events", call.token, { date: second, series: "from" });
      expect(q.body.needs_confirmation).toBe(true);
      expect(q.body.message).toBe(`Libero Campo A, ogni giovedì dalle 21 alle 22:30, da ${dayWords(d0 + 7)} in poi: quegli orari tornano disponibili e ${brand.agentNameMid} può prenotarli subito. Le date prima restano come sono. Confermi?`);
      // «una sola» e «da qui in poi» sono domande diverse
      expect((await post("release-events", call.token, { date: second, series: "one", confirm: true })).body.needs_confirmation).toBe(true);
      expect((await post("release-events", call.token, { date: second, series: "from" })).body.needs_confirmation).toBe(true);
      const done = await post("release-events", call.token, { date: second, series: "from", confirm: true });
      expect(done.body.ok).toBe(true);
      expect(done.body.message).toBe(`Perfetto, ho liberato Campo A, ogni giovedì dalle 21 alle 22:30, da ${dayWords(d0 + 7)} in poi.`);
      const evs = (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, f.id))).sort((x, y) => x.startAt.getTime() - y.startAt.getTime());
      expect(evs).toHaveLength(4);
      expect(evs.map((e) => e.releasedAt !== null)).toEqual([false, true, true, true]);
    });

    it("chiusura di tutta la struttura: una voce sola, confirm la riapre su ogni campo", async () => {
      const s = await world.structure();
      const a = await world.field(s.id, { name: "Campo A" });
      const b = await world.field(s.id, { name: "Campo B" });
      const d = day++;
      const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, s.id));
      const r = dayRange(ymd(d), st!)!;
      const closed = await closeSeen({ structureId: s.id, ranges: [{ from: r.from, to: r.to }], actor: actorOfStructure(s) });
      expect(closed.status).toBe("applied");
      const call = await gestoreCall(s);
      const q = await post("release-events", call.token, { date: ymd(d) });
      expect(q.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(q.body.message).toBe(`Riapro tutta la struttura ${dayWords(d)}: i campi tornano disponibili e ${brand.agentNameMid} può prenotarli subito. Confermi?`);
      const done = await post("release-events", call.token, { date: ymd(d), confirm: true });
      expect(done.body).toMatchObject({ ok: true, message: `Perfetto, la struttura è di nuovo disponibile ${dayWords(d)}.` });
      for (const f of [a, b]) expect(await db.select().from(schema.externalEvents).where(and(eq(schema.externalEvents.fieldId, f.id), isNull(schema.externalEvents.releasedAt)))).toHaveLength(0);
    });
  });

  describe("structure-notice", () => {
    it("add: con più campi chiede a cosa vale; il campo o la struttura; confirm pubblica; testo non valido; duplicato", async () => {
      const s = await world.structure();
      await world.field(s.id, { name: "Campo A" });
      const b = await world.field(s.id, { name: "Campo B" });
      const call = await gestoreCall(s);
      const text = "tre luci su quattro spente";
      expect((await post("structure-notice", call.token, { action: "add", text })).body).toMatchObject({ ok: false, needs_clarification: true, message: "L'avviso vale per un solo campo o per tutta la struttura?" });
      expect((await post("structure-notice", call.token, { action: "add", text: "ok" })).body.message).toBe("Non ho capito il testo dell'avviso. Cosa devo scrivere?");
      expect((await post("structure-notice", call.token, { action: "add", text: "x".repeat(301) })).body.message).toBe("L'avviso è troppo lungo. Dimmelo in una frase breve.");
      expect((await post("structure-notice", call.token, { action: "boh" })).status).toBe(422);
      const q = await post("structure-notice", call.token, { action: "add", text, field_name: "Campo B" });
      expect(q.body).toMatchObject({ ok: false, needs_confirmation: true, message: `Pubblico questo avviso per Campo B: «${text}». Lo vede chi cerca un campo e chi ha già prenotato. Confermi?` });
      const live = () => db.select().from(schema.notices).where(and(eq(schema.notices.structureId, s.id), isNull(schema.notices.removedAt)));
      expect(await live()).toHaveLength(0);
      // altri dati con confirm: di nuovo la domanda
      expect((await post("structure-notice", call.token, { action: "add", text, field_name: "Campo A", confirm: true })).body.needs_confirmation).toBe(true);
      expect(await live()).toHaveLength(0);
      await post("structure-notice", call.token, { action: "add", text, field_name: "Campo B" });
      const done = await post("structure-notice", call.token, { action: "add", text, field_name: "Campo B", confirm: true });
      expect(done.body).toMatchObject({ ok: true, message: "Perfetto, l'avviso per Campo B è pubblicato. Quando è risolto dimmelo e lo tolgo." });
      expect((await live()).map((n) => n.fieldId)).toEqual([b.id]);
      expect((await post("structure-notice", call.token, { action: "add", text, field_name: "Campo B" })).body).toMatchObject({ ok: false, message: "Questo avviso è già pubblicato." });
      // tutta la struttura
      const whole = await post("structure-notice", call.token, { action: "add", text: "parcheggio chiuso", whole_structure: "true" });
      expect(whole.body.message).toBe("Pubblico questo avviso per tutta la struttura: «parcheggio chiuso». Lo vede chi cerca un campo e chi ha già prenotato. Confermi?");
      await post("structure-notice", call.token, { action: "add", text: "parcheggio chiuso", whole_structure: true, confirm: true });
      expect((await live()).filter((n) => n.fieldId === null)).toHaveLength(1);
      // l'audit non porta il testo
      const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.structure_notice"))).filter((q2) => (q2.payload as { callControlId?: string }).callControlId === call.callControlId);
      expect(audit.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(audit.map((q2) => q2.payload))).not.toContain("luci");
    });

    it("remove: nessun avviso, quale tra più, domanda e confirm lo tolgono", async () => {
      const s = await world.structure();
      await world.field(s.id, { name: "Campo A" });
      await world.field(s.id, { name: "Campo B" });
      const call = await gestoreCall(s);
      expect((await post("structure-notice", call.token, { action: "remove" })).body).toMatchObject({ ok: false, message: "In questo momento non ci sono avvisi pubblicati." });
      const op = { structureId: s.id, actor: actorOfStructure(s) };
      await addStructureNotice({ ...op, fieldId: null, text: "parcheggio chiuso" });
      await addStructureNotice({ ...op, fieldId: null, text: "spogliatoi chiusi" });
      const which = await post("structure-notice", call.token, { action: "remove" });
      expect(which.body).toMatchObject({ ok: false, needs_clarification: true });
      expect(which.body.message).toMatch(/^Ci sono più avvisi: tutta la struttura: .*; tutta la struttura: .*\. Quale tolgo\?$/);
      const q = await post("structure-notice", call.token, { action: "remove", text: "parcheggio" });
      expect(q.body).toMatchObject({ ok: false, needs_confirmation: true, message: "Tolgo l'avviso per tutta la struttura: «parcheggio chiuso». Confermi?" });
      const done = await post("structure-notice", call.token, { action: "remove", text: "parcheggio", confirm: true });
      expect(done.body).toMatchObject({ ok: true, message: "Perfetto, ho tolto l'avviso." });
      const live = await db.select().from(schema.notices).where(and(eq(schema.notices.structureId, s.id), isNull(schema.notices.removedAt)));
      expect(live.map((n) => n.text)).toEqual(["spogliatoi chiusi"]);
    });
  });

  describe("request-move", () => {
    beforeAll(() => setDomainConfig({ moveRequests: true }));
    afterAll(() => setDomainConfig({ moveRequests: false }));

    async function scene() {
      const s = await world.structure();
      const a = await world.field(s.id, { name: "Campo A" });
      const b = await world.field(s.id, { name: "Campo B" });
      const d = day++;
      const player = await world.player();
      const start = slot(d, 20);
      const [booking] = await db
        .insert(schema.bookings)
        .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: player.id, structureId: s.id, fieldId: a.id, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
        .returning();
      const call = await gestoreCall(s);
      const body = { date: ymd(d + 1), from_time: "19:00", on_decline: "keep" };
      const requests = () => db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, booking!.id));
      return { s, a, b, d, player, booking: booking!, call, body, requests, move: (extra: Obj = {}) => post("request-move", call.token, { ...body, ...extra }) };
    }

    it("senza prenotazione scelta chiede il giorno; senza on_decline lo chiede al gestore, mai scelto da noi", async () => {
      const x = await scene();
      expect((await x.move()).body).toMatchObject({ ok: false, needs_clarification: true, message: "Prima devo trovare la prenotazione. Di che giorno parli?" });
      await post("find-booking", x.call.token, { date: ymd(x.d), from_time: "20:00" });
      const { on_decline: _o, ...noDecline } = x.body;
      const ask = await post("request-move", x.call.token, noDecline);
      expect(ask.body).toMatchObject({ ok: false, needs_clarification: true, message: "E se il giocatore rifiuta: la prenotazione resta com'è o la annullo?" });
      expect(await x.requests()).toHaveLength(0);
    });

    it("la domanda non invia; confirm con altri dati è una prima chiamata; confirm invia come richiesta del gestore, senza nome né codice", async () => {
      const x = await scene();
      await post("find-booking", x.call.token, { date: ymd(x.d), from_time: "20:00" });
      const q = await x.move();
      expect(q.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(q.body.message).toBe(`Chiedo al giocatore di spostare la prenotazione: Campo A, ${dayWords(x.d)} dalle 20 alle 21:30. Nuovo orario: ${dayWords(x.d + 1)} dalle 19 alle 20:30. Se rifiuta, la prenotazione resta com'è. Confermi?`);
      expect(q.body.message).not.toContain(x.booking.code);
      expect(q.body.message).not.toContain(x.player.name!);
      expect(await x.requests()).toHaveLength(0);
      const other = await x.move({ confirm: true, on_decline: "cancel" });
      expect(other.body.needs_confirmation).toBe(true);
      expect(other.body.message).toContain("la prenotazione viene annullata");
      expect(await x.requests()).toHaveLength(0);
      await x.move();
      const done = await x.move({ confirm: true });
      expect(done.body).toMatchObject({ ok: true });
      expect(done.body.message).toBe(`Ho inviato la richiesta al giocatore. La prenotazione non cambia finché non risponde: appena lo fa, ${brand.agentNameMid} ti avvisa.`);
      const [r] = await x.requests();
      expect(r).toMatchObject({ status: "pending", requestedBy: "gestore", onDecline: "keep" });
      expect(r!.toStartAt.getTime()).toBe(slot(x.d + 1, 19).getTime());
      // una seconda richiesta mentre la prima e' in attesa
      expect((await x.move({ from_time: "19:30" })).body).toMatchObject({ ok: false, message: "Per questa prenotazione c'è già una richiesta di spostamento in attesa di risposta: non ne invio un'altra." });
      const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.request_move"))).filter((a) => (a.payload as { callControlId?: string }).callControlId === x.call.callControlId);
      expect(audit.length).toBe(1);
    });

    it("validazioni: orario passato, non alla mezz'ora, stesso orario, campo non valido; un altro campo si dice nella domanda", async () => {
      const x = await scene();
      await post("find-booking", x.call.token, { date: ymd(x.d), from_time: "20:00" });
      expect((await x.move({ date: "2020-01-01" })).body).toMatchObject({ needs_clarification: true, message: "Quell'orario è già passato. A che giorno e a che ora la spostiamo?" });
      expect((await x.move({ from_time: "19:10" })).body.message).toBe("Le partite iniziano all'ora esatta o alla mezza. A che ora la spostiamo?");
      expect((await x.move({ date: ymd(x.d), from_time: "20:00" })).body.message).toBe("È lo stesso orario di adesso. A che giorno e a che ora la spostiamo?");
      const bad = await x.move({ field_name: "Pista" });
      expect(bad.body.message).toBe("Su quel campo non posso spostarla: serve un campo dello stesso tipo. Puoi scegliere tra: Campo A, Campo B. Quale?");
      const other = await x.move({ field_name: "Campo B" });
      expect(other.body.message).toContain(", su Campo B.");
      const done = await x.move({ field_name: "Campo B", confirm: true });
      expect(done.body.ok).toBe(true);
      expect((await x.requests())[0]!.toFieldId).toBe(x.b.id);
    });

    it("booking.notice senza find-booking: vale la prenotazione dell'avviso", async () => {
      const x = await scene();
      const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "booking.notice", userId: x.s.gestoreId, structureId: x.s.id, bookingId: x.booking.id, payload: { bookingId: x.booking.id } }).returning();
      const call = await callOf({ outboxId: row!.id, kind: "booking.notice" });
      const q = await post("request-move", call.token, x.body);
      expect(q.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(q.body.message).toContain(`Campo A, ${dayWords(x.d)} dalle 20 alle 21:30`);
      expect((await post("request-move", call.token, { ...x.body, confirm: true })).body.ok).toBe(true);
      expect(await x.requests()).toHaveLength(1);
    });

    it("booking.notice dopo un find-booking senza risultati: niente ripiego sull'avviso, BOOKING_NOT_SELECTED", async () => {
      const x = await scene();
      const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "booking.notice", userId: x.s.gestoreId, structureId: x.s.id, bookingId: x.booking.id, payload: { bookingId: x.booking.id } }).returning();
      const call = await callOf({ outboxId: row!.id, kind: "booking.notice" });
      await post("find-booking", call.token, { date: ymd(x.d + 5) });
      const r = await post("request-move", call.token, x.body);
      expect(r.body).toMatchObject({ ok: false, needs_clarification: true, error: "BOOKING_NOT_SELECTED" });
      expect(await x.requests()).toHaveLength(0);
    });
  });

  describe("answer-pending-check", () => {
    async function scene() {
      const s = await world.structure();
      const f = await world.field(s.id, { name: `Arena ${randomUUID().slice(0, 4)}` });
      const d = day++;
      const t = slot(d, 19);
      const p = await world.player({ order: [f.id], radiusKm: 40 });
      await search(p.id, t, await onlyStructures([s.id]));
      const check = (await checkFor(f.id, t))!;
      const call = await gestoreCall(s);
      const statusOf = async () => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id)))[0]!.status;
      return { s, f, d, t, p, check, call, statusOf, body: { date: ymd(d), from_time: "19:00" } };
    }

    it("sì: registra la risposta di un'altra verifica; già risposta: non più in attesa; no: la chiude", async () => {
      const x = await scene();
      expect(await x.statusOf()).toBe("CHECKING");
      // la prima chiamata non scrive: ripete cosa risponde e chiede conferma
      const ask = await post("answer-pending-check", x.call.token, { ...x.body, availability: "available" });
      expect(ask.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(ask.body.message).toMatch(/^Rispondo che calcio a 5 .* dalle 19 alle 20:30 è libero\. Confermi\?$/);
      expect(await x.statusOf()).toBe("CHECKING");
      // altri dati con confirm: di nuovo la domanda
      expect((await post("answer-pending-check", x.call.token, { ...x.body, availability: "available", field_name: "Altro", confirm: true })).body.needs_confirmation).toBe(true);
      expect(await x.statusOf()).toBe("CHECKING");
      await post("answer-pending-check", x.call.token, { ...x.body, availability: "available" });
      const yes = await post("answer-pending-check", x.call.token, { ...x.body, availability: "available", confirm: true });
      expect(yes.body.ok).toBe(true);
      expect(await x.statusOf()).not.toBe("CHECKING");
      const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "voice.tool.answer_pending_check"))).filter((a) => (a.payload as { callControlId?: string }).callControlId === x.call.callControlId);
      expect(audit).toHaveLength(1);
      const again = await post("answer-pending-check", x.call.token, { ...x.body, availability: "available" });
      expect(again.body.ok).toBe(false);
      const y = await scene();
      const noBody = { ...y.body, availability: "unavailable", reason: "closure", note: "lavori" };
      const noAsk = await post("answer-pending-check", y.call.token, noBody);
      expect(noAsk.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(noAsk.body.message).toMatch(/^Rispondo che calcio a 5 .* dalle 19 alle 20:30 non è libero\. Confermi\?$/);
      expect(await y.statusOf()).toBe("CHECKING");
      const no = await post("answer-pending-check", y.call.token, { ...noBody, confirm: true });
      expect(no.body.ok).toBe(true);
      expect(await y.statusOf()).not.toBe("CHECKING");
    });

    it("più verifiche allo stesso orario: chiede quale; nessuna a quell'orario ma altre in attesa: le elenca; nessuna: lo dice", async () => {
      const s = await world.structure();
      const f5 = await world.field(s.id, { name: `Arena ${randomUUID().slice(0, 4)}`, type: 5 });
      const f7 = await world.field(s.id, { name: `Arena ${randomUUID().slice(0, 4)}`, type: 7 });
      const d = day++;
      const t = slot(d, 19);
      await search((await world.player({ order: [f5.id], radiusKm: 40 })).id, t, await onlyStructures([s.id]));
      await search((await world.player({ order: [f7.id], footballType: 7, radiusKm: 40 })).id, t, await onlyStructures([s.id]));
      const call = await gestoreCall(s);
      const which = await post("answer-pending-check", call.token, { date: ymd(d), from_time: "19:00", availability: "available" });
      expect(which.body).toMatchObject({ ok: false, needs_clarification: true });
      expect(which.body.message).toMatch(/^Per .* a quell'orario ho più richieste in attesa: calcio a (5|7), .*; calcio a (5|7), .*\. Dimmi il formato o il campo\.$/);
      const there = await post("answer-pending-check", call.token, { date: ymd(d), from_time: "21:00", availability: "available" });
      expect(there.body.message).toMatch(/^Per quel giorno e quell'orario non ho richieste in attesa\. In attesa ci sono: calcio a \d .* dalle 19 alle 20:30/);
      const empty = await world.structure();
      await world.field(empty.id);
      const call2 = await gestoreCall(empty);
      expect((await post("answer-pending-check", call2.token, { date: ymd(d), from_time: "19:00", availability: "available" })).body).toMatchObject({ ok: false, message: "Non ci sono altre richieste di disponibilità in attesa di una tua risposta." });
    });

    it("due verifiche allo stesso orario, formati diversi: football_type sceglie, la conferma vale per quella; formato senza corrispondenza: le elenca; 422 se non valido", async () => {
      const s = await world.structure();
      const f5 = await world.field(s.id, { name: `Arena ${randomUUID().slice(0, 4)}`, type: 5 });
      const f7 = await world.field(s.id, { name: `Arena ${randomUUID().slice(0, 4)}`, type: 7 });
      const d = day++;
      const t = slot(d, 19);
      await search((await world.player({ order: [f5.id], radiusKm: 40 })).id, t, await onlyStructures([s.id]));
      await search((await world.player({ order: [f7.id], footballType: 7, radiusKm: 40 })).id, t, await onlyStructures([s.id]));
      const checks = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.structureId, s.id));
      const c5 = checks.find((c) => c.footballType === 5)!;
      const c7 = checks.find((c) => c.footballType === 7)!;
      const statusOf = async (id: string) => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, id)))[0]!.status;
      const call = await gestoreCall(s);
      const body = { date: ymd(d), from_time: "19:00", availability: "available" };
      const which = await post("answer-pending-check", call.token, body);
      expect(which.body).toMatchObject({ needs_clarification: true });
      expect(which.body.options).toEqual(expect.arrayContaining([`calcio a 5, ${s.name}`, `calcio a 7, ${s.name}`]));
      expect((await post("answer-pending-check", call.token, { ...body, football_type: 11 })).body.message).toMatch(/^Nessuna richiesta in attesa corrisponde a quel formato o campo\. A quell'orario ci sono: /);
      expect((await post("answer-pending-check", call.token, { ...body, football_type: 6 })).status).toBe(422);
      expect((await post("answer-pending-check", call.token, { ...body, football_type: "boh" })).status).toBe(422);

      const ask = await post("answer-pending-check", call.token, { ...body, football_type: "7" });
      expect(ask.body).toMatchObject({ ok: false, needs_confirmation: true });
      expect(ask.body.message).toMatch(/^Rispondo che calcio a 7 .* è libero\. Confermi\?$/);
      expect(await statusOf(c7.id)).toBe("CHECKING");
      // la conferma con l'altro formato e' un'altra domanda
      expect((await post("answer-pending-check", call.token, { ...body, football_type: 5, confirm: true })).body.needs_confirmation).toBe(true);
      expect(await statusOf(c5.id)).toBe("CHECKING");
      expect((await post("answer-pending-check", call.token, { ...body, football_type: 7 })).body.needs_confirmation).toBe(true);
      const yes = await post("answer-pending-check", call.token, { ...body, football_type: 7, confirm: true });
      expect(yes.body.ok).toBe(true);
      expect(await statusOf(c7.id)).not.toBe("CHECKING");
      expect(await statusOf(c5.id)).toBe("CHECKING");
    });

    it("due verifiche allo stesso orario in strutture diverse dello stesso gestore: field_name sceglie la struttura", async () => {
      const s1 = await world.structure();
      const s2 = await world.structure();
      const n1 = `Alfa ${randomUUID().slice(0, 4)}`;
      const n2 = `Zeta ${randomUUID().slice(0, 4)}`;
      const f1 = await world.field(s1.id, { name: n1 });
      const f2 = await world.field(s2.id, { name: n2 });
      const d = day++;
      const t = slot(d, 19);
      await search((await world.player({ order: [f1.id], radiusKm: 40 })).id, t, await onlyStructures([s1.id]));
      await search((await world.player({ order: [f2.id], radiusKm: 40 })).id, t, await onlyStructures([s2.id]));
      const c2 = (await checkFor(f2.id, t))!;
      const c1 = (await checkFor(f1.id, t))!;
      const call = await callOf({ structureIds: [s1.id, s2.id], userId: s1.gestoreId });
      const body = { date: ymd(d), from_time: "19:00", availability: "available" };
      const which = await post("answer-pending-check", call.token, body);
      expect(which.body).toMatchObject({ needs_clarification: true });
      expect(which.body.options).toEqual(expect.arrayContaining([`calcio a 5, ${s1.name}`, `calcio a 5, ${s2.name}`]));
      expect((await post("answer-pending-check", call.token, { ...body, field_name: "Inesistente" })).body.message).toMatch(/^Nessuna richiesta in attesa corrisponde/);
      const ask = await post("answer-pending-check", call.token, { ...body, field_name: n2 });
      expect(ask.body).toMatchObject({ ok: false, needs_confirmation: true });
      const statusOf = async (id: string) => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, id)))[0]!.status;
      expect(await statusOf(c2.id)).toBe("CHECKING");
      expect((await post("answer-pending-check", call.token, { ...body, field_name: n2, confirm: true })).body.ok).toBe(true);
      expect(await statusOf(c2.id)).not.toBe("CHECKING");
      expect(await statusOf(c1.id)).toBe("CHECKING");
    });

    it("la verifica della chiamata: sameAsCall, nulla registrato", async () => {
      const x = await scene();
      const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "check.fallback_call", userId: x.s.gestoreId, structureId: x.s.id, payload: { checkId: x.check.id } }).returning();
      const call = await callOf({ outboxId: row!.id, kind: "check.fallback_call" });
      const r = await post("answer-pending-check", call.token, { ...x.body, availability: "available" });
      expect(r.body).toMatchObject({ ok: false, message: "È la richiesta di questa chiamata: dimmi pure se il campo è libero." });
      expect(await x.statusOf()).toBe("CHECKING");
    });

    it("parametri non validi: 422", async () => {
      const x = await scene();
      expect((await post("answer-pending-check", x.call.token, { ...x.body, availability: "boh" })).status).toBe(422);
      expect((await post("answer-pending-check", x.call.token, { date: "domani", from_time: "19:00", availability: "available" })).status).toBe(422);
      expect((await post("answer-pending-check", x.call.token, { ...x.body, availability: "unavailable", busy_from: "19:00" })).status).toBe(422);
    });
  });

  it("chiamata del giocatore: 409 su release-events, structure-notice, request-move e answer-pending-check; senza struttura 403", async () => {
    const s = await world.structure();
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "move.fallback_call", userId: s.gestoreId, structureId: s.id, payload: { requestId: randomUUID(), recipientRole: "player" } }).returning();
    const call = await callOf({ outboxId: row!.id, kind: "move.fallback_call" });
    const bodies: Record<string, Record<string, unknown>> = {
      "release-events": { date: "2037-06-05" },
      "structure-notice": { action: "add", text: "luci spente" },
      "request-move": { date: "2037-06-05", from_time: "20:00" },
      "answer-pending-check": { date: "2037-06-05", from_time: "20:00", availability: "available" },
    };
    for (const [tool, body] of Object.entries(bodies)) {
      const r = await post(tool, call.token, body);
      expect(r.status, tool).toBe(409);
      expect(r.body).toMatchObject({ ok: false, error: "NOT_A_GESTORE_CALL" });
      const none = await callOf({});
      expect((await post(tool, none.token, body)).status, tool).toBe(403);
    }
  });
});
