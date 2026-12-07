/**
 * Trello #122: la chiusura "00:00" e' la mezzanotte di fine giornata (le 00:00 del giorno dopo), non l'inizio del giorno.
 * Calendario, chiusure di giorno intero, «Segna disponibile» (celle e ricorrenze) e griglia ancorata arrivano fino a mezzanotte.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dayRange, getCalendar, openSlots, previewOpenSlots, type OpenPreview } from "../../src/domain";
import { isWholeDay, mergeRanges } from "../../src/domain/closure";
import { anchoredGridForDay, dayBounds } from "../../src/domain/grid";
import { recurrenceDays } from "../../src/domain/recurrence";
import { localEndToUtc, localToUtc } from "../../src/domain/time";
import { World, closeDb, db, gestoreActor, migrateOnce, resetConfig, schema, slot } from "./helpers";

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
const DAY = 5; // sabato 2037-06-06
const hm = (d: Date) => new Intl.DateTimeFormat("it-IT", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
const setup = async () => {
  const s = await w.structure();
  await db.update(schema.structures).set({ closingTime: "00:00" }).where(eq(schema.structures.id, s.id));
  const f = await w.field(s.id);
  return { s, f, actor: gestoreActor(s.gestoreId), times: { openingTime: "14:00", closingTime: "00:00", timezone: TZ } };
};

describe("chiusura 00:00 = mezzanotte di fine giornata", () => {
  it("localEndToUtc: 00:00 e' il giorno dopo, anche nei giorni del cambio d'ora (23 e 25 ore)", () => {
    const day = (y: number, m: number, d: number) => ({ year: y, month: m, day: d });
    expect(+localEndToUtc(day(2037, 6, 6), "00:00", TZ)).toBe(+localToUtc(2037, 6, 7, 0, 0, TZ));
    expect(+localEndToUtc(day(2037, 6, 6), "23:30", TZ)).toBe(+localToUtc(2037, 6, 6, 23, 30, TZ));
    // 29/3/2037: 23 ore, 25/10/2037: 25 ore
    const w1 = dayBounds(day(2037, 3, 29), { openingTime: "00:00", closingTime: "00:00", timezone: TZ })!;
    expect((+w1.close - +w1.open) / 3600_000).toBe(23);
    const w2 = dayBounds(day(2037, 10, 25), { openingTime: "00:00", closingTime: "00:00", timezone: TZ })!;
    expect((+w2.close - +w2.open) / 3600_000).toBe(25);
    // la sera del cambio d'ora: 14:00-00:00
    const w3 = dayBounds(day(2037, 3, 29), { openingTime: "14:00", closingTime: "00:00", timezone: TZ })!;
    expect((+w3.close - +w3.open) / 3600_000).toBe(10);
  });

  it("calendario: le celle arrivano a 23:30-00:00 e nessuna oltre", async () => {
    const x = await setup();
    const v = await getCalendar(x.s.id, x.f.id, slot(DAY, 0), slot(DAY + 1, 0));
    expect(v.slots).toHaveLength(20);
    expect(hm(v.slots[0]!.startAt)).toBe("14:00");
    expect(hm(v.slots.at(-1)!.startAt)).toBe("23:30");
    expect(+v.slots.at(-1)!.endAt).toBe(+slot(DAY + 1, 0));
    expect(v.slots.every((c) => c.endAt <= slot(DAY + 1, 0))).toBe(true);
  });

  it("giorno intero: dayRange arriva a mezzanotte e isWholeDay lo riconosce (anche su piu giorni)", async () => {
    const x = await setup();
    const r = dayRange("2037-06-06", x.times)!;
    expect(+r.from).toBe(+slot(DAY, 14));
    expect(+r.to).toBe(+slot(DAY + 1, 0));
    expect(isWholeDay(r, x.times)).toBe(true);
    const two = { from: r.from, to: dayRange("2037-06-07", x.times)!.to };
    expect(isWholeDay(two, x.times)).toBe(true);
    expect(isWholeDay({ from: r.from, to: slot(DAY, 22) }, x.times)).toBe(false);
  });

  it("nessuna chiusura «legacy»: 14:00-23:00 non e' un giorno intero e non si fonde col giorno dopo; 23:00-00:00 resta aperto", async () => {
    const x = await setup();
    const sat = { from: slot(DAY, 14), to: slot(DAY, 23) };
    expect(isWholeDay(sat, x.times)).toBe(false);
    const sun = dayRange("2037-06-07", x.times)!;
    const merged = mergeRanges([sat, sun], x.times);
    expect(merged.map((r) => `${+r.from}-${+r.to}`)).toEqual([`${+sat.from}-${+sat.to}`, `${+sun.from}-${+sun.to}`]);
    // un giorno intero vero dopo uno intero si fonde ancora
    const mon = dayRange("2037-06-08", x.times)!;
    expect(mergeRanges([sun, mon], x.times)).toHaveLength(1);
  });

  it("«Segna disponibile» sulla cella 23:30-00:00 e su 22:00-00:00", async () => {
    const x = await setup();
    const spec = (a: Date, b: Date) => ({ kind: "multi" as const, slots: [{ fieldId: x.f.id, startAt: a, endAt: b }] });
    const p = (await previewOpenSlots(x.s.id, spec(slot(DAY, 23, 30), slot(DAY + 1, 0)))) as OpenPreview;
    expect(p).toMatchObject({ included: 1, includedMinutes: 30 });
    expect((await openSlots(x.s.id, spec(slot(DAY, 22), slot(DAY + 1, 0)), x.actor)).status).toBe("applied");
    const rows = await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, x.f.id), eq(schema.slotStates.state, "VERIFIED_FREE")));
    expect(rows.map((q) => `${hm(q.startAt)}-${hm(q.endAt)}`)).toEqual(["22:00-00:00"]);
    const v = await getCalendar(x.s.id, x.f.id, slot(DAY, 0), slot(DAY + 1, 0));
    expect(v.slots.filter((c) => c.state === "VERIFIED_FREE").map((c) => hm(c.startAt))).toEqual(["22:00", "22:30", "23:00", "23:30"]);
  });

  it("ricorrenza con fine 00:00: l'intervallo finisce a mezzanotte del giorno stesso", async () => {
    const days = recurrenceDays({ weekdays: [6], fromTime: "22:00", toTime: "00:00", periodFrom: "2037-06-06", periodTo: "2037-06-13" }, TZ) as Array<{ start: Date; end: Date }>;
    expect(days.map((d) => `${+d.start === +slot(DAY, 22) ? "ok" : "no"}-${+d.end - +d.start}`)).toEqual(["ok-7200000", "no-7200000"]);
    const x = await setup();
    const spec = { kind: "recurring" as const, fieldId: x.f.id, weekdays: [6], fromTime: "22:00", toTime: "00:00", periodFrom: "2037-06-06", periodTo: "2037-06-13" };
    expect(await previewOpenSlots(x.s.id, spec)).toMatchObject({ included: 8, includedMinutes: 240 });
    expect((await openSlots(x.s.id, spec, x.actor)).status).toBe("applied");
  });

  it("griglia ancorata (proposte dell'agente): l'ultimo slot e' l'avanzo 23:00-00:00", () => {
    const g = anchoredGridForDay({ year: 2037, month: 6, day: 6 }, { openingTime: "14:00", closingTime: "00:00", timezone: TZ }, [], new Date());
    expect(+g.at(-1)!.end).toBe(+slot(DAY + 1, 0));
    expect(g.at(-1)!.remnant).toBe(true);
  });
});
