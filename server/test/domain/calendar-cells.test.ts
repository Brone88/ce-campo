/**
 * Trello #123: il calendario del gestore e' fatto di celle da mezz'ora allineate a :00/:30 (`getCalendar`, modo `cells`);
 * «Segna disponibile» scrive intervalli esatti allineati alla mezz'ora, di qualunque lunghezza, anche una sola cella.
 */
import { and, eq } from "drizzle-orm";
import { DelegationSpecSchema } from "@cecampo/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fieldsCalendar, getCalendar, openSlots, previewOpenSlots, recordExternalEvent, closeStructure, type OpenPreview } from "../../src/domain";
import { localToUtc } from "../../src/domain/time";
import { World, closeDb, db, gestoreActor, insertBooking, migrateOnce, plus, resetConfig, schema, search, slot } from "./helpers";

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
  const f = await w.field(s.id);
  return { s, f, actor: gestoreActor(s.gestoreId) };
};
const cal = async (x: Awaited<ReturnType<typeof setup>>, day = DAY) => getCalendar(x.s.id, x.f.id, slot(day, 0), slot(day + 1, 0));
const cellAt = (v: Awaited<ReturnType<typeof getCalendar>>, h: number, m = 0, day = DAY) => v.slots.find((c) => +c.startAt === +slot(day, h, m))!;
const prev = async (sid: string, spec: Parameters<typeof previewOpenSlots>[1], o: Parameters<typeof previewOpenSlots>[2] = {}) => {
  const p = await previewOpenSlots(sid, spec, o);
  if ("error" in p) throw new Error(p.error);
  return p as OpenPreview;
};
const rows = (fieldId: string) => db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, fieldId), eq(schema.slotStates.state, "VERIFIED_FREE")));
const range = (x: Awaited<ReturnType<typeof setup>>, a: Date, b?: Date) => ({ fieldId: x.f.id, startAt: a, ...(b ? { endAt: b } : {}) });

