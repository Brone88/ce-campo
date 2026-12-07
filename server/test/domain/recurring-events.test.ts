/**
 * Trello #112: ricorrenze di occupazione esterna e di chiusura (`previewRecurringEvents` / `createRecurringEvents`),
 * rilascio di una serie (`removeExternalEvent` / `reopenClosure` con `series: "from"`) e righe delle azioni recenti.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRecurringEvents, dayRange, previewOpenSlots, previewRecurringEvents, removeExternalEvent, reopenClosure, updateExternalEvent, type RecurringEventsSpec, type RecurringPreview } from "../../src/domain";
import { OPEN_CANCEL_DETAILS } from "../../src/domain/conflict";
import { recurrenceDays } from "../../src/domain/recurrence";
import { CHAT_SIDE_CHANNELS, formatForChat, recentActions } from "../../src/channels/recent-actions";
import { World, closeDb, db, gestoreActor, insertBooking, answer, migrateOnce, optionState, outbox, search, plus, resetConfig, schema, slot } from "./helpers";

const worlds: World[] = [];
let w = new World();
beforeAll(async () => {
  await migrateOnce();
});
beforeEach(() => {
  resetConfig();
  w = new World();
  worlds.push(w);
});
afterAll(async () => {
  for (const x of worlds) await x.cleanup();
  await closeDb();
});

const TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
// giugno 2037: sabati 6, 13, 20, 27
const SAT = { weekdays: [6], fromTime: "18:00", toTime: "22:30", periodFrom: "2037-06-01", periodTo: "2037-06-20" };
const setup = async (nFields = 1) => {
  const s = await w.structure();
  const fs = [];
  for (let i = 0; i < nFields; i++) fs.push(await w.field(s.id));
  return { s, f: fs[0]!, fs, actor: gestoreActor(s.gestoreId) };
};
const busySpec = (fieldId: string, over: Partial<RecurringEventsSpec> = {}): RecurringEventsSpec => ({ kind: "busy", fieldId, ...SAT, ...over });
const prev = async (sid: string, spec: RecurringEventsSpec, o: Parameters<typeof previewRecurringEvents>[2] = {}) => {
  const p = await previewRecurringEvents(sid, spec, o);
  if ("error" in p) throw new Error(p.error);
  return p as RecurringPreview;
};
const eventsOf = (fieldIds: string[]) => db.select().from(schema.externalEvents).where(inArray(schema.externalEvents.fieldId, fieldIds));
const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
const conflictOf = async (bookingId: string) => (await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, bookingId)))[0]!;
const auditsOf = (structureId: string, type: string) =>
  db
    .select()
    .from(schema.eventsAudit)
    .where(and(eq(schema.eventsAudit.entityId, structureId), eq(schema.eventsAudit.type, type)));
const hold = (fieldId: string, structureId: string, from: Date, to: Date) =>
  db.insert(schema.externalEvents).values({ structureId, fieldId, startAt: from, endAt: to, kind: "busy", source: "move_hold" });

describe("espansione condivisa", () => {
  it("giorni della settimana, finestra locale in UTC, eccezioni e limite di 400 giorni", () => {
    const days = recurrenceDays({ ...SAT, exceptions: ["2037-06-13"] }, "Europe/Rome");
    if ("error" in days) throw new Error(days.error);
    expect(days.map((d) => d.date)).toEqual(["2037-06-06", "2037-06-13", "2037-06-20"]);
    expect(days.map((d) => d.exception)).toEqual([false, true, false]);
    expect(days[0]!.start.getTime()).toBe(slot(5, 18).getTime());
    expect(days[0]!.end.getTime()).toBe(slot(5, 22, 30).getTime());
    expect(recurrenceDays({ ...SAT, periodTo: "2038-07-07" }, "Europe/Rome")).toEqual({ error: "period_too_long" });
  });

  it("la ricorrenza di apertura scrive la fascia intera ogni sabato (tratti da mezz'ora)", async () => {
    const x = await setup();
    const p = await previewOpenSlots(x.s.id, { kind: "recurring", fieldId: x.f.id, ...SAT, exceptions: ["2037-06-13"] });
    if ("error" in p) throw new Error(p.error);
    expect(p.slots.filter((s) => s.status === "included").map((s) => s.startAt.getTime())).toEqual([slot(5, 18), slot(19, 18)].map((d) => d.getTime()));
    expect(p.slots.filter((s) => s.reason === "exception")).toHaveLength(1); // un tratto per il sabato escluso
    expect(p.included).toBe(18); // 2 sabati x 4 h 30 min
  });
});

describe("anteprima", () => {
  it("conteggi per giorno x campo: eccezione, passata, gia' occupata, spostamento in corso, prenotata", async () => {
    const x = await setup(2);
    const [f1, f2] = x.fs as [typeof x.f, typeof x.f];
    const spec: RecurringEventsSpec = { kind: "closed", scope: "structure", fieldId: f1.id, weekdays: [6], fromTime: "18:00", toTime: "22:30", periodFrom: "2037-06-01", periodTo: "2037-06-27", exceptions: ["2037-06-13"] };
    // 6 = passata (adesso: 6 giugno ore 19), 13 = eccezione, 20: f1 gia' occupato e f2 prenotato, 27: f1 trattenuto da uno spostamento
    const now = slot(5, 19);
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: f1.id, startAt: slot(19, 19), endAt: slot(19, 20), kind: "busy", source: "gestore" });
    const b = await insertBooking(w, x.s, f2.id, slot(19, 21));
    await hold(f1.id, x.s.id, slot(26, 18), slot(26, 20));
    const p = await prev(x.s.id, spec, { now });
    expect(p).toMatchObject({ days: 4, total: 8, included: 1, skipped: { exception: 2, past: 2, taken: 1, held: 1, booked: 1 } });
    expect(p.bookings).toEqual([{ id: b.id, code: b.code, fieldName: f2.name, startAt: b.startAt.toISOString(), endAt: b.endAt.toISOString() }]);
    expect(p.previewToken).toMatch(/^[0-9a-f]{64}$/);
    // con overwrite la prenotazione non e' piu saltata (resta il codice)
    const o = await prev(x.s.id, spec, { now, overwrite: true });
    expect(o).toMatchObject({ included: 2, skipped: { booked: 0 }, previewToken: p.previewToken });
  });

  it("senza prenotazioni niente codice; period_too_long e orario invertito sono errori", async () => {
    const x = await setup();
    expect((await prev(x.s.id, busySpec(x.f.id))).previewToken).toBeUndefined();
    expect(await previewRecurringEvents(x.s.id, busySpec(x.f.id, { periodTo: "2038-07-07" }))).toEqual({ error: "period_too_long" });
    expect(await previewRecurringEvents(x.s.id, busySpec(x.f.id, { fromTime: "22:00", toTime: "18:00" }))).toEqual({ error: "invalid_interval" });
    expect(await previewRecurringEvents(x.s.id, busySpec(randomUUID()))).toEqual({ error: "field_not_in_structure" });
  });
});

describe("creazione", () => {
  it("occupazione: la finestra esatta di ogni sabato, stesso seriesId, nota, una riga di registro", async () => {
    const x = await setup();
    const r = await createRecurringEvents(x.s.id, busySpec(x.f.id, { note: "  Scuola calcio  " }), x.actor);
    expect(r.status).toBe("applied");
    if (r.status !== "applied") return;
    expect(r.created).toBe(3);
    const rows = (await eventsOf([x.f.id])).sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    expect(rows.map((e) => [e.startAt.getTime(), e.endAt.getTime()])).toEqual([5, 12, 19].map((d) => [slot(d, 18).getTime(), slot(d, 22, 30).getTime()]));
    for (const e of rows) expect(e).toMatchObject({ seriesId: r.seriesId, kind: "busy", source: "gestore", note: "Scuola calcio", releasedAt: null });
    const audits = (await auditsOf(x.s.id, "external.series.recorded")).filter((a) => (a.payload as { seriesId?: string }).seriesId === r.seriesId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.payload).toMatchObject({ seriesId: r.seriesId, kind: "busy", scope: "field", fieldId: x.f.id, included: 3, days: 3, cancelledBookingIds: [], rule: { weekdays: [6], fromTime: "18:00", toTime: "22:30" } });
    // nessuna riga per occorrenza
    expect(await db.select().from(schema.eventsAudit).where(inArray(schema.eventsAudit.entityId, rows.map((e) => e.id)))).toHaveLength(0);
  });

  it("chiusura di un campo e di tutta la struttura: fascia ridotta all'orario di apertura, motivo come nota, scope", async () => {
    const x = await setup(2);
    const [f1, f2] = x.fs as [typeof x.f, typeof x.f];
    const one = await createRecurringEvents(x.s.id, { kind: "closed", fieldId: f1.id, weekdays: [6], fromTime: "12:00", toTime: "16:00", periodFrom: "2037-06-06", periodTo: "2037-06-06", note: "Ferie" }, x.actor);
    expect(one).toMatchObject({ status: "applied", created: 1 });
    const closedOne = await eventsOf([f1.id]);
    expect(closedOne).toHaveLength(1);
    expect(closedOne[0]).toMatchObject({ kind: "closed", note: "Ferie" });
    expect(closedOne[0]!.startAt.getTime()).toBe(slot(5, 14).getTime());
    expect(closedOne[0]!.endAt.getTime()).toBe(slot(5, 16).getTime());
    expect(await eventsOf([f2.id])).toHaveLength(0);

    const all = await createRecurringEvents(x.s.id, { kind: "closed", scope: "structure", fieldId: f1.id, ...SAT, periodFrom: "2037-06-13" }, x.actor);
    expect(all).toMatchObject({ status: "applied", created: 4 }); // 13 e 20 su due campi
    const rows = (await eventsOf([f1.id, f2.id])).filter((e) => (all.status === "applied" ? e.seriesId === all.seriesId : false));
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((e) => e.fieldId))).toEqual(new Set([f1.id, f2.id]));
    expect((await auditsOf(x.s.id, "external.series.recorded")).some((a) => (a.payload as { scope?: string }).scope === "structure")).toBe(true);
  });

  it("niente da impostare: tutte eccezioni o gia' occupato; la chiave non si consuma", async () => {
    const x = await setup();
    const key = `k-${randomUUID()}`;
    const r = await createRecurringEvents(x.s.id, busySpec(x.f.id, { exceptions: ["2037-06-06", "2037-06-13", "2037-06-20"] }), x.actor, { idempotencyKey: key });
    expect(r).toMatchObject({ status: "rejected", reason: "nothing_to_set" });
    expect(await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key))).toHaveLength(0);
    expect(await createRecurringEvents(x.s.id, busySpec(x.f.id, { periodTo: "2038-07-07" }), x.actor)).toEqual({ status: "rejected", reason: "period_too_long" });
    expect(await createRecurringEvents(x.s.id, busySpec(x.f.id), gestoreActor((await setup()).s.gestoreId))).toEqual({ status: "rejected", reason: "forbidden" });
  });

  it("idempotenza: stessa chiave e stesso contenuto = stessa serie, altro contenuto = key_reused", async () => {
    const x = await setup();
    const key = `k-${randomUUID()}`;
    const a = await createRecurringEvents(x.s.id, busySpec(x.f.id), x.actor, { idempotencyKey: key });
    const b = await createRecurringEvents(x.s.id, busySpec(x.f.id), x.actor, { idempotencyKey: key });
    expect(a.status).toBe("applied");
    expect(b.status).toBe("duplicate");
    if (a.status === "rejected" || b.status === "rejected") throw new Error("rejected");
    expect(b.seriesId).toBe(a.seriesId);
    expect(b.created).toBe(a.created);
    expect(await eventsOf([x.f.id])).toHaveLength(3);
    expect(await createRecurringEvents(x.s.id, busySpec(x.f.id, { note: "altro" }), x.actor, { idempotencyKey: key })).toEqual({ status: "rejected", reason: "key_reused" });
  });
});

describe("prenotazioni sovrapposte", () => {
  it("senza overwrite sono saltate e restano valide", async () => {
    const x = await setup();
    const b = await insertBooking(w, x.s, x.f.id, slot(5, 19));
    const r = await createRecurringEvents(x.s.id, busySpec(x.f.id), x.actor);
    expect(r).toMatchObject({ status: "applied", created: 2, cancelledBookingIds: [] });
    expect(await statusOf(b.id)).toBe("BOOKED");
    expect(r.status === "applied" && r.preview.skipped.booked).toBe(1);
  });

  it("occupazione con overwrite: senza codice preview_required, codice vecchio preview_changed, codice giusto annulla con «Decisione della struttura»", async () => {
    const x = await setup();
    const b = await insertBooking(w, x.s, x.f.id, slot(5, 19));
    const spec = busySpec(x.f.id);
    expect(await createRecurringEvents(x.s.id, spec, x.actor, { overwrite: true })).toEqual({ status: "rejected", reason: "preview_required" });
    expect(await createRecurringEvents(x.s.id, spec, x.actor, { overwrite: true, previewToken: "stale" })).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await statusOf(b.id)).toBe("BOOKED");
    const p = await prev(x.s.id, spec, { overwrite: true });
    // la prenotazione cambia fra anteprima e conferma: il codice non vale piu
    const late = await insertBooking(w, x.s, x.f.id, slot(12, 19));
    expect(await createRecurringEvents(x.s.id, spec, x.actor, { overwrite: true, previewToken: p.previewToken })).toEqual({ status: "rejected", reason: "preview_changed" });
    const p2 = await prev(x.s.id, spec, { overwrite: true });
    const r = await createRecurringEvents(x.s.id, spec, x.actor, { overwrite: true, previewToken: p2.previewToken });
    expect(r.status).toBe("applied");
    if (r.status !== "applied") return;
    expect(r.created).toBe(3);
    expect(new Set(r.cancelledBookingIds)).toEqual(new Set([b.id, late.id]));
    expect(await statusOf(b.id)).toBe("CANCELLED");
    expect(await conflictOf(b.id)).toMatchObject({ reasonCode: "other", details: OPEN_CANCEL_DETAILS });
    const out = await outbox({ kind: "player.conflict", bookingId: b.id });
    expect(out).toHaveLength(1);
    expect(out[0]!.payload).toMatchObject({ reason: "other", details: OPEN_CANCEL_DETAILS });
  });

  it("chiusura con overwrite: il giocatore legge il motivo scritto (o la chiusura) come «Segna chiuso»", async () => {
    const x = await setup(2);
    const [f1, f2] = x.fs as [typeof x.f, typeof x.f];
    const b1 = await insertBooking(w, x.s, f1.id, slot(5, 19));
    const b2 = await insertBooking(w, x.s, f2.id, slot(12, 19));
    const spec: RecurringEventsSpec = { kind: "closed", scope: "structure", fieldId: f1.id, ...SAT, note: "Ferie" };
    const p = await prev(x.s.id, spec, { overwrite: true });
    expect(p.bookings.map((b) => b.id).sort()).toEqual([b1.id, b2.id].sort());
    const r = await createRecurringEvents(x.s.id, spec, x.actor, { overwrite: true, previewToken: p.previewToken });
    expect(r).toMatchObject({ status: "applied", created: 6 });
    expect(await statusOf(b1.id)).toBe("CANCELLED");
    expect(await statusOf(b2.id)).toBe("CANCELLED");
    expect(await conflictOf(b1.id)).toMatchObject({ reasonCode: "closure", details: "Ferie" });
    const s2 = await setup();
    const c = await insertBooking(w, s2.s, s2.f.id, slot(5, 19));
    const spec2: RecurringEventsSpec = { kind: "closed", fieldId: s2.f.id, ...SAT };
    const p2 = await prev(s2.s.id, spec2, { overwrite: true });
    expect((await createRecurringEvents(s2.s.id, spec2, s2.actor, { overwrite: true, previewToken: p2.previewToken })).status).toBe("applied");
    expect(await conflictOf(c.id)).toMatchObject({ reasonCode: "closure", details: null });
  });
});

describe("rilascio della serie", () => {
  const series = async (nFields = 1, over: Partial<RecurringEventsSpec> = {}) => {
    const x = await setup(nFields);
    const spec: RecurringEventsSpec = nFields > 1 ? { kind: "closed", scope: "structure", fieldId: x.f.id, ...SAT, periodTo: "2037-06-27", ...over } : busySpec(x.f.id, { periodTo: "2037-06-27", ...over });
    const r = await createRecurringEvents(x.s.id, spec, x.actor);
    if (r.status !== "applied") throw new Error(r.status === "rejected" ? r.reason : "dup");
    const rows = (await eventsOf(x.fs.map((f) => f.id))).sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || (a.fieldId < b.fieldId ? -1 : 1));
    return { ...x, r, rows };
  };
  const active = async (fieldIds: string[]) => (await eventsOf(fieldIds)).filter((e) => !e.releasedAt).map((e) => e.startAt.getTime());

  it("una sola occorrenza, oppure questa e le successive (le precedenti restano)", async () => {
    const x = await series();
    const second = x.rows[1]!;
    const one = await removeExternalEvent(second.id, x.actor);
    expect(one).toMatchObject({ status: "applied" });
    expect(one.released).toBeUndefined();
    expect(await active([x.f.id])).toHaveLength(3);
    // da questa in poi dalla seconda (gia' liberata): dalla terza
    const third = x.rows[2]!;
    const from = await removeExternalEvent(third.id, x.actor, { series: "from" });
    expect(from).toMatchObject({ status: "applied", released: 2 });
    expect(await active([x.f.id])).toEqual([x.rows[0]!.startAt.getTime()]);
    const audits = (await auditsOf(x.s.id, "external.series.released")).filter((a) => (a.payload as { seriesId?: string }).seriesId === x.r.seriesId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.payload).toMatchObject({ kind: "busy", scope: "field", released: 2, fromStartAt: third.startAt.toISOString() });
  });

  it("da questa in poi su una serie di struttura libera tutti i campi", async () => {
    const x = await series(2);
    const mid = x.rows.find((e) => e.startAt.getTime() === slot(12, 18).getTime())!;
    const res = await removeExternalEvent(mid.id, x.actor, { series: "from" });
    expect(res).toMatchObject({ status: "applied", released: 3 });
    expect(await active(x.fs.map((f) => f.id))).toEqual([slot(5, 18).getTime(), slot(5, 18).getTime()]);
    expect((await removeExternalEvent(mid.id, x.actor, { series: "from" })).status).toBe("duplicate");
  });

  it("series su un evento senza serie libera solo quell'evento", async () => {
    const x = await setup();
    const [ev] = await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.f.id, startAt: slot(40, 18), endAt: slot(40, 20), kind: "busy", source: "gestore" }).returning();
    expect(await removeExternalEvent(ev!.id, x.actor, { series: "from" })).toMatchObject({ status: "applied" });
  });

  it("reopenClosure con series: dalla riapertura in poi, su tutti i campi; il passato della serie resta chiuso", async () => {
    const x = await series(2);
    const res = await reopenClosure({ structureId: x.s.id, ranges: [dayRange("2037-06-13", TIMES)!], actor: x.actor, series: "from", seriesId: x.r.seriesId });
    expect(res).toMatchObject({ status: "applied", released: 3 });
    expect(await active(x.fs.map((f) => f.id))).toEqual([slot(5, 18).getTime(), slot(5, 18).getTime()]);
    // senza series: solo l'occorrenza
    const y = await series(2);
    expect(await reopenClosure({ structureId: y.s.id, ranges: [dayRange("2037-06-13", TIMES)!], actor: y.actor })).toMatchObject({ status: "applied" });
    expect(await active(y.fs.map((f) => f.id))).toHaveLength(6);
  });

  it("la modifica di una occorrenza resta nella serie", async () => {
    const x = await series();
    const ev = x.rows[0]!;
    const up = await updateExternalEvent({ eventId: ev.id, from: plus(ev.startAt, 30), to: ev.endAt, kind: "busy", note: "Torneo", actor: x.actor });
    expect(up.status).toBe("applied");
    const [moved] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, up.eventId!));
    expect(moved).toMatchObject({ seriesId: x.r.seriesId, note: "Torneo" });
  });
});

describe("azioni recenti", () => {
  it("una riga per serie creata e per serie liberata; mai le righe per occorrenza", async () => {
    const x = await setup();
    const r = await createRecurringEvents(x.s.id, busySpec(x.f.id, { weekdays: [6], note: "Scuola calcio" }), x.actor);
    if (r.status !== "applied") throw new Error("not applied");
    let lines = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(lines).toEqual([`${x.f.name} segnato occupato ogni sabato dalle 18:00 alle 22:30, da sabato 6 giugno a sabato 20 giugno (3 occorrenze)`]);
    // una occorrenza liberata da sola: la sua riga c'e', e la serie conta quelle ancora attive
    const rows = (await eventsOf([x.f.id])).sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    await removeExternalEvent(rows[0]!.id, x.actor);
    lines = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(lines).toHaveLength(2);
    expect(lines.some((l) => l.includes("liberato") && l.includes("sabato 6 giugno"))).toBe(true);
    expect(lines).toContain(`${x.f.name} segnato occupato ogni sabato dalle 18:00 alle 22:30, da sabato 13 giugno a sabato 20 giugno (2 occorrenze)`);
    await removeExternalEvent(rows[1]!.id, x.actor, { series: "from" });
    lines = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(lines).toContain(`${x.f.name}: ricorrenza liberata da sabato 13 giugno (2 occorrenze)`);
    // tutta la serie liberata: la riga «segnato occupato» non c'e' piu
    expect(lines.some((l) => l.includes("segnato occupato ogni"))).toBe(false);
  });

  it("chiusura di campo e di struttura, piu' giorni, prenotazioni annullate, serie resa disponibile", async () => {
    const x = await setup(2);
    const [f1] = x.fs as [typeof x.f];
    const b = await insertBooking(w, x.s, f1.id, slot(5, 19));
    const spec: RecurringEventsSpec = { kind: "closed", scope: "structure", fieldId: f1.id, weekdays: [1, 3], fromTime: "18:00", toTime: "22:30", periodFrom: "2037-06-01", periodTo: "2037-06-10" };
    const spec2 = { ...spec, weekdays: [6] };
    const p = await prev(x.s.id, spec2, { overwrite: true });
    const r2 = await createRecurringEvents(x.s.id, spec2, x.actor, { overwrite: true, previewToken: p.previewToken });
    expect(r2.status).toBe("applied");
    const r1 = await createRecurringEvents(x.s.id, spec, x.actor);
    expect(r1.status).toBe("applied");
    const lines = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(lines).toContain("Struttura chiusa ogni lunedì e mercoledì dalle 18:00 alle 22:30, da lunedì 1 giugno a mercoledì 10 giugno (4 occorrenze)");
    expect(lines).toContain("Struttura chiusa ogni sabato dalle 18:00 alle 22:30, sabato 6 giugno (1 occorrenza) (1 prenotazione annullata)");
    expect(await statusOf(b.id)).toBe("CANCELLED");
    // le prenotazioni annullate non si ripetono una per una
    expect(lines.some((l) => l.startsWith("Prenotazione"))).toBe(false);
    const ev = (await eventsOf([f1.id])).find((e) => e.startAt.getTime() === slot(2, 18).getTime())!;
    await removeExternalEvent(ev.id, x.actor, { series: "from" });
    const after = formatForChat(await recentActions({ structureIds: [x.s.id], channels: CHAT_SIDE_CHANNELS }), false);
    expect(after).toContain("Struttura: ricorrenza resa disponibile da mercoledì 3 giugno (3 occorrenze)");
    expect(after).toContain("Struttura chiusa ogni lunedì e mercoledì dalle 18:00 alle 22:30, lunedì 1 giugno (1 occorrenza)");
  });
});

describe("casi limite", () => {
  it("una prenotazione nata fra anteprima e creazione, senza overwrite, e' saltata", async () => {
    const x = await setup();
    const p = await prev(x.s.id, busySpec(x.f.id));
    expect(p.skipped.booked).toBe(0);
    const late = await insertBooking(w, x.s, x.f.id, slot(12, 19));
    const r = await createRecurringEvents(x.s.id, busySpec(x.f.id), x.actor);
    expect(r).toMatchObject({ status: "applied", created: 2, cancelledBookingIds: [] });
    expect(await statusOf(late.id)).toBe("BOOKED");
  });

  it("spostamento in corso con overwrite: l'occorrenza resta saltata, la prenotazione di un'altra no", async () => {
    const x = await setup();
    await hold(x.f.id, x.s.id, slot(5, 19), slot(5, 20));
    const b = await insertBooking(w, x.s, x.f.id, slot(12, 19));
    const p = await prev(x.s.id, busySpec(x.f.id), { overwrite: true });
    expect(p.skipped).toMatchObject({ held: 1, booked: 0 });
    const r = await createRecurringEvents(x.s.id, busySpec(x.f.id), x.actor, { overwrite: true, previewToken: p.previewToken });
    expect(r).toMatchObject({ status: "applied", created: 2, cancelledBookingIds: [b.id] });
    const dates = (await eventsOf([x.f.id])).filter((e) => e.source === "gestore").map((e) => e.startAt.getTime()).sort();
    expect(dates).toEqual([slot(12, 18).getTime(), slot(19, 18).getTime()]);
  });

  it("struttura con esiti diversi per campo: un campo occupato un giorno, l'altro libero", async () => {
    const x = await setup(2);
    const [f1, f2] = x.fs as [typeof x.f, typeof x.f];
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: f1.id, startAt: slot(12, 19), endAt: slot(12, 20), kind: "busy", source: "gestore" });
    const r = await createRecurringEvents(x.s.id, { kind: "closed", scope: "structure", fieldId: f1.id, ...SAT }, x.actor);
    expect(r).toMatchObject({ status: "applied", created: 5, preview: { total: 6, skipped: { taken: 1 } } });
    const mine = (await eventsOf([f1.id, f2.id])).filter((e) => e.kind === "closed");
    expect(mine.filter((e) => e.fieldId === f1.id)).toHaveLength(2);
    expect(mine.filter((e) => e.fieldId === f2.id)).toHaveLength(3);
  });

  it("un giorno con inizio >= fine (salto dell'ora legale) si salta senza rifiutare la regola", async () => {
    const x = await setup();
    // 2037-03-29 e' il salto dell'ora legale (02:00 -> 03:00): 02:30-02:45 locali non esistono
    const p = await prev(x.s.id, { kind: "busy", fieldId: x.f.id, weekdays: [7], fromTime: "02:30", toTime: "02:45", periodFrom: "2037-03-22", periodTo: "2037-04-05" });
    expect(p.total).toBeLessThanOrEqual(p.days);
    expect(p.days).toBe(3);
  });

  it("player.option_lost alla creazione di una chiusura ricorrente", async () => {
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const x = await setup();
    const start = slot(5, 20);
    const p = await w.player({ order: [f1.id, x.f.id], radiusKm: 48 });
    const others = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id).filter((id) => id !== s1.id && id !== x.s.id);
    const sr = await search(p.id, start, { orderedStructureIds: [s1.id, x.s.id], excludedStructureIds: others });
    await answer(x.s, x.f.id, start, "yes", { fieldId: x.f.id });
    expect((await optionState(sr.id, x.f.id))?.state).toBe("available");
    const r = await createRecurringEvents(x.s.id, { kind: "closed", fieldId: x.f.id, ...SAT, note: "Lavori" }, x.actor);
    expect(r.status).toBe("applied");
    const rows = await outbox({ kind: "player.option_lost", userId: p.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ searchId: sr.id, fieldId: x.f.id, reason: "closed", closedNote: "Lavori" });
  });

  it("reopenClosure con series: «da questa in poi» vale solo per la serie indicata; le altre chiusure tengono la loro riga", async () => {
    const x = await setup(2);
    const [f1] = x.fs as [typeof x.f];
    const a = await createRecurringEvents(x.s.id, { kind: "closed", scope: "structure", fieldId: f1.id, ...SAT }, x.actor);
    const b = await createRecurringEvents(x.s.id, { kind: "closed", scope: "structure", fieldId: f1.id, weekdays: [6], fromTime: "15:00", toTime: "16:00", periodFrom: "2037-06-13", periodTo: "2037-06-27" }, x.actor);
    if (a.status !== "applied" || b.status !== "applied") throw new Error("not applied");
    // un evento di chiusura senza serie sullo stesso giorno
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: f1.id, startAt: slot(12, 22), endAt: slot(12, 23), kind: "closed", source: "gestore" });
    const res = await reopenClosure({ structureId: x.s.id, ranges: [dayRange("2037-06-13", TIMES)!], actor: x.actor, series: "from", seriesId: a.seriesId });
    expect(res).toMatchObject({ status: "applied", released: 2 });
    const act = (await eventsOf(x.fs.map((f) => f.id))).filter((e) => !e.releasedAt);
    // la serie `a` dal 13 in poi non c'e' piu; la serie `b` (15:00-16:00) e' stata riaperta solo il 13 (nell'intervallo dato)
    expect(act.filter((e) => e.seriesId === a.seriesId)).toHaveLength(2);
    expect(act.filter((e) => e.seriesId === b.seriesId).map((e) => e.startAt.getTime())).not.toContain(slot(12, 15).getTime());
    expect(act.filter((e) => e.seriesId === b.seriesId)).toHaveLength(4);
    const closed = (await auditsOf(x.s.id, "structure.closure.released")).map((r) => r.payload as { seriesId?: string });
    expect(closed.filter((p) => p.seriesId === a.seriesId)).toHaveLength(1);
    expect(closed.filter((p) => !p.seriesId)).toHaveLength(1);
  });
});

describe("prestazioni", () => {
  it("serie giornaliera di un anno, chiusura di struttura su 3 campi (durata registrata)", async () => {
    const x = await setup(3);
    const spec: RecurringEventsSpec = { kind: "closed", scope: "structure", fieldId: x.f.id, weekdays: [1, 2, 3, 4, 5, 6, 7], fromTime: "14:00", toTime: "23:00", periodFrom: "2037-06-01", periodTo: "2038-05-31" };
    const t0 = Date.now();
    const p = await prev(x.s.id, spec);
    const t1 = Date.now();
    const r = await createRecurringEvents(x.s.id, spec, x.actor);
    const t2 = Date.now();
    console.log(`[bench #112] anteprima ${t1 - t0} ms, creazione ${t2 - t1} ms per ${p.total} occorrenze (${p.days} giorni x 3 campi)`);
    expect(r).toMatchObject({ status: "applied", created: p.total });
  }, 300_000);
});
