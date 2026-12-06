/**
 * Trello #117 fase 3: chi usa la griglia la legge ancorata. «Segna aperto» (ritagli, slot ancora di ogni lunghezza, endAt,
 * intervalli e ricorrenze su giorni con ancore), calendario (slot ancorati, ritagli, orari, occupazione retroattiva),
 * `fieldsCalendar` (senza ritagli), `dayRange` fino alla chiusura e chiusure «giorno intero» salvate in passato.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dayRange, fieldsCalendar, getCalendar, openSlots, previewOpenSlots, recordExternalEvent, type OpenPreview } from "../../src/domain";
import { isWholeDay } from "../../src/domain/closure";
import { localToUtc } from "../../src/domain/time";
import { World, closeDb, db, gestoreActor, insertBooking, migrateOnce, plus, resetConfig, schema, slot } from "./helpers";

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

const TZ = "Europe/Rome";
const hm = (d: Date) => new Intl.DateTimeFormat("it-IT", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
const fmt = (slots: Array<{ startAt: Date; endAt: Date; remnant?: true }>) => slots.map((x) => `${hm(x.startAt)}-${hm(x.endAt)}${x.remnant ? "r" : ""}`);
const setup = async () => {
  const s = await w.structure();
  const f = await w.field(s.id);
  return { s, f, actor: gestoreActor(s.gestoreId) };
};
const prev = async (sid: string, spec: Parameters<typeof previewOpenSlots>[1], o: Parameters<typeof previewOpenSlots>[2] = {}) => {
  const p = await previewOpenSlots(sid, spec, o);
  if ("error" in p) throw new Error(p.error);
  return p as OpenPreview;
};
const DAY = 5; // sabato 2037-06-06
// con una prenotazione alle 18:00: 14:00-15:00r 15:00-16:30 16:30-18:00 18:00-19:30* 19:30-21:00 21:00-22:30 22:30-23:00r
const ANCHORED = ["14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30", "19:30-21:00", "21:00-22:30", "22:30-23:00r"];

describe("«Segna aperto» sulla griglia ancorata", () => {
  it("1. un ritaglio e un orario della griglia dall'apertura sono not_on_grid; endAt deve coincidere; senza endAt la fine viene dalla griglia", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 18));
    const spec = (start: Date, endAt?: Date) => ({ kind: "single" as const, fieldId: x.f.id, startAt: start, ...(endAt ? { endAt } : {}) });
    expect(await openSlots(x.s.id, spec(slot(DAY, 14)), x.actor)).toEqual({ status: "rejected", reason: "not_on_grid" }); // ritaglio 14:00-15:00
    expect(await openSlots(x.s.id, spec(slot(DAY, 22, 30)), x.actor)).toEqual({ status: "rejected", reason: "not_on_grid" }); // ritaglio 22:30-23:00
    expect(await openSlots(x.s.id, spec(slot(DAY, 15, 30)), x.actor)).toEqual({ status: "rejected", reason: "not_on_grid" }); // griglia dall'apertura
    expect(await openSlots(x.s.id, spec(slot(DAY, 15), slot(DAY, 15, 30)), x.actor)).toEqual({ status: "rejected", reason: "not_on_grid" }); // endAt diverso
    expect(await openSlots(x.s.id, { kind: "multi", slots: [{ fieldId: x.f.id, startAt: slot(DAY, 15) }, { fieldId: x.f.id, startAt: slot(DAY, 15, 30) }] }, x.actor)).toEqual({ status: "rejected", reason: "not_on_grid" });
    // un multi che contiene un ritaglio (14:00-15:00) e' rifiutato per intero, anche con slot validi
    expect(await openSlots(x.s.id, { kind: "multi", slots: [{ fieldId: x.f.id, startAt: slot(DAY, 15) }, { fieldId: x.f.id, startAt: slot(DAY, 14) }] }, x.actor)).toEqual({ status: "rejected", reason: "not_on_grid" });
    const ok = await prev(x.s.id, spec(slot(DAY, 15), slot(DAY, 16, 30)));
    expect(ok.slots).toHaveLength(1);
    expect(ok.slots[0]).toMatchObject({ status: "included", endAt: slot(DAY, 16, 30) });
    expect((await prev(x.s.id, spec(slot(DAY, 15)))).slots[0]!.endAt).toEqual(slot(DAY, 16, 30));
    const multi = await prev(x.s.id, { kind: "multi", slots: [{ fieldId: x.f.id, startAt: slot(DAY, 15), endAt: slot(DAY, 16, 30) }, { fieldId: x.f.id, startAt: slot(DAY, 21) }] });
    expect(multi.included).toBe(2);
  });

  it("2. uno slot ancora di ogni lunghezza si apre con overwrite: occupazione di 4 ore e di 30 minuti", async () => {
    const x = await setup();
    const longFrom = slot(DAY + 1, 16);
    const long = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: longFrom, to: plus(longFrom, 240), actor: x.actor });
    expect(long.status).toBe("applied");
    const r = await openSlots(x.s.id, { kind: "single", fieldId: x.f.id, startAt: longFrom }, x.actor, { overwrite: true });
    expect(r.status).toBe("applied");
    const rows = await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, x.f.id), eq(schema.slotStates.startAt, longFrom)));
    expect(rows.map((q) => [q.state, +q.endAt])).toEqual([["VERIFIED_FREE", +plus(longFrom, 240)]]);
    expect((await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, x.f.id))).every((e) => e.releasedAt)).toBe(true);

    const shortFrom = slot(DAY + 2, 17);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: shortFrom, to: plus(shortFrom, 30), actor: x.actor });
    const withEnd = { kind: "single" as const, fieldId: x.f.id, startAt: shortFrom, endAt: plus(shortFrom, 30) };
    expect((await prev(x.s.id, withEnd, { overwrite: true })).included).toBe(1);
    expect((await openSlots(x.s.id, withEnd, x.actor, { overwrite: true })).status).toBe("applied");
    const [row] = await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, x.f.id), eq(schema.slotStates.startAt, shortFrom)));
    expect(+row!.endAt).toBe(+plus(shortFrom, 30));
  });

  it("3. intervallo e ricorrenza su un giorno con una prenotazione: solo gli slot ancorati non ritaglio", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 18));
    const range = await prev(x.s.id, { kind: "multi", fieldId: x.f.id, from: slot(DAY, 14), to: slot(DAY, 23) });
    expect(range.slots.map((q) => `${hm(q.startAt)}${q.status === "excluded" ? q.reason : ""}`)).toEqual(["15:00", "16:30", "18:00booked", "19:30", "21:00"]);
    const rec = await prev(x.s.id, { kind: "recurring", fieldId: x.f.id, weekdays: [6], fromTime: "14:00", toTime: "23:00", periodFrom: "2037-06-06", periodTo: "2037-06-06" });
    expect(rec.slots.map((q) => hm(q.startAt))).toEqual(["15:00", "16:30", "18:00", "19:30", "21:00"]);
    // una fascia che taglia un ritaglio: solo gli slot interi
    const part = await prev(x.s.id, { kind: "multi", fieldId: x.f.id, from: slot(DAY, 14, 30), to: slot(DAY, 19, 30) });
    expect(part.slots.map((q) => hm(q.startAt))).toEqual(["15:00", "16:30", "18:00"]);
  });
});

const openRows = async (fieldId: string) =>
  (await db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId))).filter((r) => r.state === "VERIFIED_FREE").sort((a, b) => +a.startAt - +b.startAt);
const rowTimes = (rows: Array<{ startAt: Date; endAt: Date }>) => rows.map((r) => `${hm(r.startAt)}-${hm(r.endAt)}`);

describe("i ritagli si aprono con un intervallo o una ricorrenza", () => {
  it("9. giornata intera con una prenotazione alle 18:00 e overwrite: i conteggi sono dei soli slot, si scrivono anche i ritagli e tutto il giorno resta Disponibile", async () => {
    const x = await setup();
    const bk = await insertBooking(w, x.s, x.f.id, slot(DAY, 18));
    const range = { kind: "multi" as const, fieldId: x.f.id, from: slot(DAY, 14), to: slot(DAY, 23) };
    const pv = await prev(x.s.id, range, { overwrite: true });
    expect(pv.included).toBe(5);
    expect(pv.excluded).toBe(0);
    expect(pv.slots).toHaveLength(5);
    expect(pv.bookings).toBe(1);
    const r = await openSlots(x.s.id, range, x.actor, { overwrite: true, previewToken: pv.previewToken });
    expect(r).toMatchObject({ status: "applied", cancelledBookingIds: [bk.id] });
    if (r.status !== "applied") return;
    expect(r.preview.included).toBe(5);
    expect(rowTimes(await openRows(x.f.id))).toEqual(["14:00-15:00", "15:00-16:30", "16:30-18:00", "18:00-19:30", "19:30-21:00", "21:00-22:30", "22:30-23:00"]);
    // la prenotazione e' annullata: la griglia torna da 14:00 e ogni slot e' aperto per copertura
    const cal = await getCalendar(x.s.id, x.f.id, slot(DAY, 0), slot(DAY + 1, 0));
    expect(cal.slots).toHaveLength(6);
    expect(cal.slots.every((q) => q.state === "VERIFIED_FREE")).toBe(true);
  });

  it("10. una ricorrenza: i ritagli sono scritti aperti, la prenotazione resta e il suo slot e' escluso (nessuna riga sopra l'ancora)", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 18));
    const rule = { kind: "recurring" as const, fieldId: x.f.id, weekdays: [6], fromTime: "14:00", toTime: "23:00", periodFrom: "2037-06-06", periodTo: "2037-06-06" };
    const pv = await prev(x.s.id, rule);
    expect(pv.included).toBe(4);
    expect(pv.excluded).toBe(1);
    const r = await openSlots(x.s.id, rule, x.actor);
    expect(r.status).toBe("applied");
    expect(rowTimes(await openRows(x.f.id))).toEqual(["14:00-15:00", "15:00-16:30", "16:30-18:00", "19:30-21:00", "21:00-22:30", "22:30-23:00"]);
    const cal = await getCalendar(x.s.id, x.f.id, slot(DAY, 0), slot(DAY + 1, 0));
    expect(cal.slots.map((q) => q.state)).toEqual(["VERIFIED_FREE", "VERIFIED_FREE", "VERIFIED_FREE", "BOOKED", "VERIFIED_FREE", "VERIFIED_FREE", "VERIFIED_FREE"]);
  });

  it("11. la stessa chiave dopo un'apertura che ha annullato una prenotazione fuori dalla griglia dall'apertura risponde duplicate", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 17, 30));
    const spec = { kind: "single" as const, fieldId: x.f.id, startAt: slot(DAY, 17, 30) };
    const pv = await prev(x.s.id, spec, { overwrite: true });
    const key = `k-${Math.random()}`;
    const first = await openSlots(x.s.id, spec, x.actor, { overwrite: true, previewToken: pv.previewToken, idempotencyKey: key });
    expect(first.status).toBe("applied");
    // la prenotazione non c'e' piu': lo slot 17:30 non e' piu' della griglia, ma la ripetizione si riconosce prima
    const again = await openSlots(x.s.id, spec, x.actor, { overwrite: true, previewToken: pv.previewToken, idempotencyKey: key });
    expect(again.status).toBe("duplicate");
    const range = { kind: "multi" as const, fieldId: x.f.id, from: slot(DAY + 1, 14), to: slot(DAY + 1, 23) };
    const key2 = `k-${Math.random()}`;
    expect((await openSlots(x.s.id, range, x.actor, { idempotencyKey: key2 })).status).toBe("applied");
    expect((await openSlots(x.s.id, range, x.actor, { idempotencyKey: key2 })).status).toBe("duplicate");
  });

  it("12. un campo di un'altra struttura e' rifiutato prima dei lock", async () => {
    const x = await setup();
    const y = await setup();
    expect(await openSlots(x.s.id, { kind: "single", fieldId: y.f.id, startAt: slot(DAY, 15) }, x.actor)).toEqual({ status: "rejected", reason: "field_not_in_structure" });
  });
});

describe("calendario ancorato", () => {
  it("13. un'ancora a cavallo dell'apertura e' tagliata alle 14:00; una chiusura che tocca uno slot ancora lo rende CHIUSO", async () => {
    const x = await setup();
    // prenotazione 13:00-14:30 (prima dell'apertura): l'ancora vale 14:00-14:30
    const early = await insertBooking(w, x.s, x.f.id, slot(DAY + 4, 13));
    const cal = await getCalendar(x.s.id, x.f.id, slot(DAY + 4, 0), slot(DAY + 5, 0));
    expect(fmt(cal.slots)[0]).toBe("14:00-14:30");
    expect(cal.slots[0]).toMatchObject({ state: "BOOKED", bookingId: early.id });
    expect(cal.slots[0]!.remnant).toBeUndefined();
    expect(cal.slots[1]).toMatchObject({ startAt: slot(DAY + 4, 14, 30) });

    // un'occupazione 18:00-19:30 e una chiusura 18:30-19:00 sopra: lo slot resta uno solo e vince la chiusura
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(DAY + 4, 18), to: slot(DAY + 4, 19, 30), actor: x.actor });
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(DAY + 4, 18, 30), to: slot(DAY + 4, 19), kind: "closed", actor: x.actor });
    const cal2 = await getCalendar(x.s.id, x.f.id, slot(DAY + 4, 0), slot(DAY + 5, 0));
    const at18 = cal2.slots.filter((q) => q.startAt < slot(DAY + 4, 19, 30) && q.endAt > slot(DAY + 4, 18));
    expect(at18.some((q) => q.state === "CLOSED")).toBe(true);
    expect(at18.every((q) => q.state !== "VERIFIED_FREE" && q.state !== "UNKNOWN")).toBe(true);
  });
});

describe("calendario ancorato (base)", () => {
  it("4. una prenotazione alle 18:00: slot ancorati, ritagli segnalati, orari di gioco", async () => {
    const x = await setup();
    const b = await insertBooking(w, x.s, x.f.id, slot(DAY, 18));
    const cal = await getCalendar(x.s.id, x.f.id, slot(DAY, 0), slot(DAY + 1, 0));
    expect(cal).toMatchObject({ openingTime: "14:00", closingTime: "23:00" });
    expect(fmt(cal.slots)).toEqual(ANCHORED);
    expect(cal.slots.map((q) => !!q.remnant)).toEqual([true, false, false, false, false, false, true]);
    const booked = cal.slots.find((q) => q.bookingId === b.id)!;
    expect(booked).toMatchObject({ state: "BOOKED", startAt: slot(DAY, 18) });
    expect(cal.slots.filter((q) => q.state === "BOOKED")).toHaveLength(1);
  });

  it("5. un ritaglio sotto una chiusura resta CHIUSO", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 18));
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(DAY, 14), to: slot(DAY, 15), kind: "closed", actor: x.actor });
    const cal = await getCalendar(x.s.id, x.f.id, slot(DAY, 0), slot(DAY + 1, 0));
    expect(cal.slots[0]).toMatchObject({ remnant: true, state: "CLOSED" });
  });

  it("6. uno slot passato toccato da un'occupazione arrivata dopo e' EXTERNAL_BUSY, mai libero", async () => {
    const x = await setup();
    const from = slot(DAY + 3, 14);
    // l'occupazione 14:00-15:00 viene registrata alle 17:00, quando lo slot 14:00-15:30 e' finito
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.f.id, startAt: from, endAt: plus(from, 60), kind: "busy", createdAt: slot(DAY + 3, 17) });
    const cal = await getCalendar(x.s.id, x.f.id, slot(DAY + 3, 0), slot(DAY + 4, 0), slot(DAY + 3, 18));
    expect(cal.slots[0]).toMatchObject({ startAt: from, endAt: plus(from, 90), state: "EXTERNAL_BUSY" });
    expect(cal.slots[0]!.externalEventIds).toHaveLength(1);
    expect(cal.slots.filter((q) => q.state === "VERIFIED_FREE")).toHaveLength(0);
  });

  it("7. fieldsCalendar (domanda del gestore e strumento vocale) lascia fuori i ritagli", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 18));
    const [c] = await fieldsCalendar([{ id: x.f.id, name: "C", structureId: x.s.id }], () => ({ from: slot(DAY, 0), to: slot(DAY + 1, 0) }));
    expect(fmt(c!.slots)).toEqual(["15:00-16:30", "16:30-18:00", "18:00-19:30", "19:30-21:00", "21:00-22:30"]);
  });
});

describe("chiusure e griglia ancorata", () => {
  const st = { openingTime: "14:00", closingTime: "22:00", timezone: TZ };
  it("8. dayRange arriva alla chiusura (ritaglio finale compreso); le chiusure salvate fino all'ultimo slot da 90' restano giorno intero", () => {
    const r = dayRange("2037-06-10", st)!;
    expect(r).toEqual({ from: localToUtc(2037, 6, 10, 14, 0, TZ), to: localToUtc(2037, 6, 10, 22, 0, TZ) });
    expect(isWholeDay(r, st)).toBe(true);
    // vecchio: 14:00-21:30 (5 slot da 90')
    expect(isWholeDay({ from: r.from, to: localToUtc(2037, 6, 10, 21, 30, TZ) }, st)).toBe(true);
    expect(isWholeDay({ from: r.from, to: localToUtc(2037, 6, 10, 21, 0, TZ) }, st)).toBe(false);
    // piu' giorni, con il vecchio fine
    expect(isWholeDay({ from: r.from, to: localToUtc(2037, 6, 12, 21, 30, TZ) }, st)).toBe(true);
    expect(dayRange("2037-06-10", { ...st, closingTime: "14:00" })).toBeNull();
  });
});
