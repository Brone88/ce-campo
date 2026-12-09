/**
 * Chiusura di tutta la struttura (Trello #82, D39): tutti i campi in una transazione, il motivo arriva al giocatore,
 * riapertura per intervallo, anteprima, idempotenza.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeStructure, requestMove, setDomainConfig, dayRange, eventFlags, getCalendar, groupRuns, previewClosure, recordExternalEvent, reopenClosure, updateExternalEvent } from "../../src/domain";
import { getSearch } from "../../src/domain/search";
import { agentForms } from "@cecampo/shared";
import { renderNotification } from "../../src/channels/templates";
import { pushBodyOf } from "../../src/channels/dispatcher";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { World, answer, auditOf, bookingOfSearch, closeDb, closeSeen, db, delegate, gestoreActor, migrateOnce, optionState, outbox, plus, resetConfig, schema, search, slot } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
  resetConfig();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const ymdOf = (day: number) => `2037-06-${String(1 + day).padStart(2, "0")}`;
const STRUCT_TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
const dayOf = (day: number) => dayRange(ymdOf(day), STRUCT_TIMES)!;

async function twoFields() {
  const s = await w.structure();
  const f1 = await w.field(s.id);
  const f2 = await w.field(s.id);
  return { s, f1, f2 };
}
const events = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
const stateAt = async (s: { id: string }, fieldId: string, day: number, hour = 20) => {
  const v = await getCalendar(s.id, fieldId, slot(day, hour), plus(slot(day, hour), 90));
  return v.slots.find((x) => x.startAt.getTime() === slot(day, hour).getTime())?.state;
};
const conflictOf = async (bookingId: string) => (await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, bookingId)))[0]!;

/** Una prenotazione automatica sul primo campo; i campi della ricerca sono solo quelli di questa struttura. */
async function bookedOn(x: { s: { id: string; gestoreId: string }; f1: { id: string } }, day: number) {
  const start = slot(day, 20);
  await delegate(x.s as never, x.f1.id, start);
  const p = await w.player({ order: [x.f1.id], auto: true, radiusKm: 48 });
  const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
  const sr = await search(p.id, start, { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
  const b = (await bookingOfSearch(sr.id))!;
  expect(b.fieldId).toBe(x.f1.id);
  return { p, sr, b, start };
}

describe("closeStructure", () => {
  it("più giorni: tutti i campi CLOSED, una calendar.updated per campo, una riga di registro", async () => {
    const x = await twoFields();
    const seen: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => seen.push(e));
    const r = await closeSeen({ structureId: x.s.id, ranges: [dayOf(3), dayOf(4)], note: "Ferie", actor: gestoreActor(x.s.gestoreId) });
    off();
    expect(r).toEqual({ status: "applied", conflictBookingIds: [] });
    for (const f of [x.f1, x.f2]) {
      expect(await stateAt(x.s, f.id, 3)).toBe("CLOSED");
      expect(await stateAt(x.s, f.id, 4)).toBe("CLOSED");
      // giorni interi consecutivi: un solo evento per campo, dall'apertura del primo alla chiusura dell'ultimo
      expect((await events(f.id)).map((e) => [e.kind, e.note, e.startAt.getTime(), e.endAt.getTime()])).toEqual([["closed", "Ferie", dayOf(3).from.getTime(), dayOf(4).to.getTime()]]);
    }
    const cal = seen.filter((e) => e.type === "calendar.updated" && (e as { structureId: string }).structureId === x.s.id);
    expect(cal.map((e) => (e as { fieldId: string }).fieldId).sort()).toEqual([x.f1.id, x.f2.id].sort());
    const rows = await auditOf(x.s.id, "structure.closure.recorded");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ channel: "pwa", structureId: x.s.id, kind: "closed", note: "Ferie", conflicts: [] });
    expect((rows[0]!.payload as { fieldIds: string[] }).fieldIds.sort()).toEqual([x.f1.id, x.f2.id].sort());
  });

  it("prenotazione annullata: il motivo del giocatore è la nota, senza nota è «Chiusura»", async () => {
    const x = await twoFields();
    const b1 = await bookedOn(x, 5);
    const r = await closeSeen({ structureId: x.s.id, ranges: [dayOf(5)], note: "  Ferie  ", actor: gestoreActor(x.s.gestoreId) });
    expect(r.conflictBookingIds).toEqual([b1.b.id]);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b1.b.id)))[0]).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore" });
    expect(await conflictOf(b1.b.id)).toMatchObject({ reasonCode: "closure", details: "Ferie" });
    const out = await outbox({ kind: "player.conflict", userId: b1.p.id, bookingId: b1.b.id });
    expect(out).toHaveLength(1);
    expect(out[0]!.payload).toMatchObject({ reason: "closure", details: "Ferie", stage: "cancelled" });

    const b2 = await bookedOn(x, 6);
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(6)], actor: gestoreActor(x.s.gestoreId) });
    expect((await conflictOf(b2.b.id)).details).toBeNull();
    const out2 = await outbox({ kind: "player.conflict", userId: b2.p.id, bookingId: b2.b.id });
    expect(out2[0]!.payload).toMatchObject({ reason: "closure", details: null });
  });

  it("una ricerca attiva perde l'opzione sul campo chiuso", async () => {
    const x = await twoFields();
    const start = slot(7, 20);
    // slot da verificare (non delegato): l'opzione resta in attesa
    const p = await w.player({ order: [x.f2.id], auto: false, radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const sr = await search(p.id, start, { mode: "manual", orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
    expect((await optionState(sr.id, x.f2.id))?.state).toBe("pending");
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(7)], actor: gestoreActor(x.s.gestoreId) });
    expect((await optionState(sr.id, x.f2.id))?.state).toBe("unavailable");
  });

  it("idempotenza: la stessa chiave non rifà nulla", async () => {
    const x = await twoFields();
    const key = `c-${randomUUID()}`;
    const input = { structureId: x.s.id, ranges: [dayOf(8)], actor: gestoreActor(x.s.gestoreId), idempotencyKey: key };
    expect((await closeSeen(input)).status).toBe("applied");
    expect((await closeSeen(input)).status).toBe("duplicate");
    expect(await events(x.f1.id)).toHaveLength(1);
  });

  it("validazione: da < a, vuoti, fuori struttura; nessun limite di numero o di durata", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const a = dayOf(9);
    expect(await closeSeen({ structureId: x.s.id, ranges: [{ from: a.to, to: a.from }], actor })).toEqual({ status: "rejected", reason: "invalid_interval" });
    expect(await closeSeen({ structureId: x.s.id, ranges: [], actor })).toEqual({ status: "rejected", reason: "invalid_interval" });
    const other = await twoFields();
    expect(await closeSeen({ structureId: x.s.id, ranges: [a], actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "rejected", reason: "forbidden" });
    expect(await events(x.f1.id)).toHaveLength(0);
    // 40 fasce non contigue su 120 giorni: accettate, una per fascia
    const many = Array.from({ length: 40 }, (_, i) => ({ from: plus(a.from, 20 + i * 3 * 1440), to: plus(a.from, 20 + i * 3 * 1440 + 60) }));
    const r = await closeSeen({ structureId: x.s.id, ranges: many, actor });
    expect(r.status).toBe("applied");
    expect(await events(x.f1.id)).toHaveLength(40);
  });

  it("sovrapposti o contigui si fondono invece di essere rifiutati; giorni interi consecutivi diventano una serie", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const a = dayOf(30);
    const r = await closeSeen({
      structureId: x.s.id,
      ranges: [a, { from: plus(a.from, 60), to: plus(a.to, 60) }, dayOf(33), dayOf(34)],
      actor,
    });
    expect(r.status).toBe("applied");
    const evs = (await events(x.f1.id)).sort((p, q) => p.startAt.getTime() - q.startAt.getTime());
    expect(evs.map((e) => [e.startAt.getTime(), e.endAt.getTime()])).toEqual([
      [a.from.getTime(), a.to.getTime()],
      [dayOf(33).from.getTime(), dayOf(34).to.getTime()],
    ]);
  });

  it("unione: la parte già chiusa tiene il suo evento e la sua nota; si crea solo il resto; tutto già chiuso = duplicate", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const d = dayOf(36);
    const part = { from: slot(36, 15), to: slot(36, 17) };
    await closeSeen({ structureId: x.s.id, ranges: [part], note: "Lavori", actor });
    const r = await closeSeen({ structureId: x.s.id, ranges: [d], note: "Ferie", actor });
    expect(r.status).toBe("applied");
    for (const f of [x.f1, x.f2]) {
      const evs = (await events(f.id)).filter((e) => !e.releasedAt).sort((p, q) => p.startAt.getTime() - q.startAt.getTime());
      expect(evs.map((e) => [e.startAt.getTime(), e.endAt.getTime(), e.note])).toEqual([
        [d.from.getTime(), part.from.getTime(), "Ferie"],
        [part.from.getTime(), part.to.getTime(), "Lavori"],
        [part.to.getTime(), d.to.getTime(), "Ferie"],
      ]);
    }
    // solo un campo già chiuso: l'altro riceve l'evento intero
    const y = await twoFields();
    const ya = gestoreActor(y.s.gestoreId);
    await recordExternalEvent({ structureId: y.s.id, fieldId: y.f1.id, from: dayOf(37).from, to: dayOf(37).to, kind: "closed", note: "Solo uno", actor: ya });
    await closeSeen({ structureId: y.s.id, ranges: [dayOf(37)], note: "Tutti", actor: ya });
    expect((await events(y.f1.id)).map((e) => e.note)).toEqual(["Solo uno"]);
    expect((await events(y.f2.id)).map((e) => e.note)).toEqual(["Tutti"]);
    expect((await closeSeen({ structureId: y.s.id, ranges: [dayOf(37)], actor: ya })).status).toBe("duplicate");
    expect(await auditOf(y.s.id, "structure.closure.recorded")).toHaveLength(1);
  });
});