describe("calendario a celle da mezz'ora", () => {
  it("1. una cella per mezz'ora da apertura a chiusura, tutte da verificare, nessun avanzo", async () => {
    const x = await setup();
    const v = await cal(x);
    expect(v.slots).toHaveLength(18);
    expect(v.slots.map((c) => hm(c.startAt))[0]).toBe("14:00");
    expect(hm(v.slots.at(-1)!.endAt)).toBe("23:00");
    expect(v.slots.every((c) => +c.endAt - +c.startAt === 30 * 60_000 && c.state === "UNKNOWN" && !c.remnant)).toBe(true);
  });

  it("2. Disponibile solo se le righe aperte coprono la cella intera; una cella sola si apre", async () => {
    const x = await setup();
    const r = await openSlots(x.s.id, { kind: "multi", slots: [range(x, slot(DAY, 18), slot(DAY, 18, 30))] }, x.actor);
    expect(r.status).toBe("applied");
    let v = await cal(x);
    expect(v.slots.filter((c) => c.state === "VERIFIED_FREE").map((c) => hm(c.startAt))).toEqual(["18:00"]);
    // una riga che copre solo meta' della cella 19:00 non la rende Disponibile
    await db.insert(schema.slotStates).values({ fieldId: x.f.id, startAt: slot(DAY, 19, 15), endAt: slot(DAY, 19, 45), state: "VERIFIED_FREE", source: "opened" });
    v = await cal(x);
    expect(cellAt(v, 19).state).toBe("UNKNOWN");
    expect(cellAt(v, 19, 30).state).toBe("UNKNOWN");
  });

  it("3. prenotazione non allineata (18:15-19:45): tocca quattro celle, con gli orari veri", async () => {
    const x = await setup();
    const { id } = await insertBooking(w, x.s, x.f.id, slot(DAY, 18, 15), 90);
    const v = await cal(x);
    const booked = v.slots.filter((c) => c.state === "BOOKED");
    expect(booked.map((c) => hm(c.startAt))).toEqual(["18:00", "18:30", "19:00", "19:30"]);
    expect(booked.every((c) => c.bookingId === id && +c.bookingStartAt! === +slot(DAY, 18, 15) && +c.bookingEndAt! === +slot(DAY, 19, 45) && c.externalEventIds.length === 0)).toBe(true);
  });

  it("4. occupazione non allineata (18:15-19:00): due celle con lo stesso id; precedenza prenotazione > esterno > chiuso > disponibile", async () => {
    const x = await setup();
    await openSlots(x.s.id, { kind: "multi", slots: [range(x, slot(DAY, 16), slot(DAY, 20))] }, x.actor);
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(DAY, 18, 15), to: slot(DAY, 19), actor: x.actor } as never);
    expect(ev.status).toBe("applied");
    let v = await cal(x);
    expect(cellAt(v, 17, 30).state).toBe("VERIFIED_FREE");
    const busy = v.slots.filter((c) => c.state === "EXTERNAL_BUSY");
    expect(busy.map((c) => hm(c.startAt))).toEqual(["18:00", "18:30"]);
    expect(new Set(busy.flatMap((c) => c.externalEventIds)).size).toBe(1);
    expect(v.externalEvents).toHaveLength(1);
    // una chiusura sulla stessa cella perde contro l'esterno; una prenotazione vince su tutto
    await closeStructure({ structureId: x.s.id, ranges: [{ from: slot(DAY, 18), to: slot(DAY, 20) }], actor: x.actor } as never);
    await insertBooking(w, x.s, x.f.id, slot(DAY, 19, 30), 90);
    v = await cal(x);
    expect(cellAt(v, 18).state).toBe("EXTERNAL_BUSY");
    expect(cellAt(v, 19).state).toBe("CLOSED");
    expect(cellAt(v, 19, 30).state).toBe("BOOKED");
  });

  it("5. un evento fuori dagli orari di gioco allarga il giorno; i giorni senza eventi restano 14:00-23:00", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 22), 120); // finisce a mezzanotte
    const v = await cal(x);
    expect(hm(v.slots[0]!.startAt)).toBe("14:00");
    expect(v.slots.at(-1)!.endAt).toEqual(slot(DAY + 1, 0));
    expect(cellAt(v, 23, 30).state).toBe("BOOKED");
    const other = await getCalendar(x.s.id, x.f.id, slot(DAY + 1, 0), slot(DAY + 2, 0));
    expect(other.slots).toHaveLength(18);
  });

  it("5b. la coda di qualcosa iniziato il giorno prima non allarga il giorno dopo (#146)", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 23), 90); // 23:00-00:30
    const next = await getCalendar(x.s.id, x.f.id, slot(DAY + 1, 0), slot(DAY + 2, 0));
    expect(next.slots).toHaveLength(18);
    expect(hm(next.slots[0]!.startAt)).toBe("14:00");
    // il giorno in cui inizia si allarga fino alla fine vera
    const day = await cal(x);
    expect(day.slots.at(-1)!.endAt).toEqual(slot(DAY + 1, 0));
  });

  it("6. fieldsCalendar (agente) resta sulla griglia ancorata e non propone inizi diversi da :00/:30", async () => {
    const x = await setup();
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(DAY, 14), to: slot(DAY, 15, 15), actor: x.actor } as never);
    const [c] = await fieldsCalendar([{ id: x.f.id, name: x.f.name, structureId: x.s.id }], () => ({ from: slot(DAY, 0), to: slot(DAY + 1, 0) }));
    const free = c!.slots.filter((s) => s.state === "UNKNOWN");
    expect(free.length).toBeGreaterThan(0);
    expect(free.every((s) => ["00", "30"].includes(hm(s.startAt).slice(3)))).toBe(true);
    expect(c!.slots.some((s) => s.state === "EXTERNAL_BUSY")).toBe(true);
    // l'occupazione 14:00-15:15 e' allargata a 15:30: il primo slot libero parte alle 15:30
    expect(hm(free[0]!.startAt)).toBe("15:30");
  });

  it("6b. uno slot ancora si mostra con gli orari veri, anche con due occupazioni vicine non allineate", async () => {
    const x = await setup();
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(DAY, 18, 15), to: slot(DAY, 19), actor: x.actor } as never);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(DAY, 19), to: slot(DAY, 19, 45), actor: x.actor } as never);
    const [c] = await fieldsCalendar([{ id: x.f.id, name: x.f.name, structureId: x.s.id }], () => ({ from: slot(DAY, 0), to: slot(DAY + 1, 0) }));
    const busy = c!.slots.filter((s) => s.state === "EXTERNAL_BUSY").map((s) => `${hm(s.startAt)}-${hm(s.endAt)}`);
    expect(busy).toEqual(["18:15-19:00", "19:00-19:45"]);
    // gli slot liberi dopo restano alla mezz'ora
    expect(c!.slots.filter((s) => s.state === "UNKNOWN").every((s) => ["00", "30"].includes(hm(s.startAt).slice(3)))).toBe(true);
  });
});

