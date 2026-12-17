/** Trello #117 fase 1: griglia ancorata. Parte pura (segment, anchoredGridForDay) e caricamento dal DB (loadAnchors, fieldGrid). */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { anchoredGridForDay, dayBounds, fieldGrid, loadAnchors, onGrid, segment, startInWindow, type Anchor, type DaySlot, type GridTimes } from "../../src/domain/grid";
import { localToUtc } from "../../src/domain/time";
import { isWholeDay, mergeRanges } from "../../src/domain/closure";
import { answerMoveRequest, cancelBookingByPlayer, requestMove, setDomainConfig } from "../../src/domain";
import { World, bookingOfSearch, closeDb, db, delegate, gestoreActor, migrateOnce, resetConfig, schema, search, slot } from "./helpers";

const TZ = "Europe/Rome";
const T: GridTimes = { openingTime: "14:00", closingTime: "23:00", timezone: TZ };
const DAY = { year: 2037, month: 6, day: 10 };
const at = (h: number, m = 0, d = DAY) => localToUtc(d.year, d.month, d.day, h, m, TZ);
const FAR = new Date("2030-01-01T00:00:00Z");
const anchor = (s: Date, e: Date, o: Partial<Anchor> = {}): Anchor => ({ start: s, end: e, knownFrom: FAR, knownUntil: null, eventIds: [], ...o });
/** «HH:MM-HH:MM» (+ «r» se avanzo, «*» se ancora) per confrontare a colpo d'occhio. */
const fmt = (g: DaySlot[]) =>
  g.map((x) => {
    const p = (d: Date) => new Intl.DateTimeFormat("it-IT", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
    return `${p(x.start)}-${p(x.end)}${x.remnant ? "r" : ""}${x.anchor ? "*" : ""}`;
  });
const bounds = () => dayBounds(DAY, T)!;

describe("segment", () => {
  it("senza ancore: 6 slot; chiusura 22:00 = 5 slot e un avanzo di 30'", () => {
    const { open, close } = bounds();
    expect(segment(open, close, [])).toHaveLength(6);
    const c22 = at(22);
    expect(fmt(segment(open, c22, []))).toEqual(["14:00-15:30", "15:30-17:00", "17:00-18:30", "18:30-20:00", "20:00-21:30", "21:30-22:00r"]);
  });
  it("una prenotazione 18:00-19:30: i 7 slot dell'esempio", () => {
    const { open, close } = bounds();
    expect(fmt(segment(open, close, [anchor(at(18), at(19, 30), { bookingId: "b" })]))).toEqual([
      "14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30*", "19:30-21:00", "21:00-22:30", "22:30-23:00r",
    ]);
  });
  it("due ancore a 60' una dall'altra: un avanzo di 60' in mezzo, poi 22:00-23:00", () => {
    const { open, close } = bounds();
    expect(fmt(segment(open, close, [anchor(at(18), at(19, 30)), anchor(at(20, 30), at(22))]))).toEqual([
      "14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30*", "19:30-20:30r", "20:30-22:00*", "22:00-23:00r",
    ]);
  });
  it("ancore che si toccano restano due slot", () => {
    const { open, close } = bounds();
    const g = segment(open, close, [anchor(at(18), at(19, 30)), anchor(at(19, 30), at(21))]);
    expect(fmt(g)).toEqual(["14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30*", "19:30-21:00*", "21:00-22:30", "22:30-23:00r"]);
  });
  it("prenotazione e occupazione che si sovrappongono: un solo cluster con tutti gli id", () => {
    const { open, close } = bounds();
    const g = segment(open, close, [anchor(at(18), at(19, 30), { bookingId: "b1" }), anchor(at(19), at(20, 30), { eventIds: ["e1"] }), anchor(at(20), at(21), { eventIds: ["e2"] })]);
    const a = g.filter((x) => x.anchor);
    expect(a).toHaveLength(1);
    expect([+a[0]!.start, +a[0]!.end]).toEqual([+at(18), +at(21)]);
    expect(a[0]!.anchor).toEqual({ bookingId: "b1", eventIds: ["e1", "e2"] });
  });
  it("prenotazione a cavallo dell'apertura 13:00-14:30: slot d'ancora di 30', poi avanti", () => {
    const { open, close } = bounds();
    expect(fmt(segment(open, close, [anchor(at(13), at(14, 30))]))).toEqual(["14:00-14:30*", "14:30-16:00", "16:00-17:30", "17:30-19:00", "19:00-20:30", "20:30-22:00", "22:00-23:00r"]);
  });
  it("occupazione di piu' giorni: un solo slot d'ancora per tutto il giorno", () => {
    const { open, close } = bounds();
    const g = segment(open, close, [anchor(at(10, 0, { ...DAY, day: 8 }), at(10, 0, { ...DAY, day: 12 }), { eventIds: ["e"] })]);
    expect(fmt(g)).toEqual(["14:00-23:00*"]);
  });
  it("close <= open: nessuna griglia; la chiusura 00:00 e' la mezzanotte di fine giornata", () => {
    expect(dayBounds(DAY, { ...T, closingTime: "01:00" })).toBeNull();
    expect(dayBounds(DAY, { ...T, closingTime: "13:00" })).toBeNull();
    expect(anchoredGridForDay(DAY, { ...T, closingTime: "01:00" }, [], new Date())).toEqual([]);
    const b = dayBounds(DAY, { ...T, closingTime: "00:00" })!;
    expect(+b.close).toBe(+at(0, 0, { ...DAY, day: 11 }));
    expect(fmt(anchoredGridForDay(DAY, { ...T, closingTime: "00:00" }, [], new Date()))).toEqual(["14:00-15:30", "15:30-17:00", "17:00-18:30", "18:30-20:00", "20:00-21:30", "21:30-23:00", "23:00-00:00r"]);
    // apertura e chiusura 00:00 = giornata di 24 ore
    const full = dayBounds(DAY, { ...T, openingTime: "00:00", closingTime: "00:00" })!;
    expect(+full.close - +full.open).toBe(24 * 3600_000);
  });
  it("startInWindow: apertura <= inizio < chiusura sul giorno locale dell'inizio; la fine puo' sforare", () => {
    expect(startInWindow(at(14), T)).toBe(true);
    expect(startInWindow(at(13, 30), T)).toBe(false);
    expect(startInWindow(at(22, 30), T)).toBe(true); // finisce alle 24:00, oltre la chiusura: va bene
    expect(startInWindow(at(23), T)).toBe(false); // inizio == chiusura
    expect(startInWindow(at(0, 30, { ...DAY, day: 11 }), T)).toBe(false);
    const mid: GridTimes = { ...T, closingTime: "00:00" };
    expect(startInWindow(at(23), mid)).toBe(true);
    expect(startInWindow(at(23, 30), mid)).toBe(true);
    expect(startInWindow(at(0, 0, { ...DAY, day: 11 }), mid)).toBe(false); // mezzanotte = inizio del giorno dopo, apertura 14:00
    expect(startInWindow(at(15), { ...T, closingTime: "01:00" })).toBe(false); // nessuna finestra
  });
  it("giorni del cambio d'ora: finestra 00:00-06:00 a cavallo del cambio, slot di 90 minuti reali", () => {
    const W: GridTimes = { openingTime: "00:00", closingTime: "06:00", timezone: TZ };
    // 29/3: le 02:00 diventano le 03:00 (5 ore reali); 25/10: le 03:00 tornano alle 02:00 (7 ore reali)
    for (const [d, realMinutes] of [[{ year: 2026, month: 3, day: 29 }, 300], [{ year: 2026, month: 10, day: 25 }, 420]] as const) {
      const b = dayBounds(d, W)!;
      expect((+b.close - +b.open) / 60_000).toBe(realMinutes);
      const g = segment(b.open, b.close, []);
      const whole = g.filter((x) => !x.remnant);
      expect(whole.length).toBe(Math.floor(realMinutes / 90));
      for (const x of whole) expect((+x.end - +x.start) / 60_000).toBe(90);
      const rest = realMinutes % 90;
      expect(g.filter((x) => x.remnant).map((x) => (+x.end - +x.start) / 60_000)).toEqual(rest ? [rest] : []);
      // con un'ancora a cavallo del cambio gli slot interi restano di 90 minuti reali
      const mid = new Date(+b.open + 120 * 60_000);
      const g2 = segment(b.open, b.close, [anchor(mid, new Date(+mid + 90 * 60_000))]);
      for (const x of g2.filter((y) => !y.remnant && !y.anchor)) expect((+x.end - +x.start) / 60_000).toBe(90);
      expect(+g2[0]!.start).toBe(+b.open);
      expect(+g2[g2.length - 1]!.end).toBe(+b.close);
    }
  });
  it("uscita contigua da floor a close", () => {
    const { open, close } = bounds();
    const g = segment(open, close, [anchor(at(18, 10), at(19, 5)), anchor(at(20, 40), at(21, 15))]);
    expect(+g[0]!.start).toBe(+open);
    expect(+g[g.length - 1]!.end).toBe(+close);
    for (let i = 1; i < g.length; i++) expect(+g[i]!.start).toBe(+g[i - 1]!.end);
  });
});

describe("anchoredGridForDay (scorrere del tempo)", () => {
  const plain = ["14:00-15:30", "15:30-17:00", "17:00-18:00r", "18:00-19:30*", "19:30-21:00", "21:00-22:30", "22:30-23:00r"];
  it("ancore che non cambiano: uguale a segment a ogni `now`", () => {
    const { open, close } = bounds();
    const as = [anchor(at(18), at(19, 30), { bookingId: "b", knownFrom: at(10, 0, { ...DAY, day: 1 }) })];
    const expected = segment(open, close, as);
    for (const now of [at(9), at(16, 10), at(17, 1), at(23), at(12, 0, { ...DAY, day: 11 })]) {
      expect(anchoredGridForDay(DAY, T, as, now)).toEqual(expected);
    }
  });
  it("prenotazione 18:00-19:30 creata alle 16:00, now 16:10 e 17:30", () => {
    const as = [anchor(at(18), at(19, 30), { bookingId: "b", knownFrom: at(16) })];
    expect(fmt(anchoredGridForDay(DAY, T, as, at(16, 10)))).toEqual(plain);
    expect(fmt(anchoredGridForDay(DAY, T, as, at(17, 30)))).toEqual(plain);
  });
  it("la stessa prenotazione annullata alle 16:00, now 16:10: i slot partiti restano", () => {
    const as = [anchor(at(18), at(19, 30), { bookingId: "b", knownFrom: at(10, 0, { ...DAY, day: 9 }), knownUntil: at(16) })];
    expect(fmt(anchoredGridForDay(DAY, T, as, at(16, 10)))).toEqual([
      "14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30", "19:30-21:00", "21:00-22:30", "22:30-23:00r",
    ]);
  });
  it("occupazione registrata alle 16:00 su 15:45-17:15 mentre gira 15:30-17:00: lo slot in corso non si tiene", () => {
    const as = [anchor(at(15, 45), at(17, 15), { eventIds: ["e"], knownFrom: at(16) })];
    const g = anchoredGridForDay(DAY, T, as, at(16, 10));
    expect(fmt(g)).toEqual(["14:00-15:30", "15:30-15:45r", "15:45-17:15*", "17:15-18:45", "18:45-20:15", "20:15-21:45", "21:45-23:00r"]);
  });
});

describe("anchoredGridForDay: replay delle modifiche", () => {
  const OLD = at(10, 0, { ...DAY, day: 1 });
  // solo la geometria: la `r` e la `*` dipendono da quali ancore sono attive a `now`
  const upTo = (g: DaySlot[], t: Date) => fmt(g.filter((x) => x.start <= t)).map((x) => x.replace(/[r*]$/, ""));
  it("(a) un'occupazione arrivata e andata via fra cursore e now non sposta gli slot gia' iniziati", () => {
    const as = [
      anchor(at(20, 30), at(22), { bookingId: "b", knownFrom: OLD }),
      anchor(at(16, 30), at(17), { eventIds: ["x"], knownFrom: at(16, 10), knownUntil: at(18) }),
    ];
    const withX = ["14:00-14:30r", "14:30-16:00", "16:00-16:30r", "16:30-17:00*", "17:00-18:30", "18:30-20:00", "20:00-20:30r", "20:30-22:00*", "22:00-23:00r"];
    const afterRelease = ["14:00-14:30r", "14:30-16:00", "16:00-16:30r", "16:30-17:00r", "17:00-18:30", "18:30-19:00r", "19:00-20:30", "20:30-22:00*", "22:00-23:00r"];
    expect(fmt(anchoredGridForDay(DAY, T, as, at(17, 45)))).toEqual(withX);
    for (const now of [at(18, 10), at(19), at(23)]) expect(fmt(anchoredGridForDay(DAY, T, as, now))).toEqual(afterRelease);
    // prima dell'occupazione: la griglia all'indietro dalla prenotazione
    expect(fmt(anchoredGridForDay(DAY, T, as, at(15)))).toEqual(["14:00-14:30r", "14:30-16:00", "16:00-17:30", "17:30-19:00", "19:00-20:30", "20:30-22:00*", "22:00-23:00r"]);
  });
  it("(b) la modifica di E e il rilascio di Z non muovono gli slot gia' iniziati", () => {
    const base = (withEdit: boolean) => [
      withEdit ? anchor(at(14, 30), at(15), { eventIds: ["e1"], knownFrom: OLD, knownUntil: at(15, 10) }) : anchor(at(14, 30), at(15), { eventIds: ["e1"], knownFrom: OLD }),
      ...(withEdit ? [anchor(at(14, 30), at(15), { eventIds: ["e2"], knownFrom: at(15, 10) })] : []),
      anchor(at(16), at(17), { eventIds: ["z"], knownFrom: OLD, knownUntil: at(18, 45) }),
    ];
    const edited = base(true);
    const plain = base(false);
    const before = anchoredGridForDay(DAY, T, edited, at(18, 40));
    const after = anchoredGridForDay(DAY, T, edited, at(18, 50));
    expect(upTo(after, at(18, 40))).toEqual(upTo(before, at(18, 40)));
    expect(upTo(before, at(18, 40))).toEqual(upTo(anchoredGridForDay(DAY, T, plain, at(18, 40)), at(18, 40)));
    expect(fmt(before)).toEqual(["14:00-14:30r", "14:30-15:00*", "15:00-16:00r", "16:00-17:00*", "17:00-18:30", "18:30-20:00", "20:00-21:30", "21:30-23:00"]);
    // dopo il rilascio di Z: slot partiti uguali, il resto in avanti da 18:30
    expect(fmt(after)).toEqual(["14:00-14:30r", "14:30-15:00*", "15:00-16:00r", "16:00-17:00r", "17:00-18:30", "18:30-20:00", "20:00-21:30", "21:30-23:00"]);
  });
  it("(c) un evento retroattivo su slot gia' finiti non muove niente", () => {
    const as = [anchor(at(14, 30), at(15), { eventIds: ["r"], knownFrom: at(16) })];
    const forward = ["14:00-15:30", "15:30-17:00", "17:00-18:30", "18:30-20:00", "20:00-21:30", "21:30-23:00"];
    for (const now of [at(15, 59), at(16), at(16, 10), at(17, 30), at(23)]) expect(fmt(anchoredGridForDay(DAY, T, as, now))).toEqual(forward);
  });
  it("(c2) un evento 15:00-15:45 registrato alle 16:00 vince sullo slot in corso 15:30-17:00, non su quello finito", () => {
    const as = [anchor(at(15), at(15, 45), { eventIds: ["r"], knownFrom: at(16) })];
    const won = ["14:00-15:30", "15:30-15:45*", "15:45-17:15", "17:15-18:45", "18:45-20:15", "20:15-21:45", "21:45-23:00r"];
    for (const now of [at(16), at(16, 10), at(17, 30), at(23)]) expect(fmt(anchoredGridForDay(DAY, T, as, now))).toEqual(won);
  });
});

describe("onGrid", () => {
  it("un avanzo non e' uno slot di griglia", () => {
    const { open, close } = bounds();
    const g = segment(open, close, [anchor(at(18), at(19, 30))]);
    expect(onGrid(g, at(15), at(16, 30))).toBe(true);
    expect(onGrid(g, at(14), at(15))).toBe(false);
    expect(g.find((x) => +x.start === +at(14))?.remnant).toBe(true);
  });
});

describe("loadAnchors / fieldGrid (DB)", () => {
  const w = new World();
  beforeAll(migrateOnce);
  beforeEach(() => {
    resetConfig();
    setDomainConfig({ moveRequests: true });
  });
  afterAll(async () => {
    setDomainConfig({ moveRequests: false });
    await w.cleanup();
    await closeDb();
  });
  const day0 = (d: number) => ({ year: 2037, month: 7, day: d });
  const win = (d: number) => [at(0, 0, day0(d)), at(0, 0, day0(d + 1))] as const;

  async function booking(s: { id: string }, fieldId: string, start: Date, end: Date, o: { createdAt?: Date; cancelledAt?: Date } = {}) {
    const p = await w.player();
    const [b] = await db
      .insert(schema.bookings)
      .values({
        code: `CC-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        userId: p.id,
        structureId: s.id,
        fieldId,
        startAt: start,
        endAt: end,
        priceCents: 8000,
        status: o.cancelledAt ? "CANCELLED" : "BOOKED",
        cancelledAt: o.cancelledAt ?? null,
        ...(o.createdAt ? { createdAt: o.createdAt } : {}),
      })
      .returning();
    return b!;
  }
  const event = async (s: { id: string }, fieldId: string, start: Date, end: Date, o: Partial<typeof schema.externalEvents.$inferInsert> = {}) =>
    (await db.insert(schema.externalEvents).values({ structureId: s.id, fieldId, startAt: start, endAt: end, ...o }).returning())[0]!;

  it("carica prenotazioni vive e annullate, occupazioni vive e liberate; ignora move_hold e chiusure", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const d = 10;
    const [from, to] = win(d);
    const t = (h: number, m = 0) => at(h, m, day0(d));
    const created = new Date("2037-07-01T08:00:00Z");
    const live = await booking(s, f.id, t(15), t(16, 30), { createdAt: created });
    const cancelled = await booking(s, f.id, t(17), t(18, 30), { createdAt: created, cancelledAt: at(8, 0, day0(10)) });
    const longGone = await booking(s, f.id, t(19), t(20, 30), { createdAt: created, cancelledAt: new Date("2037-06-01T08:00:00Z") });
    const busy = await event(s, f.id, t(20), t(21));
    const released = await event(s, f.id, t(21), t(22), { releasedAt: at(9, 0, day0(10)) });
    const oldReleased = await event(s, f.id, t(22), t(23), { releasedAt: new Date("2037-06-01T08:00:00Z") });
    await event(s, f.id, t(14), t(15), { source: "move_hold" });
    await event(s, f.id, t(16), t(17), { kind: "closed" });

    const as = await loadAnchors(db, f.id, from, to);
    const byB = (id: string) => as.find((a) => a.bookingId === id);
    expect(byB(live.id)).toMatchObject({ knownUntil: null });
    expect(+byB(live.id)!.knownFrom).toBe(+live.createdAt);
    expect(+byB(cancelled.id)!.knownUntil!).toBe(+at(8, 0, day0(10)));
    expect(byB(longGone.id)).toBeUndefined();
    expect(as.find((a) => a.eventIds[0] === busy.id)).toMatchObject({ knownUntil: null });
    expect(+as.find((a) => a.eventIds[0] === released.id)!.knownUntil!).toBe(+at(9, 0, day0(10)));
    expect(as.find((a) => a.eventIds[0] === oldReleased.id)).toBeUndefined();
    expect(as).toHaveLength(4);

    // now prima di annullamento e liberazione (giorno 10, ore 8 e 9): le ancore di quel momento sono tutte vive
    const g = await fieldGrid(db, f.id, from, to, { now: new Date("2037-07-09T10:00:00Z") });
    expect(fmt(g)).toEqual(["14:00-15:00r", "15:00-16:30*", "16:30-17:00r", "17:00-18:30*", "18:30-20:00", "20:00-21:00*", "21:00-22:00*", "22:00-23:00r"]);
    // senza la prenotazione
    const g2 = await fieldGrid(db, f.id, from, to, { now: new Date("2037-07-09T10:00:00Z"), exceptBookingId: live.id });
    expect(g2.some((x) => x.anchor?.bookingId === live.id)).toBe(false);
  });

  const YESTERDAY = (d: number) => at(10, 0, day0(d - 1));

  it("fieldGrid con now dentro il giorno, dopo un annullamento e dopo un rilascio", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const f2 = await w.field(s.id);
    const d = 14;
    const t = (h: number, m = 0) => at(h, m, day0(d));
    const [from, to] = win(d);
    await booking(s, f.id, t(18), t(19, 30), { createdAt: YESTERDAY(d), cancelledAt: t(16) });
    await event(s, f2.id, t(18), t(19, 30), { createdAt: YESTERDAY(d), releasedAt: t(16) });
    const prima = ["14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30*", "19:30-21:00", "21:00-22:30", "22:30-23:00r"];
    const dopo = ["14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30", "19:30-21:00", "21:00-22:30", "22:30-23:00r"];
    for (const field of [f, f2]) {
      expect(fmt(await fieldGrid(db, field.id, from, to, { now: t(15, 50) }))).toEqual(prima);
      for (const now of [t(16, 10), t(20)]) expect(fmt(await fieldGrid(db, field.id, from, to, { now }))).toEqual(dopo);
    }
  });

  it("fieldGrid su piu' giorni; exceptBookingId non riscrive il passato", async () => {
    const s = await w.structure();
    const f = await w.field(s.id);
    const d = 16;
    const bk = await booking(s, f.id, at(18, 0, day0(d + 1)), at(19, 30, day0(d + 1)), { createdAt: YESTERDAY(d) });
    const from = at(0, 0, day0(d));
    const to = at(0, 0, day0(d + 2));
    const g = await fieldGrid(db, f.id, from, to, { now: at(11, 0, day0(d - 1)) });
    expect(fmt(g)).toEqual([
      "14:00-15:30", "15:30-17:00", "17:00-18:30", "18:30-20:00", "20:00-21:30", "21:30-23:00",
      "14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30*", "19:30-21:00", "21:00-22:30", "22:30-23:00r",
    ]);
    // la prenotazione di domani tolta alle 16:40 di domani: lo slot partito 16:30-18:00 resta, poi in avanti da 18:00
    const now = at(16, 40, day0(d + 1));
    const g2 = await fieldGrid(db, f.id, at(0, 0, day0(d + 1)), to, { now, exceptBookingId: bk.id });
    expect(fmt(g2)).toEqual(["14:00-15:00r", "15:00-16:30", "16:30-18:00", "18:00-19:30", "19:30-21:00", "21:00-22:30", "22:30-23:00r"]);
  });

  it("fieldGrid a cavallo del cambio d'ora: slot interi di 90 minuti reali", async () => {
    const W: GridTimes = { openingTime: "00:00", closingTime: "06:00", timezone: TZ };
    const s = await w.structure();
    const f = await w.field(s.id);
    const len = (g: DaySlot[]) => g.map((x) => (+x.end - +x.start) / 60_000);
    const g = await fieldGrid(db, f.id, localToUtc(2026, 3, 28, 0, 0, TZ), localToUtc(2026, 3, 31, 0, 0, TZ), { times: W, anchors: [], now: new Date("2026-01-01T00:00:00Z") });
    expect(len(g)).toEqual([90, 90, 90, 90, 90, 90, 90, 30, 90, 90, 90, 90]);
    const h = await fieldGrid(db, f.id, localToUtc(2026, 10, 24, 0, 0, TZ), localToUtc(2026, 10, 27, 0, 0, TZ), { times: W, anchors: [], now: new Date("2026-01-01T00:00:00Z") });
    expect(len(h)).toEqual([90, 90, 90, 90, 90, 90, 90, 90, 60, 90, 90, 90, 90]);
    expect(h.filter((x) => x.remnant).map((x) => +x.end - +x.start)).toEqual([60 * 60_000]);
  });

  describe("spostamenti veri (richiesta e accettazione)", () => {
    const player = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
    async function booked(day: number) {
      const s = await w.structure();
      const f = await w.field(s.id);
      const f2 = await w.field(s.id, { priceCents: 9500 });
      const start = slot(day, 20);
      await delegate(s, f.id, start);
      const p = await w.player({ order: [f.id], auto: true });
      const b = (await bookingOfSearch((await search(p.id, start)).id))!;
      return { s, f, f2, p, b, start };
    }
    type X = Awaited<ReturnType<typeof booked>>;
    /** Il gestore propone, il giocatore accetta. */
    const moveByGestore = async (x: X, start: Date, fieldId?: string) => {
      const r = await requestMove({ bookingId: x.b.id, startAt: start, fieldId, oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) });
      expect(r.status).toBe("requested");
      expect(await answerMoveRequest({ requestId: (r as { requestId: string }).requestId, answer: "accept", actor: player(x.p.id) })).toEqual({ status: "accepted" });
    };
    /** Il giocatore chiede, il gestore accetta. */
    const moveByPlayer = async (x: X, start: Date) => {
      const r = await requestMove({ bookingId: x.b.id, startAt: start, actor: player(x.p.id) });
      expect(r.status).toBe("requested");
      expect(await answerMoveRequest({ requestId: (r as { requestId: string }).requestId, answer: "accept", actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "accepted" });
    };
    const load = (fieldId: string) => loadAnchors(db, fieldId, new Date(Date.now() - 3600_000), new Date(Date.UTC(2037, 6, 1)));
    const resolvedAts = async (bookingId: string) =>
      (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, bookingId))).filter((r) => r.status === "accepted").sort((a, b) => +a.resolvedAt! - +b.resolvedAt!).map((r) => r.resolvedAt!);

    it("da un campo all'altro: partenza sul campo A fino all'accettazione, arrivo sul campo B da allora", async () => {
      const x = await booked(10);
      await moveByGestore(x, x.start, x.f2.id);
      const [r1] = await resolvedAts(x.b.id);
      const onA = await load(x.f.id);
      expect(onA).toHaveLength(1);
      expect(onA[0]).toMatchObject({ bookingId: x.b.id, knownUntil: r1 });
      expect(+onA[0]!.start).toBe(+x.start);
      const onB = await load(x.f2.id);
      expect(onB).toHaveLength(1);
      expect(onB[0]).toMatchObject({ bookingId: x.b.id, knownUntil: null });
      expect(+onB[0]!.knownFrom).toBe(+r1!);
    });

    it("spostamento in catena: tre posizioni, ognuna nota fra due accettazioni", async () => {
      const x = await booked(11);
      await moveByGestore(x, x.start, x.f2.id);
      await moveByPlayer(x, slot(11, 22)); // ora sul campo B
      const [r1, r2] = await resolvedAts(x.b.id);
      const onA = await load(x.f.id);
      expect(onA.map((a) => [+a.start, +a.knownUntil!])).toEqual([[+x.start, +r1!]]);
      const onB = (await load(x.f2.id)).sort((a, b) => +a.start - +b.start);
      expect(onB.map((a) => [+a.start, +a.knownFrom, a.knownUntil ? +a.knownUntil : null])).toEqual([
        [+x.start, +r1!, +r2!],
        [+slot(11, 22), +r2!, null],
      ]);
    });

    it("spostata e poi annullata: l'ultima posizione finisce all'annullamento", async () => {
      const x = await booked(12);
      await moveByGestore(x, x.start, x.f2.id);
      expect((await cancelBookingByPlayer({ bookingId: x.b.id, userId: x.p.id, actor: player(x.p.id) })).status).toBe("cancelled");
      const [row] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id));
      const onB = await load(x.f2.id);
      expect(onB).toHaveLength(1);
      expect(+onB[0]!.knownUntil!).toBe(+row!.cancelledAt!);
      expect(await load(x.f.id)).toHaveLength(1);
    });

    it("stesso campo, un altro giorno: due posizioni sul campo, vecchia fino all'accettazione e nuova da allora", async () => {
      const x = await booked(13);
      await moveByPlayer(x, slot(14, 20));
      const [r1] = await resolvedAts(x.b.id);
      const a = (await load(x.f.id)).sort((p, q) => +p.start - +q.start);
      expect(a.map((y) => [+y.start, +y.knownFrom, y.knownUntil ? +y.knownUntil : null])).toEqual([
        [+x.start, +x.b.createdAt, +r1!],
        [+slot(14, 20), +r1!, null],
      ]);
    });
  });
});

describe("scarto fra l'orologio del DB e quello dell'applicazione (Trello #117)", () => {
  it("un'ancora con knownFrom di poco dopo now e' nota adesso; una davvero futura no", () => {
    const now = at(10);
    const skewed = anchor(at(18), at(19, 30), { bookingId: "b", knownFrom: new Date(+now + 20) });
    expect(fmt(anchoredGridForDay(DAY, T, [skewed], now))).toEqual(fmt(segment(bounds().open, bounds().close, [skewed])));
    const future = anchor(at(18), at(19, 30), { bookingId: "b", knownFrom: new Date(+now + 3600_000) });
    expect(fmt(anchoredGridForDay(DAY, T, [future], now))).toEqual(fmt(segment(bounds().open, bounds().close, [])));
  });
});

describe("giorno intero (Trello #122)", () => {
  it("con una giornata che non e' un multiplo di 90' (14:00-23:30) solo apertura-chiusura e' un giorno intero", () => {
    const H: GridTimes = { ...T, closingTime: "23:30" };
    const next = { year: 2037, month: 6, day: 11 };
    const part = { from: at(14), to: at(23) };
    const whole = { from: at(14), to: at(23, 30) };
    const tomorrow = { from: at(14, 0, next), to: at(23, 30, next) };
    expect(isWholeDay(part, H)).toBe(false);
    expect(isWholeDay(whole, H)).toBe(true);
    // la fascia non si fonde col giorno intero dopo: 23:00-23:30 resta aperto
    expect(mergeRanges([part, tomorrow], H)).toEqual([part, tomorrow]);
    expect(mergeRanges([whole, tomorrow], H)).toEqual([{ from: whole.from, to: tomorrow.to }]);
  });
});