describe("previewClosure", () => {
  it("elenca le prenotazioni di tutti i campi nell'intervallo, senza nomi di giocatori", async () => {
    const x = await twoFields();
    const b = await bookedOn(x, 10);
    const r = await previewClosure({ structureId: x.s.id, ranges: [dayOf(10)], actor: gestoreActor(x.s.gestoreId) });
    expect(r.status).toBe("applied");
    expect(r.bookings).toEqual([{ id: b.b.id, fieldId: x.f1.id, code: b.b.code, fieldName: x.f1.name, startAt: b.start, endAt: plus(b.start, 90) }]);
    expect((await previewClosure({ structureId: x.s.id, ranges: [dayOf(11)], actor: gestoreActor(x.s.gestoreId) })).bookings).toEqual([]);
    // sola lettura
    expect(await events(x.f1.id)).toHaveLength(0);
    const other = await twoFields();
    expect(await previewClosure({ structureId: x.s.id, ranges: [dayOf(10)], actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "rejected", reason: "forbidden" });
  });
});

describe("chiusura di un campo solo (#118)", () => {
  it("anteprima e chiusura: solo le prenotazioni di quel campo, gli altri campi intatti, scope field, audit con fieldId e fieldName", async () => {
    const x = await twoFields();
    const b1 = await bookedOn(x, 12);
    // una prenotazione anche sul secondo campo, stesso giorno
    const start2 = slot(12, 17);
    await delegate(x.s as never, x.f2.id, start2);
    const p2 = await w.player({ order: [x.f2.id], auto: true, radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const sr2 = await search(p2.id, start2, { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
    const b2 = (await bookingOfSearch(sr2.id))!;
    expect(b2.fieldId).toBe(x.f2.id);
    const actor = gestoreActor(x.s.gestoreId);
    const all = await previewClosure({ structureId: x.s.id, ranges: [dayOf(12)], actor });
    expect(all.bookings!.map((b) => b.id).sort()).toEqual([b1.b.id, b2.id].sort());
    const prev = await previewClosure({ structureId: x.s.id, ranges: [dayOf(12)], fieldId: x.f2.id, actor });
    expect(prev.bookings!.map((b) => b.id)).toEqual([b2.id]);
    const seen: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => seen.push(e));
    const r = await closeStructure({ structureId: x.s.id, ranges: [dayOf(12)], fieldId: x.f2.id, previewToken: prev.previewToken, note: "Manutenzione", actor });
    off();
    expect(r).toMatchObject({ status: "applied", conflictBookingIds: [b2.id] });
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b2.id)))[0]!.status).toBe("CANCELLED");
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b1.b.id)))[0]!.status).toBe("BOOKED");
    expect(await events(x.f1.id)).toHaveLength(0);
    expect((await events(x.f2.id)).map((e) => e.kind)).toEqual(["closed"]);
    expect(await stateAt(x.s, x.f2.id, 12)).toBe("CLOSED");
    expect(await stateAt(x.s, x.f1.id, 12, 14)).not.toBe("CLOSED");
    expect(seen.filter((e) => e.type === "calendar.updated" && (e as { structureId: string }).structureId === x.s.id).map((e) => (e as { fieldId: string }).fieldId).filter((f, i, a) => a.indexOf(f) === i)).toEqual([x.f2.id]);
    const rows = await auditOf(x.s.id, "structure.closure.recorded");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ fieldIds: [x.f2.id], fieldId: x.f2.id, fieldName: x.f2.name, note: "Manutenzione" });
    // al giocatore: il campo e' chiuso (scope field)
    const flags = await eventFlags(x.s.id, (await events(x.f2.id)).map((e) => ({ id: e.id, kind: e.kind, startAt: e.startAt, endAt: e.endAt })));
    expect([...flags.values()][0]!.structureWide).toBe(false);
  });

  it("player.option_lost: la chiusura di un campo solo porta scope «field» e il motivo", async () => {
    const s1 = await w.structure();
    const f1 = await w.field(s1.id);
    const s = await w.structure();
    const f = await w.field(s.id);
    await w.field(s.id); // un secondo campo attivo: la chiusura di `f` non e' di tutta la struttura
    const start = slot(62, 20);
    const p = await w.player({ order: [f1.id, f.id], radiusKm: 48 });
    const others = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id).filter((id) => id !== s1.id && id !== s.id);
    const sr = await search(p.id, start, { orderedStructureIds: [s1.id, s.id], excludedStructureIds: others });
    await answer(s, f.id, start, "yes", { fieldId: f.id });
    expect((await optionState(sr.id, f.id))?.state).toBe("available");
    expect(await closeSeen({ structureId: s.id, ranges: [dayOf(62)], fieldId: f.id, note: "Lavori", actor: gestoreActor(s.gestoreId) })).toMatchObject({ status: "applied" });
    const rows = await outbox({ kind: "player.option_lost", userId: p.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ searchId: sr.id, fieldId: f.id, reason: "closed", scope: "field", closedNote: "Lavori" });
  });

  it("un campo disattivato: not_found, in anteprima e in chiusura", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, x.f2.id));
    expect(await previewClosure({ structureId: x.s.id, ranges: [dayOf(63)], fieldId: x.f2.id, actor })).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(await closeStructure({ structureId: x.s.id, ranges: [dayOf(63)], fieldId: x.f2.id, actor })).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(await events(x.f2.id)).toHaveLength(0);
  });

  it("il previewToken e' legato alle prenotazioni del campo: il codice di un altro campo, o dell'intera struttura, e' rifiutato", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const b1 = await bookedOn(x, 64);
    const start2 = slot(64, 17);
    await delegate(x.s as never, x.f2.id, start2);
    const p2 = await w.player({ order: [x.f2.id], auto: true, radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const sr2 = await search(p2.id, start2, { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
    const b2 = (await bookingOfSearch(sr2.id))!;
    const prevA = await previewClosure({ structureId: x.s.id, ranges: [dayOf(64)], fieldId: x.f1.id, actor });
    const prevAll = await previewClosure({ structureId: x.s.id, ranges: [dayOf(64)], actor });
    const reasonOf = async (input: Parameters<typeof closeStructure>[0]) => ((await closeStructure(input)) as { status: string; reason?: string });
    // codice del campo A usato per il campo B, o per tutta la struttura
    expect(await reasonOf({ structureId: x.s.id, ranges: [dayOf(64)], fieldId: x.f2.id, previewToken: prevA.previewToken, actor })).toMatchObject({ status: "rejected", reason: "preview_changed" });
    expect(await reasonOf({ structureId: x.s.id, ranges: [dayOf(64)], previewToken: prevA.previewToken, actor })).toMatchObject({ status: "rejected", reason: "preview_changed" });
    // codice dell'intera struttura usato per un campo; senza codice
    expect(await reasonOf({ structureId: x.s.id, ranges: [dayOf(64)], fieldId: x.f1.id, previewToken: prevAll.previewToken, actor })).toMatchObject({ status: "rejected", reason: "preview_changed" });
    expect(await reasonOf({ structureId: x.s.id, ranges: [dayOf(64)], fieldId: x.f1.id, actor })).toMatchObject({ status: "rejected", reason: "preview_required" });
    expect(await events(x.f1.id)).toHaveLength(0);
    expect(await events(x.f2.id)).toHaveLength(0);
    expect((await db.select().from(schema.bookings).where(inArray(schema.bookings.id, [b1.b.id, b2.id]))).map((b) => b.status)).toEqual(["BOOKED", "BOOKED"]);
  });
});

describe("reopenClosure", () => {
  it("libera tutti i campi, anche gli eventi per campo con lo stesso intervallo; non restituisce le prenotazioni", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const b = await bookedOn(x, 12);
    const r = dayOf(12);
    await closeSeen({ structureId: x.s.id, ranges: [r], actor });
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: r.from, to: r.to, kind: "closed", actor });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [r], actor })).toEqual({ status: "applied" });
    for (const f of [x.f1, x.f2]) {
      expect((await events(f.id)).every((e) => e.releasedAt)).toBe(true);
      expect(await stateAt(x.s, f.id, 12)).not.toBe("CLOSED");
    }
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.b.id)))[0]!.status).toBe("CANCELLED");
    expect(await auditOf(x.s.id, "structure.closure.released")).toHaveLength(1);
    // niente righe `external.booking.released` per evento
    for (const e of await events(x.f1.id)) expect(await auditOf(e.id, "external.booking.released")).toHaveLength(0);
    // già riaperta: non c'è più nulla
    expect(await reopenClosure({ structureId: x.s.id, ranges: [r], actor })).toEqual({ status: "duplicate" });
  });

  it("riaprire il giorno di mezzo di tre lascia due eventi per campo con la stessa nota", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(40), dayOf(41), dayOf(42)], note: "Ferie", actor });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [dayOf(41)], actor })).toEqual({ status: "applied" });
    for (const f of [x.f1, x.f2]) {
      const active = (await events(f.id)).filter((e) => !e.releasedAt).sort((p, q) => p.startAt.getTime() - q.startAt.getTime());
      expect(active.map((e) => [e.startAt.getTime(), e.endAt.getTime(), e.note, e.source])).toEqual([
        [dayOf(40).from.getTime(), dayOf(40).to.getTime(), "Ferie", "gestore"],
        [dayOf(42).from.getTime(), dayOf(42).to.getTime(), "Ferie", "gestore"],
      ]);
      expect(await stateAt(x.s, f.id, 40)).toBe("CLOSED");
      expect(await stateAt(x.s, f.id, 41)).not.toBe("CLOSED");
      expect(await stateAt(x.s, f.id, 42)).toBe("CLOSED");
    }
    const rows = await auditOf(x.s.id, "structure.closure.released");
    expect(rows).toHaveLength(1);
    expect((rows[0]!.payload as { ranges: unknown[] }).ranges).toHaveLength(1);
  });

  it("una chiusura di un solo campo si riapre per intervallo e lascia il resto; senza chiusure è duplicate", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const d = dayOf(44);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: d.from, to: d.to, kind: "closed", note: "Lavori", actor });
    const mid = { from: slot(44, 17), to: slot(44, 19) };
    expect(await reopenClosure({ structureId: x.s.id, ranges: [mid], actor })).toEqual({ status: "applied" });
    const active = (await events(x.f1.id)).filter((e) => !e.releasedAt).sort((p, q) => p.startAt.getTime() - q.startAt.getTime());
    expect(active.map((e) => [e.startAt.getTime(), e.endAt.getTime(), e.note])).toEqual([
      [d.from.getTime(), mid.from.getTime(), "Lavori"],
      [mid.to.getTime(), d.to.getTime(), "Lavori"],
    ]);
    expect(await reopenClosure({ structureId: x.s.id, ranges: [dayOf(46)], actor })).toEqual({ status: "duplicate" });
    // un'occupazione non è una chiusura
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: dayOf(47).from, to: dayOf(47).to, kind: "busy", actor });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [dayOf(47)], actor })).toEqual({ status: "duplicate" });
  });

  it("un evento modificato a un altro intervallo resta chiuso", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const r = dayOf(14);
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: r.from, to: r.to, kind: "closed", actor });
    await closeSeen({ structureId: x.s.id, ranges: [r], actor });
    const moved = await updateExternalEvent({ eventId: ev.eventId!, from: plus(r.from, 1440), to: plus(r.to, 1440), kind: "closed", actor });
    expect(moved.status).toBe("applied");
    expect(await reopenClosure({ structureId: x.s.id, ranges: [r], actor })).toEqual({ status: "applied" });
    const active = (await events(x.f1.id)).filter((e) => !e.releasedAt);
    expect(active.map((e) => e.id)).toEqual([moved.eventId]);
  });

  it("non vale per un'altra struttura", async () => {
    const x = await twoFields();
    const other = await twoFields();
    const r = dayOf(16);
    await closeSeen({ structureId: x.s.id, ranges: [r], actor: gestoreActor(x.s.gestoreId) });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [r], actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "rejected", reason: "forbidden" });
    expect(await reopenClosure({ structureId: other.s.id, ranges: [r], actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "duplicate" });
  });
});

