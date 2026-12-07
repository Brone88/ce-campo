/**
 * Trello #103 fase 2: «Aperto» (= VERIFIED_FREE). Una prenotazione non consuma lo slot aperto della griglia, la cancellazione lo
 * riapre, la liberazione di un'occupazione lo apre solo con `open`; un «Sì» fuori griglia resta consumabile; `reopenOptionsInTx`.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelBookingByPlayer,
  closeStructure,
  dayRange,
  getCalendar,
  recordExternalEvent,
  reopenClosure,
  removeExternalEvent,
  updateExternalEvent,
} from "../../src/domain";
import { anchoredGridForDay, onGrid } from "../../src/domain/grid";
import { carveOpenRows, reopenOptionsInTx } from "../../src/domain/slot-state";
import { cancelChecks, slotInfo, upsertSlot } from "../../src/domain/slots";
import { lockField, runTx } from "../../src/domain/tx";
import { localToUtc } from "../../src/domain/time";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { legacyReportConflict } from "./legacy-conflict";
import { World, answer, bookingOfSearch, checksFor, closeDb, db, delegate, gestoreActor, insertBooking, migrateOnce, plus, resetConfig, schema, search, slot } from "./helpers";

// un mondo per test: le ricerche non si allargano alle strutture degli altri test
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
  await w.cleanup();
  await closeDb();
});

const TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
const oneField = async () => {
  const s = await w.structure();
  const f = await w.field(s.id);
  return { s, f, actor: gestoreActor(s.gestoreId) };
};
const rowOf = async (fieldId: string, start: Date, end = plus(start, 90)) =>
  (await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, fieldId), eq(schema.slotStates.startAt, start), eq(schema.slotStates.endAt, end))))[0];
const stateAt = async (fieldId: string, start: Date, end = plus(start, 90)) => (await rowOf(fieldId, start, end))?.state;
const playerActor = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
const cancel = (userId: string, bookingId: string) => cancelBookingByPlayer({ bookingId, userId, actor: playerActor(userId), idempotencyKey: `c-${randomUUID()}` });

describe("onGrid (griglia senza ancore)", () => {
  it("1. on grid, off grid, last slot of the day and the two DST days (Europe/Rome)", () => {
    const at = (y: number, m: number, d: number, h: number, mi = 0) => localToUtc(y, m, d, h, mi, "Europe/Rome");
    for (const [y, m, d] of [[2037, 6, 10], [2037, 3, 29], [2037, 10, 25]] as const) {
      const grid = anchoredGridForDay({ year: y, month: m, day: d }, TIMES, [], new Date());
      expect(onGrid(grid, at(y, m, d, 14), at(y, m, d, 15, 30))).toBe(true);
      expect(onGrid(grid, at(y, m, d, 21, 30), at(y, m, d, 23))).toBe(true); // last slot of the day
      expect(onGrid(grid, at(y, m, d, 18), at(y, m, d, 19, 30))).toBe(false); // off grid
      expect(onGrid(grid, at(y, m, d, 14), at(y, m, d, 15))).toBe(false); // not 90 minutes
    }
  });
});

describe("booking and cancellation on «Aperto»", () => {
  it("2. a booking leaves the open grid slot open (version+1), the calendar shows BOOKED, the cancellation reopens it, the next search books with no check", async () => {
    const x = await oneField();
    const start = slot(1, 20);
    await delegate(x.s, x.f.id, start);
    const v0 = (await rowOf(x.f.id, start))!.version;
    const p = await w.player({ order: [x.f.id], auto: true });
    const sr = await search(p.id, start);
    const b = (await bookingOfSearch(sr.id))!;
    expect(b.snapshot).toMatchObject({ delegated: false });
    const after = (await rowOf(x.f.id, start))!;
    expect(after.state).toBe("VERIFIED_FREE");
    expect(after.version).toBe(v0 + 1);
    const cal = await getCalendar(x.s.id, x.f.id, start, plus(start, 90));
    expect(cal.slots.find((s) => s.startAt.getTime() === start.getTime())?.state).toBe("BOOKED");

    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    expect(await stateAt(x.f.id, start)).toBe("VERIFIED_FREE");
    const q = await w.player({ order: [x.f.id], auto: true });
    const sq = await search(q.id, start);
    expect(await bookingOfSearch(sq.id)).toBeDefined();
    expect(await checksFor(x.f.id, start)).toHaveLength(0);
  });

  it("3. a booking on a «Da verificare» slot, cancelled by the player: the slot becomes open", async () => {
    const x = await oneField();
    const start = slot(2, 20);
    const p = await w.player();
    const [b] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: p.id, structureId: x.s.id, fieldId: x.f.id, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
      .returning();
    expect(await rowOf(x.f.id, start)).toBeUndefined();
    expect(await cancel(p.id, b!.id)).toEqual({ status: "cancelled" });
    expect(await stateAt(x.f.id, start)).toBe("VERIFIED_FREE");
  });

  it("4. a «Sì» (21:00-22:30) booked: its row stays open (a booking never consumes), the other rows keep their state, the cancellation leaves it open", async () => {
    const x = await oneField();
    // 18:30 e 21:30 aperti, 20:00-21:30 no: l'intervallo 21:00-22:30 non e' coperto per intero e passa dalla verifica
    const g1 = slot(3, 18, 30);
    const g2 = slot(3, 21, 30);
    await delegate(x.s, x.f.id, g1);
    await delegate(x.s, x.f.id, g2);
    const off = slot(3, 21, 0);
    const p = await w.player({ order: [x.f.id], auto: true });
    await search(p.id, off);
    const check = (await checksFor(x.f.id, off))[0]!;
    expect((await answer(x.s, x.f.id, off, "yes")).status).toBe("applied");
    const b = (await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.f.id)))[0]!;
    expect(b.status).toBe("BOOKED");
    expect(check.id).toBeTruthy();
    expect(await stateAt(x.f.id, off)).toBe("VERIFIED_FREE");
    expect(await stateAt(x.f.id, g1)).toBe("VERIFIED_FREE");
    expect(await stateAt(x.f.id, g2)).toBe("VERIFIED_FREE");

    expect(await cancel(p.id, b.id)).toEqual({ status: "cancelled" });
    // la cancellazione riapre l'intervallo esatto liberato (anche fuori griglia): il giocatore dopo prenota senza verifica
    expect(await stateAt(x.f.id, off)).toBe("VERIFIED_FREE");
    const q = await w.player({ order: [x.f.id], auto: true });
    const sq = await search(q.id, off);
    expect(await bookingOfSearch(sq.id)).toBeDefined();
    expect(await checksFor(x.f.id, off)).toHaveLength(1);
  });

  it("5. a «Sì» that books at once: the booking is not delegated and there is at most the one notice", async () => {
    const x = await oneField();
    const start = slot(4, 20);
    const p = await w.player({ order: [x.f.id], auto: true });
    await search(p.id, start);
    expect((await answer(x.s, x.f.id, start, "yes")).status).toBe("applied");
    const b = (await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.f.id)))[0]!;
    expect(b.snapshot).toMatchObject({ delegated: false });
    const notices = await db.select().from(schema.notificationsOutbox).where(and(eq(schema.notificationsOutbox.kind, "booking.notice"), eq(schema.notificationsOutbox.bookingId, b.id)));
    expect(notices.length).toBeLessThanOrEqual(1);
    for (const n of notices) expect((n.payload as { informational?: boolean }).informational).toBe(false);
  });
});

describe("release of an occupation / closure", () => {
  it("6. with open: the grid slots fully freed become open, a remaining closure keeps CLOSED; without open: UNKNOWN; never DELEGATED_FREE", async () => {
    const x = await oneField();
    const a = slot(5, 18, 30);
    const b = slot(5, 20);
    const c = slot(5, 21, 30);
    for (const s of [a, b, c]) await delegate(x.s, x.f.id, s);
    // an old active delegation inserted by hand must not bring DELEGATED_FREE back
    const [d] = await db.insert(schema.delegations).values({ structureId: x.s.id, kind: "single", status: "active", rule: {} }).returning();
    await db.insert(schema.delegationSlots).values({ delegationId: d!.id, fieldId: x.f.id, startAt: b, endAt: plus(b, 90), status: "excluded", exclusionReason: "external:old" });

    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(5, 19), to: slot(5, 22), actor: x.actor });
    for (const s of [a, b, c]) expect(await stateAt(x.f.id, s)).toBe("EXTERNAL_BUSY");
    expect(await removeExternalEvent(ev.eventId!, x.actor, { open: true })).toMatchObject({ status: "applied", openedSlots: 6 });
    // si scrive UNA riga per il pezzo liberato (19:00-22:00); gli slot interamente dentro sono aperti per copertura, gli altri no
    expect(await stateAt(x.f.id, slot(5, 19), slot(5, 22))).toBe("VERIFIED_FREE");
    const kindOf = (start: Date) => runTx((cx) => slotInfo(cx.tx, x.f.id, start, plus(start, 90))).then((i) => i.kind);
    // le parti delle righe aperte fuori dall'occupazione (18:30-19:00, 22:00-23:00) erano rimaste aperte: con il pezzo liberato
    // coprono per intero anche il primo e l'ultimo slot
    expect(await stateAt(x.f.id, a, slot(5, 19))).toBe("VERIFIED_FREE");
    expect(await kindOf(a)).toBe("verified");
    expect(await kindOf(b)).toBe("verified");
    expect(await kindOf(c)).toBe("verified");

    // a remaining closure keeps CLOSED
    const e1 = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: b, to: plus(b, 90), actor: x.actor });
    const e2 = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: b, to: plus(b, 90), kind: "closed", actor: x.actor });
    await removeExternalEvent(e1.eventId!, x.actor, { open: true });
    expect(await stateAt(x.f.id, b)).toBe("CLOSED");
    // without open: UNKNOWN, never open
    await removeExternalEvent(e2.eventId!, x.actor);
    expect(await stateAt(x.f.id, b)).toBe("UNKNOWN");
    const all = await db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, x.f.id));
    expect(all.some((r) => r.state === "DELEGATED_FREE")).toBe(false);
  });

  it("7. updateExternalEvent shortened with open: the freed slots open, the kept part stays busy", async () => {
    const x = await oneField();
    const a = slot(6, 20);
    const b = slot(6, 21, 30);
    await delegate(x.s, x.f.id, a);
    await delegate(x.s, x.f.id, b);
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: a, to: plus(b, 90), actor: x.actor });
    const r = await updateExternalEvent({ eventId: ev.eventId!, from: a, to: plus(a, 90), kind: "busy", open: true, actor: x.actor });
    expect(r).toMatchObject({ status: "applied", openedSlots: 3 });
    expect(await stateAt(x.f.id, a)).toBe("EXTERNAL_BUSY");
    expect(await stateAt(x.f.id, b)).toBe("VERIFIED_FREE");
  });

  it("8. reopenClosure with and without open", async () => {
    const x = await oneField();
    const range = dayRange("2037-06-12", TIMES)!;
    expect((await closeStructure({ structureId: x.s.id, ranges: [range], actor: x.actor })).status).toBe("applied");
    expect((await reopenClosure({ structureId: x.s.id, ranges: [range], actor: x.actor })).status).toBe("applied");
    const states = async () => (await getCalendar(x.s.id, x.f.id, range.from, range.to)).slots.map((s) => s.state);
    expect(new Set(await states())).toEqual(new Set(["UNKNOWN"]));

    const range2 = dayRange("2037-06-13", TIMES)!;
    await closeStructure({ structureId: x.s.id, ranges: [range2], actor: x.actor });
    expect((await reopenClosure({ structureId: x.s.id, ranges: [range2], actor: x.actor, open: true })).status).toBe("applied");
    const cal = await getCalendar(x.s.id, x.f.id, range2.from, range2.to);
    expect(cal.slots).toHaveLength(18);
    expect(new Set(cal.slots.map((s) => s.state))).toEqual(new Set(["VERIFIED_FREE"]));
  });
});

describe("reopenOptionsInTx", () => {
  it("9. lost / external / unavailable come back once; declined, the player's own and those under an event do not", async () => {
    const x = await oneField();
    const start = slot(7, 20);
    const mk = async () => {
      const p = await w.player({ order: [x.f.id], auto: false });
      const sr = await search(p.id, start);
      const [o] = await db.select().from(schema.searchOptions).where(and(eq(schema.searchOptions.searchId, sr.id), eq(schema.searchOptions.fieldId, x.f.id)));
      return { p, o: o! };
    };
    const [lost, ext, unav, declined, own] = [await mk(), await mk(), await mk(), await mk(), await mk()];
    const set = (tx: Parameters<Parameters<typeof runTx>[0]>[0]["tx"], id: string, state: "lost" | "external" | "unavailable", declinedAt?: Date) =>
      tx.update(schema.searchOptions).set({ state, declinedAt: declinedAt ?? null }).where(eq(schema.searchOptions.id, id));
    const run = (exceptUserId?: string) => runTx((c) => reopenOptionsInTx(c, { fieldId: x.f.id, from: start, to: plus(start, 90), exceptUserId }));
    // le righe si scrivono dentro la stessa transazione, sotto il lock del campo: nessuna rivalutazione in coda le sovrascrive
    const first = await runTx(async (c) => {
      await lockField(c.tx, x.f.id);
      await set(c.tx, lost.o.id, "lost");
      await set(c.tx, ext.o.id, "external");
      await set(c.tx, unav.o.id, "unavailable");
      await set(c.tx, declined.o.id, "external", new Date());
      await set(c.tx, own.o.id, "lost");
      return reopenOptionsInTx(c, { fieldId: x.f.id, from: start, to: plus(start, 90), exceptUserId: own.p.id });
    });
    expect(new Set(first)).toEqual(new Set([lost.o.id, ext.o.id, unav.o.id]));
    expect(await run(own.p.id)).toEqual([]);
    const stateOf = async (id: string) => (await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.id, id)))[0]!.state;
    expect(await stateOf(declined.o.id)).toBe("external");
    expect(await stateOf(own.o.id)).toBe("lost");
    // under a remaining event nothing comes back
    await db.update(schema.searchOptions).set({ state: "external" }).where(eq(schema.searchOptions.id, lost.o.id));
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: start, to: plus(start, 90), actor: x.actor });
    await db.update(schema.searchOptions).set({ state: "external" }).where(eq(schema.searchOptions.id, lost.o.id));
    expect(await run()).toEqual([]);
  });
});

describe("legacy conflicts and checks", () => {
  it("10. a legacy CONFLICT_REPORTED cancelled by the player leaves the slot as it was (not open)", async () => {
    const x = await oneField();
    const start = slot(8, 20);
    const p = await w.player();
    const [b] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: p.id, structureId: x.s.id, fieldId: x.f.id, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
      .returning();
    expect((await legacyReportConflict({ bookingId: b!.id, reason: "other", details: "Campo allagato", actor: x.actor })).status).toBe("applied");
    expect(await cancel(p.id, b!.id)).toEqual({ status: "cancelled" });
    expect(await stateAt(x.f.id, start)).not.toBe("VERIFIED_FREE");
  });

  it("11. cancelChecks: one field dropped with the check alive emits one check.updated; the last one still one", async () => {
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const f2 = await w.field(s.id);
    const s2 = await w.structure();
    const g1 = await w.field(s2.id);
    const start = slot(9, 20);
    const drop = (fieldId: string) =>
      runTx(async (c) => {
        await lockField(c.tx, fieldId);
        await cancelChecks(c, fieldId, start, plus(start, 90), "test", { exact: true });
      });
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    const statusOf = async (id: string) => (await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, id)))[0]!.status;
    try {
      // two candidate fields: one leaves, the check stays alive and says so
      const p = await w.player({ order: [f1.id], auto: false });
      await search(p.id, start);
      const check = (await checksFor(f1.id, start))[0]!;
      const cands = (await db.select().from(schema.availabilityCheckFields).where(eq(schema.availabilityCheckFields.checkId, check.id))).length;
      expect(cands).toBe(2);
      await drop(f2.id);
      expect(events.filter((e) => e.type === "check.updated" && e.checkId === check.id)).toHaveLength(1);
      expect(await statusOf(check.id)).toBe("CHECKING");

      // a single candidate: the cancellation still emits one
      const q = await w.player({ order: [g1.id], auto: false });
      await search(q.id, start);
      const c2 = (await checksFor(g1.id, start))[0]!;
      events.length = 0;
      await drop(g1.id);
      expect(events.filter((e) => e.type === "check.updated" && e.checkId === c2.id)).toHaveLength(1);
      expect(await statusOf(c2.id)).toBe("CANCELLED");
    } finally {
      off();
    }
  });
});

describe("Trello #117 fase 2: slot aperti per copertura", () => {
  const put = (fieldId: string, start: Date, end: Date, patch: Parameters<typeof upsertSlot>[4]) => runTx((c) => upsertSlot(c.tx, fieldId, start, end, patch));
  const infoOf = (fieldId: string, start: Date, end: Date) => runTx((c) => slotInfo(c.tx, fieldId, start, end));

  it("12. con 17:00-18:30 e 18:30-20:00 aperti, una ricerca alle 17:30 prenota subito, senza verifica", async () => {
    const x = await oneField();
    await delegate(x.s, x.f.id, slot(10, 17));
    await delegate(x.s, x.f.id, slot(10, 18, 30));
    const p = await w.player({ order: [x.f.id], auto: true });
    const sr = await search(p.id, slot(10, 17, 30));
    const b = await bookingOfSearch(sr.id);
    expect(b).toBeDefined();
    expect(b!.startAt.getTime()).toBe(slot(10, 17, 30).getTime());
    expect(await checksFor(x.f.id, slot(10, 17, 30))).toHaveLength(0);
    // le righe del gestore restano aperte
    expect(await stateAt(x.f.id, slot(10, 17))).toBe("VERIFIED_FREE");
    expect(await stateAt(x.f.id, slot(10, 18, 30))).toBe("VERIFIED_FREE");
  });

  it("13. un'opzione in attesa alle 17:30 (verifica in corso) viene prenotata quando si apre il secondo slot, e la verifica viva si annulla", async () => {
    const x = await oneField();
    await delegate(x.s, x.f.id, slot(11, 17));
    const p = await w.player({ order: [x.f.id], auto: true });
    const sr = await search(p.id, slot(11, 17, 30));
    expect(await bookingOfSearch(sr.id)).toBeUndefined();
    const check = (await checksFor(x.f.id, slot(11, 17, 30)))[0]!;
    expect(check.status).toBe("CHECKING");
    await delegate(x.s, x.f.id, slot(11, 18, 30));
    expect(await bookingOfSearch(sr.id)).toBeDefined();
    const [after] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id));
    expect(after!.status).toBe("CANCELLED");
  });

  it("14. consumeOnBooking: le righe aperte dal gestore restano aperte (anche lunghe); un «Si'» 17:30-19:00 con prenotazione 17:00-18:30: 18:30-19:00 resta Disponibile", async () => {
    const x = await oneField();
    const long = { from: slot(12, 17), to: slot(12, 20) };
    await put(x.f.id, long.from, long.to, { state: "VERIFIED_FREE", source: "opened", sourceRef: null });
    const p = await w.player({ order: [x.f.id], auto: true });
    const sr = await search(p.id, slot(12, 18));
    expect(await bookingOfSearch(sr.id)).toBeDefined();
    expect(await stateAt(x.f.id, long.from, long.to)).toBe("VERIFIED_FREE");
    // un «Si'» (origine «check») 17:30-19:00 un altro giorno; la prenotazione 17:00-18:30 non lo consuma
    const yes = slot(16, 17, 30);
    await put(x.f.id, yes, plus(yes, 90), { state: "VERIFIED_FREE", source: "check", sourceRef: null });
    await insertBookingAndConsume(x, slot(16, 17));
    expect(await stateAt(x.f.id, yes, plus(yes, 90))).toBe("VERIFIED_FREE");
  });

  const insertBookingAndConsume = async (x: Awaited<ReturnType<typeof oneField>>, start: Date) => {
    const b = await insertBooking(w, x.s, x.f.id, start);
    const { consumeOnBooking } = await import("../../src/domain/slot-state");
    await runTx(async (c) => {
      await lockField(c.tx, x.f.id);
      await consumeOnBooking(c, { fieldId: x.f.id, start: b.startAt, end: b.endAt, bookingId: b.id });
    });
  };

  it("15. cancellare 18:00-19:30 con 17:00-18:30 e 18:30-20:00 aperti: scrive la riga 18:00-19:30 e gli slot della griglia nuova sono aperti per copertura", async () => {
    const x = await oneField();
    await delegate(x.s, x.f.id, slot(13, 17));
    await delegate(x.s, x.f.id, slot(13, 18, 30));
    const start = slot(13, 18);
    const p = await w.player();
    const [b] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: p.id, structureId: x.s.id, fieldId: x.f.id, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
      .returning();
    expect(await cancel(p.id, b!.id)).toEqual({ status: "cancelled" });
    const row = (await rowOf(x.f.id, start))!;
    expect(row.state).toBe("VERIFIED_FREE");
    expect(row.source).toBe("booking_cancelled");
    expect((await infoOf(x.f.id, slot(13, 17), slot(13, 18, 30))).kind).toBe("verified");
    expect((await infoOf(x.f.id, slot(13, 18, 30), slot(13, 20))).kind).toBe("verified");
    expect((await infoOf(x.f.id, slot(13, 17, 30), slot(13, 19))).kind).toBe("verified");
  });

  it("16. uno slot della griglia coperto solo in parte resta «Da verificare»", async () => {
    const x = await oneField();
    await delegate(x.s, x.f.id, slot(14, 17));
    const start = slot(14, 18);
    const p = await w.player();
    const [b] = await db
      .insert(schema.bookings)
      .values({ code: `CC-${randomUUID().slice(0, 6).toUpperCase()}`, userId: p.id, structureId: x.s.id, fieldId: x.f.id, startAt: start, endAt: plus(start, 90), priceCents: 6000 })
      .returning();
    expect(await cancel(p.id, b!.id)).toEqual({ status: "cancelled" });
    // 17:00-18:30 e 18:00-19:30 aperti: 18:30-20:00 e' coperto solo fino alle 19:30
    expect((await infoOf(x.f.id, slot(14, 17), slot(14, 19, 30))).kind).toBe("verified");
    expect((await infoOf(x.f.id, slot(14, 18, 30), slot(14, 20))).kind).toBe("unknown");
    const cal = await getCalendar(x.s.id, x.f.id, slot(14, 18, 30), slot(14, 20));
    // celle da mezz'ora (Trello #123): 18:30-19:00 e' coperta (le righe aperte arrivano alle 19:30), 19:30-20:00 no
    expect(cal.slots.find((s) => s.startAt.getTime() === slot(14, 18, 30).getTime())?.state).toBe("VERIFIED_FREE");
    expect(cal.slots.find((s) => s.startAt.getTime() === slot(14, 19, 30).getTime())?.state).toBe("UNKNOWN");
  });

  it("17. carveOpenRows: la parte fuori dal pezzo resta aperta con origine e riferimento di prima, il pezzo torna UNKNOWN", async () => {
    const x = await oneField();
    await put(x.f.id, slot(15, 17), slot(15, 20), { state: "VERIFIED_FREE", source: "opened", sourceRef: "ref-1" });
    await runTx(async (c) => {
      await lockField(c.tx, x.f.id);
      await carveOpenRows(c, x.f.id, { from: slot(15, 18), to: slot(15, 19, 30) }, "booking_moved", "bk-1");
    });
    expect(await stateAt(x.f.id, slot(15, 17), slot(15, 20))).toBe("UNKNOWN");
    const left = (await rowOf(x.f.id, slot(15, 17), slot(15, 18)))!;
    const right = (await rowOf(x.f.id, slot(15, 19, 30), slot(15, 20)))!;
    for (const r of [left, right]) {
      expect(r.state).toBe("VERIFIED_FREE");
      expect(r.source).toBe("opened");
      expect(r.sourceRef).toBe("ref-1");
    }
    expect((await infoOf(x.f.id, slot(15, 18), slot(15, 19, 30))).kind).toBe("unknown");
  });

  it("18. un'occupazione dentro una riga aperta lunga (giorno riaperto): le parti fuori restano aperte, lo slot occupato e' esterno", async () => {
    const x = await oneField();
    await put(x.f.id, slot(17, 14), slot(17, 23), { state: "VERIFIED_FREE", source: "closure_reopened", sourceRef: "ref-2" });
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(17, 18), to: slot(17, 19, 30), actor: x.actor });
    const left = (await rowOf(x.f.id, slot(17, 14), slot(17, 18)))!;
    const right = (await rowOf(x.f.id, slot(17, 19, 30), slot(17, 23)))!;
    for (const r of [left, right]) {
      expect(r.state).toBe("VERIFIED_FREE");
      expect(r.source).toBe("closure_reopened");
      expect(r.sourceRef).toBe("ref-2");
    }
    expect((await infoOf(x.f.id, slot(17, 18), slot(17, 19, 30))).kind).toBe("external");
    expect((await infoOf(x.f.id, slot(17, 14), slot(17, 15, 30))).kind).toBe("verified");
    expect((await infoOf(x.f.id, slot(17, 20), slot(17, 21, 30))).kind).toBe("verified");
    const cal = await getCalendar(x.s.id, x.f.id, slot(17, 14), slot(17, 23));
    const at = (h: number, m = 0) => cal.slots.find((q) => q.startAt.getTime() === slot(17, h, m).getTime())?.state;
    // celle da mezz'ora: l'occupazione 18:00-19:30 tocca tre celle; fuori restano aperte
    expect(at(14)).toBe("VERIFIED_FREE");
    expect(at(17, 30)).toBe("VERIFIED_FREE");
    expect(at(18)).toBe("EXTERNAL_BUSY");
    expect(at(19)).toBe("EXTERNAL_BUSY");
    expect(at(19, 30)).toBe("VERIFIED_FREE");
    expect(at(21)).toBe("VERIFIED_FREE");
  });

  it("19. una verifica manuale resa superflua dalla copertura si annulla quando il gestore apre il secondo slot (e l'opzione diventa disponibile)", async () => {
    const x = await oneField();
    await delegate(x.s, x.f.id, slot(18, 17));
    const p = await w.player({ order: [x.f.id], auto: false });
    const sr = await search(p.id, slot(18, 17, 30));
    const check = (await checksFor(x.f.id, slot(18, 17, 30)))[0]!;
    expect(check.status).toBe("CHECKING");
    await delegate(x.s, x.f.id, slot(18, 18, 30));
    const [after] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, check.id));
    expect(after!.status).toBe("CANCELLED");
    expect(after!.reason).toBe("opened");
    // l'unica struttura e' la prima scelta: l'opzione si prenota da sola, e la verifica era gia' annullata per copertura
    const opt = (await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, sr.id)))[0]!;
    expect(opt.state).toBe("booked");
  });

  it("20. un «Si'» su X completa la copertura di Y: la verifica di Y si annulla e chi aspettava Y si sveglia", async () => {
    const x = await oneField();
    await delegate(x.s, x.f.id, slot(19, 17));
    const a = await w.player({ order: [x.f.id], auto: false });
    const sa = await search(a.id, slot(19, 17, 30)); // Y: 17:30-19:00, coperto a meta'
    const s2 = await w.structure();
    const g = await w.field(s2.id);
    // la prima scelta di B e' un'altra struttura: su X e' un'offerta (manuale), non una prenotazione
    const b = await w.player({ order: [g.id, x.f.id], auto: false });
    await search(b.id, slot(19, 18, 30)); // X: 18:30-20:00
    const y = (await checksFor(x.f.id, slot(19, 17, 30)))[0]!;
    expect(y.status).toBe("CHECKING");
    expect((await answer(x.s, x.f.id, slot(19, 18, 30), "yes")).status).toBe("applied");
    const [after] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, y.id));
    expect(after!.status).toBe("CANCELLED");
    // A ha qui la prima scelta: dopo il commit `arbitrateCoveredTx` la prenota (17:30-19:00)
    expect((await bookingOfSearch(sa.id))?.startAt.getTime()).toBe(slot(19, 17, 30).getTime());
  });

  it("21. openedSlots conta le mezz'ore scritte: 18:30-20:00 aperto, evento 19:00-20:00 liberato con open", async () => {
    const x = await oneField();
    await delegate(x.s, x.f.id, slot(20, 18, 30));
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: slot(20, 19), to: slot(20, 20), actor: x.actor });
    expect(await removeExternalEvent(ev.eventId!, x.actor, { open: true })).toMatchObject({ status: "applied", openedSlots: 2 });
    expect((await infoOf(x.f.id, slot(20, 18, 30), slot(20, 20))).kind).toBe("verified");
  });
});