describe("«Segna disponibile» a mezz'ore", () => {
  it("7. intervalli di qualunque lunghezza: una cella, due intervalli, tratti contigui in una riga sola", async () => {
    const x = await setup();
    const spec = { kind: "multi" as const, slots: [range(x, slot(DAY, 18), slot(DAY, 18, 30)), range(x, slot(DAY, 18, 30), slot(DAY, 19)), range(x, slot(DAY, 21), slot(DAY, 22, 30))] };
    const p = await prev(x.s.id, spec);
    expect(p).toMatchObject({ included: 5, excluded: 0, includedMinutes: 150 });
    expect(p.slots).toHaveLength(2); // tratti contigui
    const r = await openSlots(x.s.id, spec, x.actor);
    expect(r.status).toBe("applied");
    const open = (await rows(x.f.id)).map((q) => `${hm(q.startAt)}-${hm(q.endAt)}`).sort();
    expect(open).toEqual(["18:00-19:00", "21:00-22:30"]);
  });

  it("8. un estremo non allineato e' not_half_hour (anteprima e scrittura), niente scritto; senza endAt una partita", async () => {
    const x = await setup();
    for (const [a, b] of [[slot(DAY, 18, 15), slot(DAY, 19)], [slot(DAY, 18), slot(DAY, 18, 45)]] as const) {
      expect(await previewOpenSlots(x.s.id, { kind: "multi", slots: [range(x, a, b)] })).toEqual({ error: "not_half_hour" });
      expect(await openSlots(x.s.id, { kind: "multi", slots: [range(x, slot(DAY, 20), slot(DAY, 21)), range(x, a, b)] }, x.actor)).toEqual({ status: "rejected", reason: "not_half_hour" });
    }
    expect(await previewOpenSlots(x.s.id, { kind: "single", fieldId: x.f.id, startAt: slot(DAY, 18, 10) })).toEqual({ error: "not_half_hour" });
    expect(await rows(x.f.id)).toHaveLength(0);
    const p = await prev(x.s.id, { kind: "single", fieldId: x.f.id, startAt: slot(DAY, 18) });
    expect(p).toMatchObject({ included: 3, includedMinutes: 90 });
  });

  it("9. intervallo da/a: ritagliato sugli orari di gioco, UNA riga; conteggi in mezz'ore e minuti", async () => {
    const x = await setup();
    const spec = { kind: "multiple" as const, fieldId: x.f.id, from: slot(DAY, 13), to: slot(DAY, 16) };
    const p = await prev(x.s.id, spec);
    expect(p).toMatchObject({ included: 4, includedMinutes: 120 });
    expect((await openSlots(x.s.id, spec, x.actor)).status).toBe("applied");
    const open = await rows(x.f.id);
    expect(open.map((q) => `${hm(q.startAt)}-${hm(q.endAt)}`)).toEqual(["14:00-16:00"]);
    // ripetuto: tutto gia' aperto
    expect(await previewOpenSlots(x.s.id, spec)).toMatchObject({ included: 0, excluded: 4 });
  });

  it("10. prenotazione dentro l'intervallo senza overwrite: le sue mezz'ore sono escluse, le altre si aprono", async () => {
    const x = await setup();
    await insertBooking(w, x.s, x.f.id, slot(DAY, 18), 90);
    const p = await prev(x.s.id, { kind: "multi", slots: [range(x, slot(DAY, 17, 30), slot(DAY, 20))] });
    expect(p).toMatchObject({ included: 2, excluded: 3 });
    expect(p.slots.filter((s) => s.reason === "booked")).toHaveLength(1);
  });

  it("11. ricorrenza: scrive la fascia esatta ogni giorno; orari non alla mezz'ora rifiutati; step di 30 minuti", async () => {
    const x = await setup();
    const day = "2037-06-06";
    const rec = (fromTime: string, toTime: string) => ({ kind: "recurring" as const, fieldId: x.f.id, weekdays: [6], fromTime, toTime, periodFrom: day, periodTo: "2037-06-13" });
    expect(await previewOpenSlots(x.s.id, rec("18:15", "21:30"))).toEqual({ error: "not_half_hour" });
    const p = await prev(x.s.id, rec("18:00", "21:30"));
    expect(p).toMatchObject({ included: 14, includedMinutes: 420 });
    expect((await openSlots(x.s.id, rec("18:00", "21:30"), x.actor)).status).toBe("applied");
    expect((await rows(x.f.id)).map((q) => `${hm(q.startAt)}-${hm(q.endAt)}`)).toEqual(["18:00-21:30", "18:00-21:30"]);
    // passi di 30': 18:30-19:00 vale, 18:45 no
    const y = await setup();
    const half = { ...rec("18:30", "19:00"), fieldId: y.f.id };
    expect(await prev(y.s.id, half)).toMatchObject({ included: 2, includedMinutes: 60 }); // due sabati, una mezz'ora ciascuno
    expect(await previewOpenSlots(x.s.id, rec("18:30", "19:15"))).toEqual({ error: "not_half_hour" });
  });

  it("12. il limite di 500 intervalli e' dello schema condiviso; il dominio apre un giorno intero in una riga; oltre 400 giorni period_too_long", async () => {
    const mk = (n: number) => ({ kind: "multi", fieldId: undefined, slots: Array.from({ length: n }, () => ({ fieldId: "3f6a1c64-0b5e-4c1e-9a53-6a1f0d3c2b10", startAt: slot(DAY, 18).toISOString(), endAt: slot(DAY, 18, 30).toISOString() })) });
    expect(DelegationSpecSchema.safeParse(mk(500)).success).toBe(true);
    expect(DelegationSpecSchema.safeParse(mk(501)).success).toBe(false);
    const x = await setup();
    const spec = { kind: "multiple" as const, fieldId: x.f.id, from: slot(DAY, 14), to: slot(DAY, 23) };
    expect(await prev(x.s.id, spec)).toMatchObject({ included: 18, includedMinutes: 540 });
    await openSlots(x.s.id, spec, x.actor);
    expect(await rows(x.f.id)).toHaveLength(1);
    const v = await cal(x);
    expect(v.slots.every((c) => c.state === "VERIFIED_FREE")).toBe(true);
    expect(await previewOpenSlots(x.s.id, { kind: "multi", slots: [range(x, slot(0, 14), slot(401, 23))] })).toEqual({ error: "period_too_long" });
  });
});