describe("la nota di un evento «chiuso» di un campo è il motivo del giocatore", () => {
  it("recordExternalEvent e updateExternalEvent: details = nota; per un'occupazione resta vuoto", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const b = await bookedOn(x, 18);
    const r = dayOf(18);
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: r.from, to: r.to, kind: "closed", note: "Lavori al campo", actor });
    expect(ev.conflictBookingIds).toEqual([b.b.id]);
    expect((await conflictOf(b.b.id)).details).toBe("Lavori al campo");

    const c = await bookedOn(x, 19);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: dayOf(19).from, to: dayOf(19).to, kind: "busy", note: "Stefano", actor });
    expect((await conflictOf(c.b.id)).details).toBeNull();

    const d = await bookedOn(x, 20);
    const base = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: plus(dayOf(20).from, -60 * 24), to: plus(dayOf(20).from, -60 * 24 + 90), kind: "closed", actor });
    const up = await updateExternalEvent({ eventId: base.eventId!, from: dayOf(20).from, to: dayOf(20).to, kind: "closed", note: "Torneo", actor });
    expect(up.conflictBookingIds).toEqual([d.b.id]);
    expect((await conflictOf(d.b.id)).details).toBe("Torneo");
  });
});

describe("eventFlags e groupRuns", () => {
  it("structureWide solo se ogni campo attivo ha lo stesso evento chiuso; wholeDay per il giorno intero", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const whole = dayOf(21);
    const hours = { from: slot(22, 15), to: slot(22, 17) };
    await closeSeen({ structureId: x.s.id, ranges: [whole, hours], actor });
    // un solo campo chiuso nello stesso intervallo: non è di tutta la struttura
    const single = { from: slot(23, 15), to: slot(23, 17) };
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: single.from, to: single.to, kind: "closed", actor });
    const evs = await events(x.f1.id);
    const flags = await eventFlags(x.s.id, evs);
    const at = (r: { from: Date }) => flags.get(evs.find((e) => e.startAt.getTime() === r.from.getTime())!.id);
    expect(at(whole)).toEqual({ structureWide: true, wholeDay: true });
    expect(at(hours)).toEqual({ structureWide: true, wholeDay: false });
    expect(at(single)).toEqual({ structureWide: false, wholeDay: false });
    // piu giorni interi: wholeDay anche per un evento di piu giorni
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(28), dayOf(29)], actor });
    const multi = (await events(x.f1.id)).find((e) => e.startAt.getTime() === dayOf(28).from.getTime())!;
    expect((await eventFlags(x.s.id, [multi])).get(multi.id)).toEqual({ structureWide: true, wholeDay: true });
    // giorni interi consecutivi = una serie
    const runs = groupRuns([dayOf(24), dayOf(25), dayOf(27), hours], STRUCT_TIMES);
    expect(runs.map((r) => [r.from.getTime(), r.to.getTime(), r.wholeDay])).toEqual([
      [dayOf(24).from.getTime(), dayOf(25).to.getTime(), true],
      [dayOf(27).from.getTime(), dayOf(27).to.getTime(), true],
      [hours.from.getTime(), hours.to.getTime(), false],
    ].sort((a, b) => (a[0] as number) - (b[0] as number)));
  });
});

