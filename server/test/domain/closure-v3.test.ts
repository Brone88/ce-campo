/**
 * Chiusura della struttura, terza versione (Trello #82): divisione dei giorni a tempo costante, invariante anche per i
 * campi singoli, intervalli fuori orario, «già chiusa» e disponibilita' nell'anteprima della ricerca.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeStructure, dayRange, previewClosure, previewSearch, recordExternalEvent, reopenClosure, updateExternalEvent } from "../../src/domain";
import { isWholeDay, mergeRanges, normalizeRanges } from "../../src/domain/closure";
import { World, closeDb, db, gestoreActor, migrateOnce, plus, resetConfig, schema, slot } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
  resetConfig();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
const ymdOf = (day: number) => {
  const d = new Date(Date.UTC(2037, 5, 1 + day));
  return d.toISOString().slice(0, 10);
};
const dayOf = (day: number) => dayRange(ymdOf(day), TIMES)!;
const events = (fieldId: string) => db.select().from(schema.externalEvents).where(and(eq(schema.externalEvents.fieldId, fieldId)));

async function twoFields() {
  const s = await w.structure();
  const f1 = await w.field(s.id);
  const f2 = await w.field(s.id);
  return { s, f1, f2 };
}

describe("splitDays a tempo costante", () => {
  it("un intervallo di cento anni non allineato si normalizza in meno di 50 ms: primo giorno, una serie, ultimo giorno", () => {
    const from = slot(3, 18);
    const to = new Date(from.getTime() + 100 * 365 * 24 * 3_600_000);
    const t0 = performance.now();
    const out = normalizeRanges([{ from, to }], TIMES)!;
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(50);
    // fascia del primo giorno + serie di giorni interi + fascia dell'ultimo giorno
    expect(out).toHaveLength(3);
    expect(out[0]!.from.getTime()).toBe(from.getTime());
    expect(isWholeDay(out[1]!, TIMES)).toBe(true);
    expect(out[1]!.to.getTime()).toBeLessThanOrEqual(to.getTime());
    expect(out[2]!.to.getTime()).toBe(to.getTime());
  });

  it("stessi risultati di prima su casi piccoli: serie intera + fascia, fascia + serie, due giorni parziali", () => {
    // lun-mar interi + mer 14:00-20:00
    const a = mergeRanges([{ from: dayOf(0).from, to: slot(2, 20) }], TIMES);
    expect(a).toHaveLength(2);
    expect(a[0]).toEqual({ from: dayOf(0).from, to: dayOf(1).to });
    expect(a[1]).toEqual({ from: slot(2, 14), to: slot(2, 20) });
    // fascia (mar 18-23) + mer intero
    const b = mergeRanges([{ from: slot(1, 18), to: dayOf(2).to }], TIMES);
    expect(b).toEqual([{ from: slot(1, 18), to: dayOf(1).to }, dayOf(2)]);
    // due giorni parziali: la notte non e' chiusura
    const c = mergeRanges([{ from: slot(1, 18), to: slot(2, 16) }], TIMES);
    expect(c).toEqual([{ from: slot(1, 18), to: dayOf(1).to }, { from: dayOf(2).from, to: slot(2, 16) }]);
  });
});

describe("fuori dall'orario di gioco", () => {
  it("23:30 -> 02:00 non lascia nulla da chiudere: normalizeRanges e' null e anteprima, chiusura e riapertura rifiutano invalid_interval", async () => {
    const x = await twoFields();
    const night = { from: plus(dayOf(3).to, 30), to: plus(dayOf(3).to, 180) };
    expect(normalizeRanges([night], TIMES)).toBeNull();
    const actor = gestoreActor(x.s.gestoreId);
    expect(await previewClosure({ structureId: x.s.id, ranges: [night], actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await closeStructure({ structureId: x.s.id, ranges: [night], actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [night], actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await events(x.f1.id)).toHaveLength(0);
  });

  it("una fascia di un solo giorno fuori orario (09:00-12:00, 23:10-23:50, 00:30-02:00) e' invalid_interval; una a cavallo si limita all'orario", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const bands = [
      { from: slot(7, 9), to: slot(7, 12) },
      { from: slot(7, 23, 10), to: slot(7, 23, 50) },
      { from: slot(8, 0, 30), to: slot(8, 2) },
    ];
    for (const b of bands) {
      expect(normalizeRanges([b], TIMES)).toBeNull();
      expect(await previewClosure({ structureId: x.s.id, ranges: [b], actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
      expect(await closeStructure({ structureId: x.s.id, ranges: [b], actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
      expect(await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: b.from, to: b.to, kind: "closed", actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    }
    expect(await events(x.f1.id)).toHaveLength(0);
    // 12:00-16:00 si limita a 14:00-16:00
    expect(normalizeRanges([{ from: slot(7, 12), to: slot(7, 16) }], TIMES)).toEqual([{ from: slot(7, 14), to: slot(7, 16) }]);
  });

  it("una chiusura di un solo campo di notte e' invalid_interval, e una gia' esistente non viene toccata dalla riapertura fuori orario", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    await closeStructure({ structureId: x.s.id, ranges: [dayOf(5)], actor });
    const night = { from: plus(dayOf(5).to, 30), to: plus(dayOf(5).to, 180) };
    expect(await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: night.from, to: night.to, kind: "closed", actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect(await reopenClosure({ structureId: x.s.id, ranges: [night], actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
    expect((await events(x.f1.id)).filter((e) => !e.releasedAt)).toHaveLength(1);
  });
});

describe("invariante anche per i campi singoli", () => {
  it("recordExternalEvent closed su piu giorni non interi: fascia, serie, fascia (mai un evento a cavallo)", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: slot(10, 18), to: slot(13, 16), kind: "closed", note: "Torneo", actor });
    expect(r.status).toBe("applied");
    const evs = (await events(x.f1.id)).sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    expect(evs.map((e) => [e.startAt.getTime(), e.endAt.getTime()])).toEqual([
      [slot(10, 18).getTime(), dayOf(10).to.getTime()],
      [dayOf(11).from.getTime(), dayOf(12).to.getTime()],
      [dayOf(13).from.getTime(), slot(13, 16).getTime()],
    ]);
    expect(evs.every((e) => e.note === "Torneo")).toBe(true);
    // una riga di registro per pezzo
    const rows = await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "external.booking.recorded"));
    expect(evs.every((e) => rows.some((a) => a.entityId === e.id))).toBe(true);
    // un'occupazione («busy») resta com'e'
    const busy = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: slot(10, 18), to: slot(12, 16), actor });
    expect(busy.status).toBe("applied");
    expect(await events(x.f2.id)).toHaveLength(1);
  });

  it("updateExternalEvent closed normalizza: l'evento vecchio e' liberato, i pezzi nuovi rispettano l'invariante", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    const r = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: slot(20, 16), to: slot(20, 18), kind: "closed", actor });
    const u = await updateExternalEvent({ eventId: r.eventId!, from: slot(20, 18), to: slot(22, 16), kind: "closed", actor });
    expect(u.status).toBe("applied");
    const live = (await events(x.f1.id)).filter((e) => !e.releasedAt).sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    expect(live.map((e) => [e.startAt.getTime(), e.endAt.getTime()])).toEqual([
      [slot(20, 18).getTime(), dayOf(20).to.getTime()],
      [dayOf(21).from.getTime(), dayOf(21).to.getTime()],
      [dayOf(22).from.getTime(), slot(22, 16).getTime()],
    ]);
    expect((await events(x.f1.id)).find((e) => e.id === r.eventId)!.releasedAt).not.toBeNull();
    // fuori orario: invalid_interval
    const night = { from: plus(dayOf(20).to, 30), to: plus(dayOf(20).to, 180) };
    expect(await updateExternalEvent({ eventId: live[0]!.id, from: night.from, to: night.to, kind: "closed", actor })).toMatchObject({ status: "rejected", reason: "invalid_interval" });
  });
});

describe("previewClosure: cosa cambierebbe davvero", () => {
  it("changes e' false quando la struttura e' gia chiusa in tutti gli orari, true se resta una parte", async () => {
    const x = await twoFields();
    const actor = gestoreActor(x.s.gestoreId);
    expect((await previewClosure({ structureId: x.s.id, ranges: [dayOf(30)], actor })).changes).toBe(true);
    await closeStructure({ structureId: x.s.id, ranges: [dayOf(30)], actor });
    expect((await previewClosure({ structureId: x.s.id, ranges: [dayOf(30)], actor })).changes).toBe(false);
    expect((await previewClosure({ structureId: x.s.id, ranges: [{ from: slot(30, 16), to: slot(30, 18) }], actor })).changes).toBe(false);
    expect((await previewClosure({ structureId: x.s.id, ranges: [dayOf(30), dayOf(31)], actor })).changes).toBe(true);
    // chiusa solo su un campo: la struttura ha ancora qualcosa da chiudere
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f1.id, from: dayOf(32).from, to: dayOf(32).to, kind: "closed", actor });
    expect((await previewClosure({ structureId: x.s.id, ranges: [dayOf(32)], actor })).changes).toBe(true);
    // la chiusura di una parte gia chiusa e' duplicate e dice che non c'era nulla da chiudere
    expect(await closeStructure({ structureId: x.s.id, ranges: [dayOf(30)], actor })).toMatchObject({ status: "duplicate", nothingToClose: true });
  });
});

describe("previewSearch: disponibilita' nello slot", () => {
  it("closed con motivo unico, unavailable se ogni campo e' occupato, null se c'e' posto; list e candidates concordano", async () => {
    const wd = new World();
    const sClosed = await wd.structure();
    const sBusy = await wd.structure();
    const sMixed = await wd.structure();
    const sFree = await wd.structure();
    await wd.field(sClosed.id);
    await wd.field(sClosed.id);
    const b1 = await wd.field(sBusy.id);
    const m1 = await wd.field(sMixed.id);
    const m2 = await wd.field(sMixed.id);
    await wd.field(sFree.id);
    const p = await wd.player({ order: [sClosed.id, sBusy.id, sMixed.id, sFree.id], radiusKm: 48 });
    const start = slot(40, 20);
    const g = (s: { gestoreId: string }) => gestoreActor(s.gestoreId);
    // chiusa su tutti i campi, con un motivo
    await closeStructure({ structureId: sClosed.id, ranges: [dayOf(40)], note: "Ferie", actor: g(sClosed) });
    // occupata da un evento esterno sul solo campo
    await recordExternalEvent({ structureId: sBusy.id, fieldId: b1.id, from: start, to: plus(start, 90), actor: g(sBusy) });
    // mista: un campo chiuso, uno occupato -> non disponibile, non chiusa
    await recordExternalEvent({ structureId: sMixed.id, fieldId: m1.id, from: start, to: plus(start, 90), kind: "closed", actor: g(sMixed) });
    await recordExternalEvent({ structureId: sMixed.id, fieldId: m2.id, from: start, to: plus(start, 90), actor: g(sMixed) });
    const prev = await previewSearch(p.id, { startAt: start, footballType: 5 });
    if ("error" in prev) throw new Error(prev.error);
    const of = (id: string) => prev.candidates.find((c) => c.structureId === id)!;
    expect(of(sClosed.id)).toMatchObject({ availability: "closed", closedReason: "Ferie" });
    expect(of(sBusy.id)).toMatchObject({ availability: "unavailable", closedReason: null });
    expect(of(sMixed.id)).toMatchObject({ availability: "unavailable", closedReason: null });
    expect(of(sFree.id)).toMatchObject({ availability: null, closedReason: null });
    for (const c of prev.candidates) expect(prev.list.find((l) => l.structureId === c.structureId)).toMatchObject({ availability: c.availability, closedReason: c.closedReason });
  });

  it("una prenotazione 19:30-21:00 e una chiusura dalle 21:00: la prenotazione vince sul campo, la struttura e' non disponibile (non chiusa)", async () => {
    const wd = new World();
    const s = await wd.structure();
    const f = await wd.field(s.id);
    const p = await wd.player({ order: [s.id], radiusKm: 48 });
    const actor = gestoreActor(s.gestoreId);
    const start = slot(43, 20);
    await recordExternalEvent({ structureId: s.id, fieldId: f.id, from: slot(43, 21), to: slot(43, 23), kind: "closed", actor });
    // la prenotazione raw arriva dopo: l'evento chiuso non la annulla
    await db.insert(schema.bookings).values({ code: `CC-V${Date.now() % 100000}`, userId: p.id, structureId: s.id, fieldId: f.id, startAt: slot(43, 19, 30), endAt: slot(43, 21), priceCents: 1000, origin: "cecampo", status: "BOOKED" });
    const prev = await previewSearch(p.id, { startAt: start, footballType: 5 });
    if ("error" in prev) throw new Error(prev.error);
    expect(prev.candidates.find((c) => c.structureId === s.id)).toMatchObject({ availability: "unavailable", closedReason: null });
  });

  it("note diverse = nessun motivo; un evento rilasciato o uno slot diverso non contano", async () => {
    const wd = new World();
    const s = await wd.structure();
    const f1 = await wd.field(s.id);
    const f2 = await wd.field(s.id);
    const p = await wd.player({ order: [s.id], radiusKm: 48 });
    const actor = gestoreActor(s.gestoreId);
    const start = slot(41, 20);
    const a = await recordExternalEvent({ structureId: s.id, fieldId: f1.id, from: start, to: plus(start, 90), kind: "closed", note: "Ferie", actor });
    await recordExternalEvent({ structureId: s.id, fieldId: f2.id, from: start, to: plus(start, 90), kind: "closed", note: "Lavori", actor });
    const get = async (at: Date) => {
      const prev = await previewSearch(p.id, { startAt: at, footballType: 5 });
      if ("error" in prev) throw new Error(prev.error);
      return prev.candidates.find((c) => c.structureId === s.id)!;
    };
    expect(await get(start)).toMatchObject({ availability: "closed", closedReason: null });
    // altro slot: c'e' posto
    expect(await get(slot(42, 20))).toMatchObject({ availability: null });
    await db.update(schema.externalEvents).set({ releasedAt: new Date() }).where(eq(schema.externalEvents.id, a.eventId!));
    expect(await get(start)).toMatchObject({ availability: null });
  });
});