describe("celle: verifiche, blocchi, overwrite, ora legale", () => {
  it("13. CHECKING: le celle sotto una verifica in corso sono da verificare con checking, le altre no", async () => {
    const x = await setup();
    const p = await w.player({ order: [x.f.id] });
    await search(p.id, slot(DAY, 20));
    const v = await cal(x);
    expect([[20, 0], [20, 30], [21, 0]].every(([h, m]) => cellAt(v, h!, m).checking)).toBe(true);
    expect(cellAt(v, 21, 30).checking).toBe(false);
    expect(cellAt(v, 19, 30).checking).toBe(false);
    expect(cellAt(v, 20).state).toBe("UNKNOWN");
  });

  it("14. blocco di spostamento: batte esterno e chiuso sulla stessa cella", async () => {
    const x = await setup();
    await db.insert(schema.externalEvents).values([
      { structureId: x.s.id, fieldId: x.f.id, startAt: slot(DAY, 19), endAt: slot(DAY, 20), kind: "closed", source: "gestore" },
      { structureId: x.s.id, fieldId: x.f.id, startAt: slot(DAY, 19, 30), endAt: slot(DAY, 20, 30), kind: "busy", source: "move_hold" },
      { structureId: x.s.id, fieldId: x.f.id, startAt: slot(DAY, 20), endAt: slot(DAY, 21), kind: "busy", source: "gestore" },
    ]);
    const v = await cal(x);
    expect(cellAt(v, 19).state).toBe("CLOSED");
    expect(cellAt(v, 19, 30).state).toBe("EXTERNAL_BUSY"); // blocco sopra la chiusura
    expect(cellAt(v, 20).state).toBe("EXTERNAL_BUSY"); // blocco sopra l'esterno
    const hold = v.externalEvents.find((e) => e.source === "move_hold")!;
    expect(cellAt(v, 19, 30).externalEventIds).toEqual([hold.id]);
    expect(cellAt(v, 20).externalEventIds).toEqual([hold.id]);
    expect(cellAt(v, 20, 30).externalEventIds).toHaveLength(1);
    expect(cellAt(v, 20, 30).externalEventIds).not.toContain(hold.id);
  });

  it("15. overwrite da una cella sola: tocca una prenotazione (codice, annullata) e taglia un'occupazione", async () => {
    const x = await setup();
    const bk = await insertBooking(w, x.s, x.f.id, slot(DAY, 18), 90);
    const one = { kind: "multi" as const, slots: [range(x, slot(DAY, 18, 30), slot(DAY, 19))] };
    const pv = await prev(x.s.id, one, { overwrite: true });
    expect(pv).toMatchObject({ included: 1, bookings: 1, previewToken: expect.any(String) });
    expect(await openSlots(x.s.id, one, x.actor, { overwrite: true })).toMatchObject({ status: "rejected", reason: "preview_required" });
    const r = await openSlots(x.s.id, one, x.actor, { overwrite: true, previewToken: pv.previewToken });
    expect(r).toMatchObject({ status: "applied", cancelledBookingIds: [bk.id] });
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, bk.id)))[0]!.status).toBe("CANCELLED");
    expect((await rows(x.f.id)).map((q) => `${hm(q.startAt)}-${hm(q.endAt)}`)).toEqual(["18:30-19:00"]);

    const y = await setup();
    await recordExternalEvent({ structureId: y.s.id, fieldId: y.f.id, from: slot(DAY, 17), to: slot(DAY, 19), actor: y.actor } as never);
    const cut = { kind: "multi" as const, slots: [range(y, slot(DAY, 18), slot(DAY, 18, 30))] };
    expect((await openSlots(y.s.id, cut, y.actor, { overwrite: true })).status).toBe("applied");
    const live = (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, y.f.id))).filter((e) => !e.releasedAt).map((e) => `${hm(e.startAt)}-${hm(e.endAt)}`).sort();
    expect(live).toEqual(["17:00-18:00", "18:30-19:00"]);
  });

  it("16. una cella gia' iniziata e' esclusa come past; la ripetizione con la stessa chiave risponde con gli stessi minuti", async () => {
    const x = await setup();
    const spec = { kind: "multi" as const, slots: [range(x, slot(DAY, 18), slot(DAY, 19))] };
    const p = await prev(x.s.id, spec, { now: plus(slot(DAY, 18), 5) });
    expect(p).toMatchObject({ included: 1, excluded: 1, includedMinutes: 30, excludedMinutes: 30 });
    expect(p.slots.find((s) => s.reason === "past")!.startAt).toEqual(slot(DAY, 18));
    const key = `k-${Math.random()}`;
    const first = await openSlots(x.s.id, spec, x.actor, { idempotencyKey: key });
    const again = await openSlots(x.s.id, spec, x.actor, { idempotencyKey: key });
    expect(first.status).toBe("applied");
    expect(again).toMatchObject({ status: "duplicate", preview: { included: 2, includedMinutes: 60 } });
  });

  it("17. giorno dell'ora legale (29 marzo 2037): celle contigue da mezz'ora, tutte allineate", async () => {
    const x = await setup();
    const from = localToUtc(2037, 3, 29, 0, 0, TZ);
    const to = localToUtc(2037, 3, 30, 0, 0, TZ);
    await insertBooking(w, x.s, x.f.id, localToUtc(2037, 3, 29, 1, 0, TZ), 120); // 01:00-03:00 lo salta: la prenotazione dura 2 ore vere
    const v = await getCalendar(x.s.id, x.f.id, from, to);
    expect(hm(v.slots[0]!.startAt)).toBe("01:00");
    expect(hm(v.slots.at(-1)!.endAt)).toBe("23:00");
    expect(v.slots.every((c, i) => +c.endAt - +c.startAt === 1_800_000 && (i === 0 || +v.slots[i - 1]!.endAt === +c.startAt) && ["00", "30"].includes(hm(c.startAt).slice(3)))).toBe(true);
    expect(v.slots.filter((c) => c.state === "BOOKED")).toHaveLength(4);
  });
});