describe("richieste di spostamento delle prenotazioni annullate", () => {
  it("si chiudono in silenzio, qualunque sia l'ordine dei campi: il giocatore riceve solo l'annullamento", async () => {
    setDomainConfig({ moveRequests: true });
    try {
      const x = await twoFields();
      const actor = gestoreActor(x.s.gestoreId);
      // due prenotazioni, una per campo, ognuna con una richiesta di spostamento verso l'altro campo: un ordine vale l'altro
      const startA = slot(26, 20);
      const startB = slot(27, 20);
      const a = await bookedOn(x, 26);
      await delegate(x.s as never, x.f2.id, startB);
      const pb = await w.player({ order: [x.f2.id], auto: true, radiusKm: 48 });
      const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
      const srB = await search(pb.id, startB, { orderedStructureIds: [x.s.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id) });
      const bB = (await bookingOfSearch(srB.id))!;
      expect(bB.fieldId).toBe(x.f2.id);
      const ra = await requestMove({ bookingId: a.b.id, startAt: startA, fieldId: x.f2.id, oldSlot: { outcome: "open" }, actor });
      const rb = await requestMove({ bookingId: bB.id, startAt: startB, fieldId: x.f1.id, oldSlot: { outcome: "open" }, actor });
      expect(ra.status).toBe("requested");
      expect(rb.status).toBe("requested");

      const r = await closeSeen({ structureId: x.s.id, ranges: [dayOf(26), dayOf(27)], actor });
      expect(r.conflictBookingIds?.sort()).toEqual([a.b.id, bB.id].sort());
      const reqs = await db.select().from(schema.changeRequests).where(inArray(schema.changeRequests.bookingId, [a.b.id, bB.id]));
      expect(reqs.map((q) => [q.status, q.declineReason])).toEqual([["cancelled", "booking_cancelled_by_structure"], ["cancelled", "booking_cancelled_by_structure"]]);
      expect(await outbox({ kind: "player.move_result", userId: a.p.id })).toHaveLength(0);
      expect(await outbox({ kind: "player.move_result", userId: pb.id })).toHaveLength(0);
      expect(await outbox({ kind: "player.conflict", userId: a.p.id })).toHaveLength(1);
      expect(await outbox({ kind: "player.conflict", userId: pb.id })).toHaveLength(1);
    } finally {
      setDomainConfig({ moveRequests: false });
    }
  });
});

