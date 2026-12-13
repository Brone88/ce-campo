/** Trello #129 (D58): calendario per formato di una struttura, visto dal giocatore (`playerCalendar`). */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { playerCalendar } from "../../src/domain";
import { World, closeDb, db, insertBooking, migrateOnce, resetConfig, schema, search, slot } from "./helpers";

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

const DAY = 5; // sabato 2037-06-06; la sua settimana parte lunedi' 2037-06-01
const WEEK = "2037-06-01";
const NOW = new Date(Date.UTC(2037, 4, 1)); // prima della settimana
const TZ = "Europe/Rome";
const hm = (iso: string) => new Intl.DateTimeFormat("it-IT", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const free = (fieldId: string, from: Date, to: Date) => db.insert(schema.slotStates).values({ fieldId, startAt: from, endAt: to, state: "VERIFIED_FREE", source: "opened" });
const setup = async (fieldsN = 2) => {
  const s = await w.structure();
  const fs = [];
  for (let i = 0; i < fieldsN; i++) fs.push(await w.field(s.id));
  return { s, fs };
};
const cal = async (id: string, now = NOW) => {
  const c = await playerCalendar(id, 5, WEEK, now);
  if (!c || !c.visible) throw new Error("calendar not visible");
  return c;
};
const stateAt = (c: Awaited<ReturnType<typeof cal>>, h: number, m = 0, day = DAY) => c.starts.find((x) => x.startAt === slot(day, h, m).toISOString())?.state;

describe("playerCalendar", () => {
  it("un campo libero su due: Disponibile; senza righe aperte: da chiedere", async () => {
    const x = await setup();
    await free(x.fs[0]!.id, slot(DAY, 18), slot(DAY, 19, 30));
    const c = await cal(x.s.id);
    expect(stateAt(c, 18)).toBe("available");
    expect(stateAt(c, 18, 30)).toBe("ask");
    expect(stateAt(c, 17, 30)).toBe("ask");
    expect(c.timezone).toBe(TZ);
    expect(c.week).toBe(WEEK);
    expect(Object.keys(c.starts[0]!).sort()).toEqual(["startAt", "state"]);
  });

  it("occupato solo se OGNI campo ha una mezz'ora prenotata, occupata o chiusa nella finestra", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.fs[0]!.id, slot(DAY, 18), 90);
    expect(stateAt(await cal(x.s.id), 18)).toBe("ask"); // l'altro campo non si sa
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.fs[1]!.id, startAt: slot(DAY, 19), endAt: slot(DAY, 20), kind: "busy", source: "gestore" });
    expect(stateAt(await cal(x.s.id), 18)).toBe("busy"); // 19:00-20:00 tocca la finestra 18:00-19:30
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.fs[1]!.id, startAt: slot(DAY, 20, 30), endAt: slot(DAY, 21), kind: "closed", source: "gestore" });
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.fs[0]!.id, startAt: slot(DAY, 20, 30), endAt: slot(DAY, 21), kind: "closed", source: "gestore" });
    expect(stateAt(await cal(x.s.id), 20)).toBe("busy");
  });

  it("finestra libera solo in parte: da chiedere; libera ma con un'occupazione dentro: non disponibile", async () => {
    const x = await setup(1);
    await free(x.fs[0]!.id, slot(DAY, 18), slot(DAY, 19)); // due mezz'ore su tre
    expect(stateAt(await cal(x.s.id), 18)).toBe("ask");
    await free(x.fs[0]!.id, slot(DAY, 19), slot(DAY, 19, 30));
    expect(stateAt(await cal(x.s.id), 18)).toBe("available");
    await insertBooking(w, x.s, x.fs[0]!.id, slot(DAY, 19, 30), 60);
    expect(stateAt(await cal(x.s.id), 18)).toBe("available"); // 18:00-19:30 non tocca la prenotazione delle 19:30
    expect(stateAt(await cal(x.s.id), 18, 30)).toBe("busy");
  });

  it("verifica in corso: da chiedere, senza rivelare altro", async () => {
    const x = await setup(1);
    const p = await w.player({ order: [x.fs[0]!.id], radiusKm: 48 });
    await search(p.id, slot(DAY, 18));
    const c = await cal(x.s.id);
    expect(stateAt(c, 18)).toBe("ask");
    expect(stateAt(c, 18, 30)).toBe("ask");
  });

  it("inizi passati omessi; gli inizi arrivano a chiusura-90' (21:30 con chiusura 23:00)", async () => {
    const x = await setup(1);
    const now = new Date(slot(DAY, 17, 30).getTime() - 1000);
    const c = await cal(x.s.id, now);
    const sat = c.starts.filter((s) => hm(s.startAt) && new Date(s.startAt) >= slot(DAY, 0) && new Date(s.startAt) < slot(DAY + 1, 0));
    expect(hm(sat[0]!.startAt)).toBe("17:30");
    expect(hm(sat.at(-1)!.startAt)).toBe("21:30");
    expect(c.starts.every((s) => new Date(s.startAt) > now)).toBe(true);
    // la settimana passata e' vuota
    expect((await cal(x.s.id, new Date(slot(DAY + 3, 0)))).starts.filter((s) => new Date(s.startAt) < slot(DAY + 3, 0))).toEqual([]);
  });

  it("chiusura a mezzanotte: l'ultimo inizio e' 22:30", async () => {
    const x = await setup(1);
    await db.update(schema.structures).set({ closingTime: "00:00" }).where(eq(schema.structures.id, x.s.id));
    const c = await cal(x.s.id);
    const sat = c.starts.filter((s) => new Date(s.startAt) >= slot(DAY, 0) && new Date(s.startAt) < slot(DAY + 1, 0));
    expect(hm(sat.at(-1)!.startAt)).toBe("22:30");
  });

  it("calendario spento: solo visible:false; struttura sconosciuta: null; senza campi del formato: nessun inizio", async () => {
    const x = await setup(1);
    expect((await playerCalendar(x.s.id, 8, WEEK, NOW))).toMatchObject({ visible: true, starts: [] });
    await db.update(schema.structures).set({ playerCalendarVisible: false }).where(eq(schema.structures.id, x.s.id));
    expect(await playerCalendar(x.s.id, 5, WEEK, NOW)).toEqual({ visible: false });
    expect(await playerCalendar("00000000-0000-4000-8000-000000000000", 5, WEEK, NOW)).toBeNull();
  });
});
