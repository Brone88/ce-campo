/** Trello #126 (D52): il portale risponde «no» con un altro intervallo libero (POST /checks/:id/answer, `freeSlot`). */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { schema } from "../../src/db/client";
import { bookedSlot, checkFor, migrateOnce, plus, search, slot } from "../domain/helpers";
import { acceptOption } from "../../src/domain";
import { World, as, closeDb, db } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
afterAll(async () => {
  await w.cleanup();
  await closeDb();
});

const legsOf = (searchId: string) => db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, searchId));
const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
const rowsOf = (fieldId: string) => db.select().from(schema.slotStates).where(eq(schema.slotStates.fieldId, fieldId));

/** Orario 00:00-00:00: gli orari della struttura lascerebbero fuori la notte da ogni intervallo libero. */
const openAllDay = (structureId: string) => db.update(schema.structures).set({ openingTime: "00:00", closingTime: "00:00" }).where(eq(schema.structures.id, structureId));

/** Struttura con i campi A e B (5 contro 5) e un giocatore in attesa delle 17:00 del giorno `day`. */
async function fixture(day: number, hour = 17, allDay = false) {
  const s = await w.structure();
  // (D65) a search starting at 23:00 needs the start inside the opening window: 14:00-23:00 would be outside
  if (allDay) await openAllDay(s.id);
  const a = await w.field(s.id);
  const b = await w.field(s.id);
  const p = await w.player({ order: [a.id], radiusKm: 48 });
  const start = slot(day, hour);
  const sr = await search(p.id, start);
  const check = (await checkFor(a.id, start))!;
  return { s, a, b, p, sr, start, check };
}

const body = (x: { start: Date }, free?: { fromTime: string; toTime: string; fieldIds: string[] }, extra: Record<string, unknown> = {}) => ({
  answer: "no",
  busyFrom: x.start.toISOString(),
  busyTo: plus(x.start, 90).toISOString(),
  ...(free ? { freeSlot: free } : {}),
  ...extra,
});
const post = (x: { s: { gestoreId: string }; check: { id: string } }, b: unknown, key?: string) => {
  const req = as(x.s.gestoreId).post(`/api/gestore/checks/${x.check.id}/answer`);
  return (key ? req.set("Idempotency-Key", key) : req).send(b as object);
};