describe("previewClosure senza campi attivi", () => {
  it("no_fields, come closeStructure", async () => {
    const s = await w.structure();
    const actor = gestoreActor(s.gestoreId);
    expect(await previewClosure({ structureId: s.id, ranges: [dayOf(5)], actor })).toEqual({ status: "rejected", reason: "no_fields" });
    expect(await closeSeen({ structureId: s.id, ranges: [dayOf(5)], actor })).toEqual({ status: "rejected", reason: "no_fields" });
  });
});

describe("giocatori: «Chiuso» e motivo", () => {
  /** Ricerca manuale con una gamba pending per campo; una seconda struttura la tiene attiva quando la prima chiude. */
  async function pendingSearch(x: { s: { id: string }; f1: { id: string }; f2: { id: string } }, day: number, fields: string[]) {
    const start = slot(day, 20);
    const other = await w.structure();
    const of = await w.field(other.id);
    const p = await w.player({ order: [...fields, of.id], auto: false, radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const sr = await search(p.id, start, { mode: "manual", orderedStructureIds: [x.s.id, other.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id && id !== other.id) });
    return { p, sr, start, sid: x.s.id };
  }
  const optOf = async (a: { sr: { id: string }; sid: string }) => (await getSearch(a.sr.id))!.options.find((o) => o.structureId === a.sid)!;
  const closedRow = (x: { s: { id: string } }, fieldId: string, start: Date, source: string, note: string | null) =>
    db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId, startAt: start, endAt: plus(start, 90), kind: "closed", source, note });

  it("chiusura del gestore con nota: outcome closed e closedReason; senza nota il motivo è null; dopo la riapertura torna in attesa", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const a = await pendingSearch(x, 50, [x.f1.id, x.f2.id]);
    expect(await optOf(a)).toMatchObject({ outcome: null, closedReason: null });
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(50)], note: "Ferie", actor });
    expect(await optOf(a)).toMatchObject({ state: "unavailable", outcome: "closed", closedReason: "Ferie" });
    await reopenClosure({ structureId: x.s.id, ranges: [dayOf(50)], actor });
    expect(await optOf(a)).toMatchObject({ state: "pending", outcome: null, closedReason: null });

    const b = await pendingSearch(x, 51, [x.f1.id, x.f2.id]);
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(51)], actor });
    expect(await optOf(b)).toMatchObject({ outcome: "closed", closedReason: null });
  });

  it("la nota di conflict_report non è un motivo (quella di check_no sì, Trello #106, ma mai il codice); due note diverse = nessun motivo; la nota del gestore sì", async () => {
    const x = await twoFields();
    const mk = async (day: number, rows: Array<[string, string, string | null]>) => {
      const a = await pendingSearch(x, day, [x.f1.id, x.f2.id]);
      for (const [fieldKey, source, note] of rows) await closedRow(x, fieldKey === "f1" ? x.f1.id : x.f2.id, a.start, source, note);
      await db.update(schema.searchOptions).set({ state: "unavailable" }).where(eq(schema.searchOptions.searchId, a.sr.id));
      return optOf(a);
    };
    expect(await mk(52, [["f1", "check_no", "Torneo"], ["f2", "check_no", "Torneo"]])).toMatchObject({ outcome: "closed", closedReason: "Torneo" });
    expect(await mk(56 + 40, [["f1", "check_no", "closure"], ["f2", "check_no", "closure"]])).toMatchObject({ outcome: "closed", closedReason: null });
    expect(await mk(57 + 40, [["f1", "conflict_report", "Torneo"], ["f2", "conflict_report", "Torneo"]])).toMatchObject({ outcome: "closed", closedReason: null });
    expect(await mk(53, [["f1", "conflict_report", "Torneo"], ["f2", "gestore", "Ferie"]])).toMatchObject({ outcome: "closed", closedReason: "Ferie" });
    expect(await mk(54, [["f1", "gestore", "Ferie"], ["f2", "gestore", "Lavori"]])).toMatchObject({ outcome: "closed", closedReason: null });
    expect(await mk(55, [["f1", "gestore", "Ferie"], ["f2", "gestore", "Ferie"]])).toMatchObject({ outcome: "closed", closedReason: "Ferie" });
  });

  it("gambe parziali (una sola chiusa) non sono chiuse; declined e lost non diventano chiuse", async () => {
    const x = await twoFields();
    const a = await pendingSearch(x, 56, [x.f1.id, x.f2.id]);
    await closedRow(x, x.f1.id, a.start, "gestore", "Ferie");
    await db.update(schema.searchOptions).set({ state: "unavailable" }).where(eq(schema.searchOptions.searchId, a.sr.id));
    expect(await optOf(a)).toMatchObject({ state: "unavailable", outcome: null, closedReason: null });
    // l'altra gamba chiusa: ora e' chiusa; ma se il giocatore ha rifiutato resta «declined»
    await closedRow(x, x.f2.id, a.start, "gestore", "Ferie");
    await db.update(schema.searchOptions).set({ declinedAt: new Date() }).where(eq(schema.searchOptions.searchId, a.sr.id));
    expect(await optOf(a)).toMatchObject({ state: "declined", outcome: null, closedReason: null });
    // persa ad altri (`lost`): vince su «chiuso»
    const b = await pendingSearch(x, 57, [x.f1.id, x.f2.id]);
    await closedRow(x, x.f1.id, b.start, "gestore", "Ferie");
    await closedRow(x, x.f2.id, b.start, "gestore", "Ferie");
    await db.update(schema.searchOptions).set({ state: "unavailable" }).where(eq(schema.searchOptions.searchId, b.sr.id));
    await db.update(schema.searchOptions).set({ state: "lost" }).where(and(eq(schema.searchOptions.searchId, b.sr.id), eq(schema.searchOptions.fieldId, x.f1.id)));
    expect(await optOf(b)).toMatchObject({ state: "lost", outcome: null, closedReason: null });
  });

  it("player.option_lost per una chiusura: reason closed e closedNote solo se la nota è del gestore", async () => {
    // come in agent-context: la struttura che risponde «sì» e' la seconda della lista, l'opzione resta «available» (nessun rank migliore da attendere)
    const mk = async (day: number) => {
      const s1 = await w.structure();
      const f1 = await w.field(s1.id);
      const s = await w.structure();
      const f = await w.field(s.id);
      const start = slot(day, 20);
      const p = await w.player({ order: [f1.id, f.id], radiusKm: 48 });
      const sr = await search(p.id, start, { orderedStructureIds: [s1.id, s.id], excludedStructureIds: (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id).filter((id) => id !== s1.id && id !== s.id) });
      await answer(s, f.id, start, "yes");
      expect((await optionState(sr.id, f.id))?.state).toBe("available");
      return { s, f, p, sr };
    };
    const x = await mk(58);
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(58)], note: "Ferie", actor: gestoreActor(x.s.gestoreId) });
    const rows = await outbox({ kind: "player.option_lost", userId: x.p.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ searchId: x.sr.id, fieldId: x.f.id, reason: "closed", closedNote: "Ferie" });
    // dall'outbox vera: luogo e orario stanno nel payload, il push dice «Chiuso · Ferie · struttura · campo»
    expect(rows[0]!.payload).toMatchObject({ scope: "structure", structureName: expect.any(String), fieldName: expect.any(String), startAt: expect.any(String), endAt: expect.any(String) });
    const payload = rows[0]!.payload as Record<string, unknown>;
    const brand = { ...agentForms("Gaia"), agentGender: "f" as const, serviceName: "Campo Test", companyName: "X", tagline: "t", poweredBy: "" };
    const rendered = renderNotification("player.option_lost", payload, brand);
    expect(rendered.text.split("\n")[1]).toBe("Chiuso · Ferie");
    expect(rendered.text.split("\n")[0]).toContain(String(payload.fieldName));
    expect(pushBodyOf("player.option_lost", rendered, payload)).toBe(`Chiuso · Ferie · ${payload.structureName} · ${payload.fieldName}`);
    // chiusura senza nota: reason closed, nessuna nota
    const z = await mk(60);
    await closeSeen({ structureId: z.s.id, ranges: [dayOf(60)], actor: gestoreActor(z.s.gestoreId) });
    const rowsZ = await outbox({ kind: "player.option_lost", userId: z.p.id });
    expect(rowsZ[0]!.payload).toMatchObject({ reason: "closed" });
    expect(rowsZ[0]!.payload).not.toHaveProperty("closedNote");
    // un'occupazione normale non porta il motivo
    const y = await mk(59);
    await recordExternalEvent({ structureId: y.s.id, fieldId: y.f.id, from: dayOf(59).from, to: dayOf(59).to, kind: "busy", note: "Stefano", actor: gestoreActor(y.s.gestoreId) });
    // chiusura di un solo campo: scope field
    const q = await mk(61);
    await recordExternalEvent({ structureId: q.s.id, fieldId: q.f.id, from: dayOf(61).from, to: dayOf(61).to, kind: "closed", note: "Lavori", actor: gestoreActor(q.s.gestoreId) });
    expect((await outbox({ kind: "player.option_lost", userId: q.p.id }))[0]!.payload).toMatchObject({ reason: "closed", scope: "field", closedNote: "Lavori" });
    const rows2 = await outbox({ kind: "player.option_lost", userId: y.p.id });
    expect(rows2[0]!.payload).not.toHaveProperty("reason");
    expect(rows2[0]!.payload).not.toHaveProperty("closedNote");
  });
});

