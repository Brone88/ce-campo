/**
 * Chiusura di tutta la struttura (Trello #82, D39): tutti i campi in una transazione, il motivo arriva al giocatore,
 * riapertura per intervallo, anteprima, idempotenza.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requestMove, setDomainConfig, closeStructure, dayRange, eventFlags, getCalendar, groupRuns, previewClosure, recordExternalEvent, reopenClosure, updateExternalEvent } from "../../src/domain";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { World, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, migrateOnce, optionState, outbox, plus, resetConfig, schema, search, slot } from "./helpers";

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
    const r = await closeStructure({ structureId: x.s.id, ranges: [dayOf(3), dayOf(4)], note: "Ferie", actor: gestoreActor(x.s.gestoreId) });
    off();
    expect(r).toEqual({ status: "applied", conflictBookingIds: [] });
    for (const f of [x.f1, x.f2]) {
      expect(await stateAt(x.s, f.id, 3)).toBe("CLOSED");
      expect(await stateAt(x.s, f.id, 4)).toBe("CLOSED");
      expect((await events(f.id)).map((e) => [e.kind, e.note])).toEqual([["closed", "Ferie"], ["closed", "Ferie"]]);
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
    const r = await closeStructure({ structureId: x.s.id, ranges: [dayOf(5)], note: "  Ferie  ", actor: gestoreActor(x.s.gestoreId) });
    expect(r.conflictBookingIds).toEqual([b1.b.id]);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b1.b.id)))[0]).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore" });
    expect(await conflictOf(b1.b.id)).toMatchObject({ reasonCode: "closure", details: "Ferie" });
    const out = await outbox({ kind: "player.conflict", userId: b1.p.id, bookingId: b1.b.id });
    expect(out).toHaveLength(1);
    expect(out[0]!.payload).toMatchObject({ reason: "closure", details: "Ferie", stage: "cancelled" });

    const b2 = await bookedOn(x, 6);
    await closeStructure({ structureId: x.s.id, ranges: [dayOf(6)], actor: gestoreActor(x.s.gestoreId) });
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
    await closeStructure({ structureId: x.s.id, ranges: [dayOf(7)], actor: gestoreActor(x.s.gestoreId) });
    expect((await optionState(sr.id, x.f2.id))?.state).toBe("unavailable");
  });

  it("idempotenza: la stessa chiave non rifà nulla", async () => {
    const x = await twoFields();
    const key = `c-${randomUUID()}`;
    const input = { structureId: x.s.id, ranges: [dayOf(8)], actor: gestoreActor(x.s.gestoreId), idempotencyKey: key };
    expect((await closeStructure(input)).status).toBe("applied");
    expect((await closeStructure(input)).status).toBe("duplicate");
    expect(await events(x.f1.id)).toHaveLength(1);
  });

  it("validazione: sovrapposti, troppi, troppo lunga, vuoti, fuori struttura", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const a = dayOf(9);
    expect(await closeStructure({ structureId: x.s.id, ranges: [a, { from: plus(a.from, 60), to: plus(a.to, 60) }], actor })).toEqual({ status: "rejected", reason: "invalid_interval" });
    expect(await closeStructure({ structureId: x.s.id, ranges: [{ from: a.to, to: a.from }], actor })).toEqual({ status: "rejected", reason: "invalid_interval" });
    expect(await closeStructure({ structureId: x.s.id, ranges: [], actor })).toEqual({ status: "rejected", reason: "invalid_interval" });
    const many = Array.from({ length: 32 }, (_, i) => ({ from: plus(a.from, i * 1440), to: plus(a.to, i * 1440) }));
    expect(await closeStructure({ structureId: x.s.id, ranges: many, actor })).toEqual({ status: "rejected", reason: "invalid_interval" });
    expect(await closeStructure({ structureId: x.s.id, ranges: [a, { from: plus(a.from, 63 * 1440), to: plus(a.to, 63 * 1440) }], actor })).toEqual({ status: "rejected", reason: "invalid_interval" });
    const other = await twoFields();
    expect(await closeStructure({ structureId: x.s.id, ranges: [a], actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "rejected", reason: "forbidden" });
    expect(await events(x.f1.id)).toHaveLength(0);
  });
});

describe("previewClosure", () => {
  it("elenca le prenotazioni di tutti i campi nell'intervallo, senza nomi di giocatori", async () => {
    const x = await twoFields();
    const b = await bookedOn(x, 10);
    const r = await previewClosure({ structureId: x.s.id, ranges: [dayOf(10)], actor: gestoreActor(x.s.gestoreId) });
    expect(r.status).toBe("applied");
    expect(r.bookings).toEqual([{ id: b.b.id, code: b.b.code, fieldName: x.f1.name, startAt: b.start, endAt: plus(b.start, 90) }]);
    expect((await previewClosure({ structureId: x.s.id, ranges: [dayOf(11)], actor: gestoreActor(x.s.gestoreId) })).bookings).toEqual([]);
    // sola lettura
    expect(await events(x.f1.id)).toHaveLength(0);
    const other = await twoFields();
    expect(await previewClosure({ structureId: x.s.id, ranges: [dayOf(10)], actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "rejected", reason: "forbidden" });
  });
});

describe("reopenClosure", () => {
  it("libera tutti i campi, anche gli eventi per campo con lo stesso intervallo; non restituisce le prenotazioni", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const b = await bookedOn(x, 12);
    const r = dayOf(12);
    await closeStructure({ structureId: x.s.id, ranges: [r], actor });
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: r.from, to: r.to, kind: "closed", actor });
    expect(await reopenClosure({ structureId: x.s.id, from: r.from, to: r.to, actor })).toEqual({ status: "applied" });
    for (const f of [x.f1, x.f2]) {
      expect((await events(f.id)).every((e) => e.releasedAt)).toBe(true);
      expect(await stateAt(x.s, f.id, 12)).not.toBe("CLOSED");
    }
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, b.b.id)))[0]!.status).toBe("CANCELLED");
    expect(await auditOf(x.s.id, "structure.closure.released")).toHaveLength(1);
    // niente righe `external.booking.released` per evento
    for (const e of await events(x.f1.id)) expect(await auditOf(e.id, "external.booking.released")).toHaveLength(0);
    // già riaperta: non c'è più nulla
    expect(await reopenClosure({ structureId: x.s.id, from: r.from, to: r.to, actor })).toEqual({ status: "rejected", reason: "not_found" });
  });

  it("un evento modificato a un altro intervallo resta chiuso", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const r = dayOf(14);
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: r.from, to: r.to, kind: "closed", actor });
    await closeStructure({ structureId: x.s.id, ranges: [r], actor });
    const moved = await updateExternalEvent({ eventId: ev.eventId!, from: plus(r.from, 1440), to: plus(r.to, 1440), kind: "closed", actor });
    expect(moved.status).toBe("applied");
    expect(await reopenClosure({ structureId: x.s.id, from: r.from, to: r.to, actor })).toEqual({ status: "applied" });
    const active = (await events(x.f1.id)).filter((e) => !e.releasedAt);
    expect(active.map((e) => e.id)).toEqual([moved.eventId]);
  });

  it("non vale per un'altra struttura", async () => {
    const x = await twoFields();
    const other = await twoFields();
    const r = dayOf(16);
    await closeStructure({ structureId: x.s.id, ranges: [r], actor: gestoreActor(x.s.gestoreId) });
    expect(await reopenClosure({ structureId: x.s.id, from: r.from, to: r.to, actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "rejected", reason: "forbidden" });
    expect(await reopenClosure({ structureId: other.s.id, from: r.from, to: r.to, actor: gestoreActor(other.s.gestoreId) })).toEqual({ status: "rejected", reason: "not_found" });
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
    await closeStructure({ structureId: x.s.id, ranges: [whole, hours], actor });
    // un solo campo chiuso nello stesso intervallo: non è di tutta la struttura
    const single = { from: slot(23, 15), to: slot(23, 17) };
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: single.from, to: single.to, kind: "closed", actor });
    const evs = await events(x.f1.id);
    const flags = await eventFlags(x.s.id, evs);
    const at = (r: { from: Date }) => flags.get(evs.find((e) => e.startAt.getTime() === r.from.getTime())!.id);
    expect(at(whole)).toEqual({ structureWide: true, wholeDay: true });
    expect(at(hours)).toEqual({ structureWide: true, wholeDay: false });
    expect(at(single)).toEqual({ structureWide: false, wholeDay: false });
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
      const ra = await requestMove({ bookingId: a.b.id, startAt: startA, fieldId: x.f2.id, actor });
      const rb = await requestMove({ bookingId: bB.id, startAt: startB, fieldId: x.f1.id, actor });
      expect(ra.status).toBe("requested");
      expect(rb.status).toBe("requested");

      const r = await closeStructure({ structureId: x.s.id, ranges: [dayOf(26), dayOf(27)], actor });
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
    expect(await closeStructure({ structureId: s.id, ranges: [dayOf(5)], actor })).toEqual({ status: "rejected", reason: "no_fields" });
  });
});