describe("«no» con un altro intervallo libero (portale)", () => {
  it("campo dello stesso formato: l'intervallo è Disponibile, la ricerca in attesa riceve un'opzione con alternativeTo, la risposta lo dice", async () => {
    const x = await fixture(1000);
    const r = await post(x, body(x, { fromTime: "19:00", toTime: "20:30", fieldIds: [x.b.id] }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "applied", alternative: { opened: true, full: true, offered: 1 } });
    expect((await rowsOf(x.b.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +slot(1000, 19) && +row.endAt === +slot(1000, 20, 30))).toBe(true);
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(alt[0]).toMatchObject({ fieldId: x.b.id, state: "available" });
    expect(+alt[0]!.alternativeTo!).toBe(+x.start);
  });

  it("l'altro orario può sovrapporsi a quello richiesto: la parte in comune diventa Disponibile, il resto dell'orario richiesto resta occupato «Altro», la ricerca riceve l'opzione", async () => {
    const x = await fixture(1010);
    // richiesto 17:00-18:30, proposto 17:30-19:00
    const r = await post(x, body(x, { fromTime: "17:30", toTime: "19:00", fieldIds: [x.b.id] }, { reason: "other" }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "applied", alternative: { opened: true, full: true, offered: 1 } });
    expect((await rowsOf(x.b.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +slot(1010, 17, 30) && +row.endAt === +slot(1010, 19))).toBe(true);
    const [row] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, x.check.id));
    expect(row).toMatchObject({ status: "ANSWERED", answer: "no", reason: "other", occupiedFrom: x.start, occupiedTo: plus(x.start, 90) });
    const alt = (await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null);
    expect(alt).toHaveLength(1);
    expect(+alt[0]!.startAt).toBe(+slot(1010, 17, 30));
    // il campo della verifica (A) è occupato per tutto l'orario richiesto; su B (libero dalle 17:30) solo 17:00-17:30, niente dal 17:30
    const evA = (await eventsOf(x.a.id)).filter((e) => e.kind === "busy");
    expect(evA.map((e) => [+e.startAt, +e.endAt, e.source])).toEqual([[+x.start, +plus(x.start, 90), "check_no"]]);
    expect((await eventsOf(x.b.id)).map((e) => [e.kind, +e.startAt, +e.endAt, e.source])).toEqual([["busy", +x.start, +plus(x.start, 30), "check_no"]]);
  });

  it("stesso campo della verifica: solo 17:00-17:30 resta occupato «Altro», da 17:30 è Disponibile", async () => {
    const x = await fixture(1012);
    const r = await post(x, body(x, { fromTime: "17:30", toTime: "19:00", fieldIds: [x.a.id] }, { reason: "other" }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "applied", alternative: { opened: true, full: true } });
    const evA = (await eventsOf(x.a.id)).filter((e) => e.kind === "busy");
    expect(evA.map((e) => [+e.startAt, +e.endAt, e.source, e.publicNote ?? null])).toEqual([[+x.start, +plus(x.start, 30), "check_no", null]]);
    expect((await rowsOf(x.a.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +slot(1012, 17, 30) && +row.endAt === +slot(1012, 19))).toBe(true);
  });

  it("l'opzione sovrapposta all'orario richiesto si può accettare: prenota 17:30-19:00", async () => {
    const x = await fixture(1013);
    await post(x, body(x, { fromTime: "17:30", toTime: "19:00", fieldIds: [x.b.id] }, { reason: "other" }));
    const opt = (await legsOf(x.sr.id)).find((l) => l.alternativeTo != null)!;
    const out = await acceptOption(x.sr.id, opt.id, { userId: x.p.id });
    expect(out.status).toBe("booked");
    const [bk] = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.b.id));
    expect([+bk!.startAt, +bk!.endAt]).toEqual([+slot(1013, 17, 30), +slot(1013, 19)]);
  });

  it("un intervallo occupato diverso da quello richiesto che tocca l'orario libero resta free_overlaps_busy", async () => {
    const x = await fixture(1011);
    const b = body(x, { fromTime: "17:30", toTime: "19:00", fieldIds: [x.b.id] }, { busyFrom: slot(1011, 18).toISOString(), busyTo: slot(1011, 19, 30).toISOString() });
    const r = await post(x, b);
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("free_overlaps_busy");
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
  });

  it("senza freeSlot la risposta non ha `alternative`", async () => {
    const x = await fixture(1001);
    const r = await post(x, body(x));
    expect(r.status).toBe(200);
    expect(r.body.alternative).toBeUndefined();
  });

  it("i campi: altro formato, non attivo, di un'altra struttura -> 422 free_field_invalid, nulla scritto", async () => {
    const x = await fixture(1002);
    const seven = await w.field(x.s.id, { type: 7 });
    const [off] = await db.insert(schema.fields).values({ structureId: x.s.id, name: `Off-${w.tag}`, footballType: 5, environment: "outdoor", price90Cents: 8000, status: "disabled" }).returning();
    const other = await w.structure();
    const foreign = await w.field(other.id);
    for (const id of [seven.id, off!.id, foreign.id]) {
      const r = await post(x, body(x, { fromTime: "19:00", toTime: "20:30", fieldIds: [x.b.id, id] }));
      expect(r.status, id).toBe(422);
      expect(r.body.error).toBe("free_field_invalid");
    }
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
    const [row] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, x.check.id));
    expect(row!.status).toBe("CHECKING");
  });

  it.each([
    ["free_covers_slot", "16:00", "19:00"], // comprende l'orario controllato (17:00-18:30)
    ["free_not_half_hour", "19:15", "20:30"],
    ["free_invalid", "19:00", "19:00"],
  ])("%s (%s - %s) -> 422", async (code, from, to) => {
    const x = await fixture(1003);
    const r = await post(x, body(x, { fromTime: from, toTime: to, fieldIds: [x.b.id] }));
    expect(r.status).toBe(422);
    expect(r.body.error).toBe(code);
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
  });

  it("freeSlot con «yes», senza intervallo occupato o con orari malformati -> 400", async () => {
    const x = await fixture(1004);
    const free = { fromTime: "19:00", toTime: "20:30", fieldIds: [x.b.id] };
    expect((await post(x, { answer: "yes", freeSlot: free })).status).toBe(400);
    expect((await post(x, { answer: "no", freeSlot: free })).status).toBe(400);
    expect((await post(x, body(x, { ...free, fromTime: "7pm" }))).status).toBe(400);
    expect((await post(x, body(x, { ...free, fieldIds: [] }))).status).toBe(400);
  });

  it("stessa chiave e stesso corpo: stesso esito, una sola opzione", async () => {
    const x = await fixture(1005);
    const b = body(x, { fromTime: "19:00", toTime: "20:30", fieldIds: [x.b.id] });
    const r1 = await post(x, b, "k-free-1");
    const r2 = await post(x, b, "k-free-1");
    expect(r1.status).toBe(200);
    expect(r1.body.status).toBe("applied");
    expect(r2.status).toBe(200);
    expect(r2.body.status).toBe("duplicate");
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(1);
  });

  it("ifUnbooked: una prenotazione sull'intervallo occupato vince, 409 slot_booked e nulla di scritto", async () => {
    const s = await w.structure();
    // un solo campo: l'intervallo occupato allargato vale solo per una verifica su un campo
    const a = await w.field(s.id);
    await bookedSlot(w, s, a, slot(1006, 21, 30));
    const p = await w.player({ order: [a.id], radiusKm: 48 });
    const start = slot(1006, 19);
    const everyone = (await db.select({ id: schema.structures.id }).from(schema.structures)).map((r) => r.id);
    const sr = await search(p.id, start, { orderedStructureIds: [s.id], excludedStructureIds: everyone.filter((id) => id !== s.id) });
    const check = (await checkFor(a.id, start))!;
    const r = await as(s.gestoreId)
      .post(`/api/gestore/checks/${check.id}/answer`)
      .send({ answer: "no", busyFrom: start.toISOString(), busyTo: slot(1006, 23).toISOString(), ifUnbooked: true, freeSlot: { fromTime: "17:00", toTime: "18:00", fieldIds: [a.id] } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("slot_booked");
    expect((await legsOf(sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(0);
    expect((await rowsOf(a.id)).filter((row) => +row.startAt === +slot(1006, 17))).toHaveLength(0);
  });

  it("toTime 00:00 ends at midnight", async () => {
    const x = await fixture(1007, 21);
    await openAllDay(x.s.id);
    const r = await post(x, body(x, { fromTime: "22:30", toTime: "00:00", fieldIds: [x.b.id] }));
    expect(r.status).toBe(200);
    expect(r.body.alternative).toMatchObject({ opened: true, offered: 1 });
    expect((await rowsOf(x.b.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +slot(1007, 22, 30) && +row.endAt === +slot(1008, 0))).toBe(true);
  });

  it("a check crossing midnight: «00:30 - 02:00» is the day after", async () => {
    const x = await fixture(1009, 23, true);
    const r = await post(x, body(x, { fromTime: "00:30", toTime: "02:00", fieldIds: [x.b.id] }));
    expect(r.status).toBe(200);
    expect(r.body.alternative).toMatchObject({ opened: true, offered: 1 });
    expect((await rowsOf(x.b.id)).some((row) => row.state === "VERIFIED_FREE" && +row.startAt === +slot(1010, 0, 30) && +row.endAt === +slot(1010, 2))).toBe(true);
  });

  it("an interval already over -> 422 free_past", async () => {
    const x = await fixture(1011, 23, true);
    vi.useFakeTimers({ toFake: ["Date"], now: slot(1011, 21) });
    try {
      const r = await post(x, body(x, { fromTime: "19:00", toTime: "20:30", fieldIds: [x.b.id] }));
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("free_past");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a replay after the answer is not validated again: duplicate, never a 422 about the interval or the fields", async () => {
    const x = await fixture(1012);
    const b = body(x, { fromTime: "19:00", toTime: "20:30", fieldIds: [x.b.id] });
    expect((await post(x, b, "k-free-2")).status).toBe(200);
    const seven = await w.field(x.s.id, { type: 7 });
    const replay = await post(x, body(x, { fromTime: "19:00", toTime: "20:30", fieldIds: [seven.id] }), "k-free-2");
    expect(replay.status).toBe(200);
    expect(replay.body.status).toBe("duplicate");
    expect((await legsOf(x.sr.id)).filter((l) => l.alternativeTo != null)).toHaveLength(1);
  });
});