describe("invariante degli eventi chiusi: serie di giorni interi o fascia in un solo giorno", () => {
  const live = async (fieldId: string) =>
    (await events(fieldId)).filter((e) => !e.releasedAt).sort((p, q) => p.startAt.getTime() - q.startAt.getTime()).map((e) => [e.startAt.getTime(), e.endAt.getTime()]);

  it("riapertura di una fascia dell'ultimo giorno: serie intera + fasce, mai un evento di piu giorni che non e' intero", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(70), dayOf(71), dayOf(72)], note: "Ferie", actor });
    const mid = { from: slot(72, 20), to: plus(slot(72, 20), 90) };
    expect(await reopenClosure({ structureId: x.s.id, ranges: [mid], actor })).toEqual({ status: "applied" });
    for (const f of [x.f1, x.f2]) {
      expect(await live(f.id)).toEqual([
        [dayOf(70).from.getTime(), dayOf(71).to.getTime()],
        [dayOf(72).from.getTime(), mid.from.getTime()],
        [mid.to.getTime(), dayOf(72).to.getTime()],
      ]);
      const evs = (await events(f.id)).filter((e) => !e.releasedAt);
      const flags = await eventFlags(x.s.id, evs);
      expect(evs.map((e) => [e.startAt.getTime(), flags.get(e.id)!.wholeDay]).sort()).toEqual([[dayOf(70).from.getTime(), true], [dayOf(72).from.getTime(), false], [mid.to.getTime(), false]].sort());
    }
  });

  it("unione: la fascia di un campo dentro tre giorni spezza il resto in giorni interi e fasce", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const band = { from: slot(74, 18), to: slot(74, 19, 30) };
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: band.from, to: band.to, kind: "closed", note: "Solo B", actor });
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(73), dayOf(74), dayOf(75)], note: "Ferie", actor });
    expect(await live(x.f1.id)).toEqual([[dayOf(73).from.getTime(), dayOf(75).to.getTime()]]);
    expect(await live(x.f2.id)).toEqual([
      [dayOf(73).from.getTime(), dayOf(73).to.getTime()],
      [dayOf(74).from.getTime(), band.from.getTime()],
      [band.from.getTime(), band.to.getTime()],
      [band.to.getTime(), dayOf(74).to.getTime()],
      [dayOf(75).from.getTime(), dayOf(75).to.getTime()],
    ]);
    // la serie di A e' di tutta la struttura: B la copre in orario di gioco anche se a pezzi
    const evA = (await events(x.f1.id)).filter((e) => !e.releasedAt);
    expect((await eventFlags(x.s.id, evA)).get(evA[0]!.id)).toEqual({ structureWide: true, wholeDay: true });
  });

  it("structureWide guarda l'orario di gioco: Lun, Mar, Mer separati coprono Lun-Mer; con un buco no", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: dayOf(80).from, to: dayOf(82).to, kind: "closed", actor });
    for (const d of [80, 81, 82]) await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: dayOf(d).from, to: dayOf(d).to, kind: "closed", actor });
    const evA = (await events(x.f1.id)).filter((e) => !e.releasedAt);
    expect((await eventFlags(x.s.id, evA)).get(evA[0]!.id)).toEqual({ structureWide: true, wholeDay: true });
    // asimmetrico: il secondo campo ha Lun e Mer ma non Mar
    const y = await twoFields();
    const ya = gestoreActor(y.s.gestoreId);
    await recordExternalEvent({ structureId: y.s.id, fieldId: y.f1.id, from: dayOf(80).from, to: dayOf(82).to, kind: "closed", actor: ya });
    for (const d of [80, 82]) await recordExternalEvent({ structureId: y.s.id, fieldId: y.f2.id, from: dayOf(d).from, to: dayOf(d).to, kind: "closed", actor: ya });
    const evY = (await events(y.f1.id)).filter((e) => !e.releasedAt);
    expect((await eventFlags(y.s.id, evY)).get(evY[0]!.id)).toMatchObject({ structureWide: false });
  });

  it("settimana del cambio dell'ora (25 ottobre 2037, giorno di 25 ore): chiusura e riapertura parziale restano serie intere", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const d = (n: number) => dayRange(`2037-10-${n}`, STRUCT_TIMES)!;
    await closeSeen({ structureId: x.s.id, ranges: [d(24), d(25), d(26), d(27)], note: "Ferie", actor });
    expect(await live(x.f1.id)).toEqual([[d(24).from.getTime(), d(27).to.getTime()]]);
    expect(await reopenClosure({ structureId: x.s.id, ranges: [d(25)], actor })).toEqual({ status: "applied" });
    expect(await live(x.f1.id)).toEqual([[d(24).from.getTime(), d(24).to.getTime()], [d(26).from.getTime(), d(27).to.getTime()]]);
    const band = { from: plus(d(26).from, 60), to: plus(d(26).from, 150) };
    expect(await reopenClosure({ structureId: x.s.id, ranges: [band], actor })).toEqual({ status: "applied" });
    expect(await live(x.f2.id)).toEqual([
      [d(24).from.getTime(), d(24).to.getTime()],
      [d(26).from.getTime(), band.from.getTime()],
      [band.to.getTime(), d(26).to.getTime()],
      [d(27).from.getTime(), d(27).to.getTime()],
    ]);
  });

  it("riapertura con uno slot aperto: resta chiuso sotto il resto chiuso, rientra «Aperto» con `open` quando la sua fascia si riapre (Trello #103)", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const start = slot(77, 20);
    await delegate(x.s as never, x.f1.id, start);
    expect(await stateAt(x.s, x.f1.id, 77)).toBe("VERIFIED_FREE");
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(77)], actor });
    expect(await stateAt(x.s, x.f1.id, 77)).toBe("CLOSED");
    await reopenClosure({ structureId: x.s.id, ranges: [{ from: slot(77, 14), to: slot(77, 17) }], actor, open: true });
    expect(await stateAt(x.s, x.f1.id, 77)).toBe("CLOSED");
    await reopenClosure({ structureId: x.s.id, ranges: [{ from: start, to: plus(start, 90) }], actor, open: true });
    expect(await stateAt(x.s, x.f1.id, 77)).toBe("VERIFIED_FREE");
  });

  it("riapertura con opzioni di una ricerca sotto il resto chiuso: restano non disponibili e «Chiuso»; sotto la parte riaperta tornano in attesa", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const other = await w.structure();
    const of = await w.field(other.id);
    const p = await w.player({ order: [x.f1.id, x.f2.id, of.id], auto: false, radiusKm: 48 });
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const start = slot(78, 20);
    const sr = await search(p.id, start, { mode: "manual", orderedStructureIds: [x.s.id, other.id], excludedStructureIds: everyone.filter((id) => id !== x.s.id && id !== other.id) });
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(78)], note: "Ferie", actor });
    const opt = async () => (await getSearch(sr.id))!.options.find((o) => o.structureId === x.s.id)!;
    await reopenClosure({ structureId: x.s.id, ranges: [{ from: slot(78, 14), to: slot(78, 17) }], actor });
    expect(await opt()).toMatchObject({ state: "unavailable", outcome: "closed", closedReason: "Ferie" });
    await reopenClosure({ structureId: x.s.id, ranges: [{ from: start, to: plus(start, 90) }], actor });
    expect(await opt()).toMatchObject({ state: "pending", outcome: null });
  });

  it("riapertura con una data in una serie: nessun evento vuoto o di mezzanotte, ogni evento ha inizio prima della fine", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    await closeSeen({ structureId: x.s.id, ranges: [dayOf(85), dayOf(86), dayOf(87)], actor });
    await reopenClosure({ structureId: x.s.id, ranges: [{ from: slot(87, 20), to: plus(slot(87, 20), 90) }], actor });
    const evs = (await events(x.f1.id)).filter((e) => !e.releasedAt);
    for (const e of evs) expect(e.startAt.getTime()).toBeLessThan(e.endAt.getTime());
    expect(evs.every((e) => e.startAt.getTime() >= dayOf(85).from.getTime())).toBe(true);
  });
});
