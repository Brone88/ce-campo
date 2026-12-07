/**
 * Trello #103 fase 2: «Segna aperto» (`previewOpenSlots` / `openSlots`). Nessuna delega: righe `VERIFIED_FREE`; con `overwrite`
 * si sovrascrivono chiusure, occupazioni e prenotazioni (queste solo con il codice dell'anteprima).
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const arb = vi.hoisted(() => ({ fail: false }));
vi.mock("../../src/domain/arbitration", async (orig) => {
  const m = await orig<typeof import("../../src/domain/arbitration")>();
  return {
    ...m,
    arbitrateSlotTx: (...a: Parameters<typeof m.arbitrateSlotTx>) => {
      if (arb.fail) throw new Error("arbitration boom");
      return m.arbitrateSlotTx(...a);
    },
  };
});

import {
  closeStructure,
  dayRange,
  eventFlags,
  openSlots,
  previewOpenSlots,
  recordExternalEvent,
  requestMove,
  setDomainConfig,
  type OpenPreview,
} from "../../src/domain";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { OPEN_CANCEL_DETAILS } from "../../src/domain/conflict";
import { bookingsToken } from "../../src/domain/overwrite";
import { World, bookedSlot, bookingOfSearch, checksFor, closeDb, db, delegate, gestoreActor, insertBooking, migrateOnce, outbox, plus, resetConfig, schema, search, slot } from "./helpers";
import { legacyReportConflict } from "./legacy-conflict";

// un mondo per test: le ricerche non si allargano alle strutture degli altri test
const worlds: World[] = [];
let w = new World();
beforeAll(async () => {
  await migrateOnce();
});
beforeEach(() => {
  resetConfig();
  arb.fail = false;
  w = new World();
  worlds.push(w);
});
afterAll(async () => {
  for (const x of worlds) await x.cleanup();
  setDomainConfig({ moveRequests: false });
  await w.cleanup();
  await closeDb();
});

const TIMES = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
const oneField = async () => {
  const s = await w.structure();
  const f = await w.field(s.id);
  return { s, f, actor: gestoreActor(s.gestoreId) };
};
const single = (fieldId: string, startAt: Date) => ({ kind: "single" as const, fieldId, startAt });
const rowOf = async (fieldId: string, start: Date) =>
  (await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, fieldId), eq(schema.slotStates.startAt, start), eq(schema.slotStates.endAt, plus(start, 90)))))[0];
const stateAt = async (fieldId: string, start: Date) => (await rowOf(fieldId, start))?.state;
const eventsOf = (fieldId: string) => db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId));
const activeEvents = async (fieldId: string) => (await eventsOf(fieldId)).filter((e) => !e.releasedAt);
const statusOf = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!.status;
const keyRows = (key: string) => db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key));
const prev = async (sid: string, spec: Parameters<typeof previewOpenSlots>[1], o: Parameters<typeof previewOpenSlots>[2] = {}) => {
  const p = await previewOpenSlots(sid, spec, o);
  if ("error" in p) throw new Error(p.error);
  return p as OpenPreview;
};
const reasonAt = (p: OpenPreview, start: Date) => p.slots.find((s) => s.startAt.getTime() === start.getTime());
const delegationsOf = (sid: string) => db.select().from(schema.delegations).where(eq(schema.delegations.structureId, sid));

describe("anteprima e apertura senza overwrite", () => {
  it("1. motivi booked / closed / external / already_open / held / past / exception; nessuna delega, audit slots.opened, righe VERIFIED_FREE", async () => {
    const x = await oneField();
    const day = 10;
    const [t14, t1530, t17, t1830, t20, t2130] = [slot(day, 14), slot(day, 15, 30), slot(day, 17), slot(day, 18, 30), slot(day, 20), slot(day, 21, 30)];
    await bookedSlot(w, x.s, x.f, t14);
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: t1530, to: plus(t1530, 90), actor: x.actor });
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: t17, to: plus(t17, 90), kind: "closed", actor: x.actor });
    await delegate(x.s, x.f.id, t1830);
    // il blocco di una richiesta di spostamento in attesa
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.f.id, startAt: t20, endAt: plus(t20, 90), kind: "busy", source: "move_hold", note: "Spostamento in attesa" });
    const range = { kind: "multi" as const, fieldId: x.f.id, from: slot(day, 14), to: slot(day, 23) };
    const p = await prev(x.s.id, range);
    expect(reasonAt(p, t14)).toMatchObject({ status: "excluded", reason: "booked" });
    expect(reasonAt(p, t1530)).toMatchObject({ status: "excluded", reason: "external" });
    expect(reasonAt(p, t17)).toMatchObject({ status: "excluded", reason: "closed" });
    expect(reasonAt(p, t1830)).toMatchObject({ status: "excluded", reason: "already_open" });
    expect(reasonAt(p, t20)).toMatchObject({ status: "excluded", reason: "held" });
    expect(reasonAt(p, t2130)).toMatchObject({ status: "included" });
    expect(p.previewToken).toBeUndefined();

    // past: la finestra e' gia' iniziata
    const pastP = await prev(x.s.id, single(x.f.id, t2130), { now: plus(t2130, 5) });
    expect(reasonAt(pastP, t2130)).toMatchObject({ status: "excluded", reason: "past" });
    // exception
    const exc = await prev(x.s.id, { kind: "recurring", fieldId: x.f.id, weekdays: [4], fromTime: "20:00", toTime: "23:00", periodFrom: "2037-06-11", periodTo: "2037-06-11", exceptions: ["2037-06-11"] });
    expect(exc.slots.every((s) => s.reason === "exception")).toBe(true);

    const r = await openSlots(x.s.id, range, x.actor);
    expect(r.status).toBe("applied");
    if (r.status !== "applied") return;
    expect(r.preview.included).toBe(3); // tre mezz'ore (21:30-23:00)
    expect(r.preview.includedMinutes).toBe(90);
    expect(await stateAt(x.f.id, t2130)).toBe("VERIFIED_FREE");
    expect(await stateAt(x.f.id, t1530)).not.toBe("VERIFIED_FREE");
    expect(await delegationsOf(x.s.id)).toHaveLength(0);
    const audits = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, x.s.id))).filter((a) => a.type === "slots.opened" && (a.payload as { openingId?: string }).openingId === r.openingId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.payload).toMatchObject({ openingId: r.openingId, included: 3, overwrite: false, cancelledBookings: [] });
  });

  it("2. not on the half hour, ranges of half hours, recurring aligned, 401 days, nothing to open keeps the key free", async () => {
    const x = await oneField();
    expect(await openSlots(x.s.id, single(x.f.id, slot(11, 18, 10)), x.actor)).toEqual({ status: "rejected", reason: "not_half_hour" });
    expect(await openSlots(x.s.id, { kind: "multi", slots: [{ fieldId: x.f.id, startAt: slot(11, 20), endAt: slot(11, 20, 45) }] }, x.actor)).toEqual({ status: "rejected", reason: "not_half_hour" });

    const range = await prev(x.s.id, { kind: "multi", fieldId: x.f.id, from: slot(11, 18), to: slot(11, 22, 30) });
    expect(range.slots.map((s) => [s.startAt.getTime(), s.endAt.getTime()])).toEqual([[slot(11, 18).getTime(), slot(11, 22, 30).getTime()]]);
    expect(range).toMatchObject({ included: 9, includedMinutes: 270 });
    const rec = await prev(x.s.id, { kind: "recurring", fieldId: x.f.id, weekdays: [5], fromTime: "18:00", toTime: "22:30", periodFrom: "2037-06-12", periodTo: "2037-06-12" });
    expect(rec.slots.map((s) => s.startAt.getTime())).toEqual([slot(11, 18).getTime()]);
    expect(rec.included).toBe(9);

    expect(await openSlots(x.s.id, { kind: "recurring", fieldId: x.f.id, weekdays: [1], fromTime: "14:00", toTime: "23:00", periodFrom: "2037-06-01", periodTo: "2038-07-07" }, x.actor)).toEqual({ status: "rejected", reason: "period_too_long" });
    expect(await openSlots(x.s.id, { kind: "multi", fieldId: x.f.id, from: slot(0, 14), to: slot(401, 23) }, x.actor)).toEqual({ status: "rejected", reason: "period_too_long" });

    const start = slot(12, 20);
    expect((await openSlots(x.s.id, single(x.f.id, start), x.actor)).status).toBe("applied");
    const key = `k-${randomUUID()}`;
    const again = await openSlots(x.s.id, single(x.f.id, start), x.actor, { idempotencyKey: key });
    expect(again).toMatchObject({ status: "rejected", reason: "nothing_to_open" });
    expect(await keyRows(key)).toHaveLength(0);
  });
});

describe("overwrite", () => {
  it("3. under a structure closure: only that field and those slots open, the rest is recreated with the same note and source, the other fields stay closed", async () => {
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const f2 = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const range = dayRange("2037-06-15", TIMES)!;
    expect((await closeStructure({ structureId: s.id, ranges: [range], note: "Ferie", actor })).status).toBe("applied");
    const start = slot(14, 20);
    const r = await openSlots(s.id, single(f1.id, start), actor, { overwrite: true });
    expect(r.status).toBe("applied");
    expect(await stateAt(f1.id, start)).toBe("VERIFIED_FREE");
    const rest = await activeEvents(f1.id);
    expect(rest.map((e) => [e.startAt.getTime(), e.endAt.getTime()]).sort()).toEqual([[range.from.getTime(), start.getTime()], [plus(start, 90).getTime(), range.to.getTime()]].sort());
    for (const e of rest) expect(e).toMatchObject({ kind: "closed", note: "Ferie" });
    const other = await activeEvents(f2.id);
    expect(other).toHaveLength(1);
    expect([other[0]!.startAt.getTime(), other[0]!.endAt.getTime()]).toEqual([range.from.getTime(), range.to.getTime()]);
    // la chiusura dell'altro campo non copre piu' tutta la struttura: lo slot aperto non e' chiuso su f1
    const flags = await eventFlags(s.id, other);
    expect(flags.get(other[0]!.id)?.structureWide).toBe(false);
  });

  it("4. over an occupation (one anchor slot of 3 hours): the whole slot opens, the event is released and a waiting option is offered and booked", async () => {
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const s2 = await w.structure();
    const f2 = await w.field(s2.id);
    const actor = gestoreActor(s.gestoreId);
    const a = slot(15, 20);
    const b = slot(15, 21, 30);
    await recordExternalEvent({ structureId: s.id, fieldId: f1.id, from: a, to: plus(b, 90), actor });
    const p = await w.player({ order: [f1.id, f2.id], auto: true });
    const sr = await search(p.id, b);
    const [o1] = await db.select().from(schema.searchOptions).where(and(eq(schema.searchOptions.searchId, sr.id), eq(schema.searchOptions.fieldId, f1.id)));
    expect(o1!.state).toBe("external");
    // Trello #123: se ne apre anche una parte (21:30-23:00): il resto dell'occupazione (20:00-21:30) resta
    expect((await openSlots(s.id, single(f1.id, b), actor, { overwrite: true })).status).toBe("applied");
    expect((await activeEvents(f1.id)).map((e) => [e.startAt.getTime(), e.endAt.getTime()])).toEqual([[a.getTime(), b.getTime()]]);
    expect((await openSlots(s.id, single(f1.id, a), actor, { overwrite: true })).status).toBe("applied");
    expect(await activeEvents(f1.id)).toHaveLength(0);
    const booking = await bookingOfSearch(sr.id);
    expect(booking).toMatchObject({ fieldId: f1.id, status: "BOOKED" });
  });

  async function overBooking() {
    const x = await oneField();
    const start = slot(16, 20);
    const bk = await bookedSlot(w, x.s, x.f, start);
    const pv = await prev(x.s.id, single(x.f.id, start), { overwrite: true });
    return { ...x, start, bk, pv };
  }

  it("5. over a booking: no token = preview_required, wrong token = preview_changed (nothing written, key free), right token cancels it with the reason", async () => {
    const x = await overBooking();
    expect(x.pv.bookings).toBe(1);
    expect(x.pv.previewToken).toBeTruthy();
    const key = `k-${randomUUID()}`;
    expect(await openSlots(x.s.id, single(x.f.id, x.start), x.actor, { overwrite: true, idempotencyKey: key })).toEqual({ status: "rejected", reason: "preview_required" });
    expect(await openSlots(x.s.id, single(x.f.id, x.start), x.actor, { overwrite: true, previewToken: "0".repeat(64), idempotencyKey: key })).toEqual({ status: "rejected", reason: "preview_changed" });
    expect(await keyRows(key)).toHaveLength(0);
    expect(await statusOf(x.bk.b.id)).toBe("BOOKED");

    const r = await openSlots(x.s.id, single(x.f.id, x.start), x.actor, { overwrite: true, previewToken: x.pv.previewToken, idempotencyKey: key });
    expect(r.status).toBe("applied");
    if (r.status !== "applied") return;
    expect(r.cancelledBookingIds).toEqual([x.bk.b.id]);
    const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.bk.b.id));
    expect(b).toMatchObject({ status: "CANCELLED", cancelReason: "structure" });
    const notices = await outbox({ kind: "player.conflict", userId: x.bk.p.id, bookingId: x.bk.b.id });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.payload).toMatchObject({ reason: "other", details: OPEN_CANCEL_DETAILS });
    expect(await stateAt(x.f.id, x.start)).toBe("VERIFIED_FREE");
  });

  it("5b. a booking is itself an anchor slot: cancelled whole and its slot opens; the slot after it stays closed to opening and unopened", async () => {
    const x = await oneField();
    // la prenotazione 16:00-17:30 si annulla per intero e il suo intervallo si apre; l'intervallo dopo (17:30-19:00) non si apre
    const a = slot(18, 16);
    const b = slot(18, 17, 30);
    const bk = await insertBooking(w, x.s, x.f.id, a);
    const pv = await prev(x.s.id, single(x.f.id, a), { overwrite: true });
    expect(pv.bookings).toBe(1);
    const r = await openSlots(x.s.id, single(x.f.id, a), x.actor, { overwrite: true, previewToken: pv.previewToken });
    expect(r).toMatchObject({ status: "applied", cancelledBookingIds: [bk.id] });
    expect(await statusOf(bk.id)).toBe("CANCELLED");
    expect(await stateAt(x.f.id, a)).toBe("VERIFIED_FREE");
    // dopo l'apertura la griglia e' cambiata (niente ancora): lo slot dopo la prenotazione non e' mai stato aperto, nemmeno per copertura
    expect(await rowOf(x.f.id, b)).toBeUndefined();
    expect(await outbox({ kind: "player.conflict", bookingId: bk.id })).toHaveLength(1);
  });

  it("6. a booking added between preview and confirm: preview_changed; one cancelled meanwhile and none left: applied", async () => {
    const x = await overBooking();
    // un'altra prenotazione sullo stesso orario non e' possibile: si prenota il secondo slot e si rifa' l'anteprima su due
    const second = slot(16, 21, 30);
    const range = { kind: "multi" as const, fieldId: x.f.id, from: x.start, to: plus(second, 90) };
    const pv = await prev(x.s.id, range, { overwrite: true });
    await bookedSlot(w, x.s, x.f, second);
    expect(await openSlots(x.s.id, range, x.actor, { overwrite: true, previewToken: pv.previewToken })).toEqual({ status: "rejected", reason: "preview_changed" });
    // the first booking is cancelled by the structure meanwhile (an occupation): none left for the slot, the old token still applies
    await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: x.start, to: plus(x.start, 90), actor: x.actor });
    expect(await openSlots(x.s.id, single(x.f.id, x.start), x.actor, { overwrite: true, previewToken: x.pv.previewToken })).toMatchObject({ status: "applied", cancelledBookingIds: [] });
    expect(await stateAt(x.f.id, x.start)).toBe("VERIFIED_FREE");
  });

  it("7. skipBooked with the token: the booking stays, its slot is excluded, the others open; all booked = nothing_to_open", async () => {
    const x = await oneField();
    const a = slot(17, 20);
    const b = slot(17, 21, 30);
    const bk = await bookedSlot(w, x.s, x.f, a);
    const range = { kind: "multi" as const, fieldId: x.f.id, from: a, to: plus(b, 90) };
    const pv = await prev(x.s.id, range, { overwrite: true });
    const r = await openSlots(x.s.id, range, x.actor, { overwrite: true, previewToken: pv.previewToken, skipBooked: true });
    expect(r.status).toBe("applied");
    if (r.status !== "applied") return;
    expect(r.skippedBookingIds).toEqual([bk.b.id]);
    expect(r.preview.slots.find((s) => s.startAt.getTime() === a.getTime())).toMatchObject({ status: "excluded", reason: "booked" });
    expect(await statusOf(bk.b.id)).toBe("BOOKED");
    expect(await stateAt(x.f.id, b)).toBe("VERIFIED_FREE");
    const only = await prev(x.s.id, single(x.f.id, a), { overwrite: true });
    expect(await openSlots(x.s.id, single(x.f.id, a), x.actor, { overwrite: true, previewToken: only.previewToken, skipBooked: true })).toMatchObject({ status: "rejected", reason: "nothing_to_open" });
  });

  it("8. a booking with a pending move request held on another field: the request closes, the hold is released, no deadlock", async () => {
    setDomainConfig({ moveRequests: true });
    const s = await w.structure();
    const f1 = await w.field(s.id);
    const f2 = await w.field(s.id);
    const actor = gestoreActor(s.gestoreId);
    const start = slot(18, 20);
    const bk = await bookedSlot(w, s, f1, start);
    const to = slot(18, 21, 30);
    const rq = await requestMove({ bookingId: bk.b.id, startAt: to, fieldId: f2.id, oldSlot: { outcome: "open" }, actor });
    expect(rq.status).toBe("requested");
    const pv = await prev(s.id, single(f1.id, start), { overwrite: true });
    const r = await openSlots(s.id, single(f1.id, start), actor, { overwrite: true, previewToken: pv.previewToken });
    expect(r.status).toBe("applied");
    expect(await statusOf(bk.b.id)).toBe("CANCELLED");
    const [req] = await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, bk.b.id));
    expect(req!.status).not.toBe("pending");
    expect((await activeEvents(f2.id)).filter((e) => e.source === "move_hold")).toHaveLength(0);
  });

  it("9. a slot held by a move request is excluded `held` and the hold stays; a legacy CONFLICT_REPORTED is excluded `booked`", async () => {
    const x = await oneField();
    const held = slot(19, 20);
    await db.insert(schema.externalEvents).values({ structureId: x.s.id, fieldId: x.f.id, startAt: held, endAt: plus(held, 90), kind: "busy", source: "move_hold", note: "Spostamento in attesa" });
    const r = await openSlots(x.s.id, single(x.f.id, held), x.actor, { overwrite: true });
    expect(r).toMatchObject({ status: "rejected", reason: "nothing_to_open" });
    expect((await activeEvents(x.f.id)).filter((e) => e.source === "move_hold")).toHaveLength(1);

    const other = slot(19, 21, 30);
    const b = await insertBooking(w, x.s, x.f.id, other);
    expect((await legacyReportConflict({ bookingId: b.id, reason: "other", details: "Campo allagato", actor: x.actor })).status).toBe("applied");
    const p = await prev(x.s.id, single(x.f.id, other), { overwrite: true });
    expect(reasonAt(p, other)).toMatchObject({ status: "excluded", reason: "booked" });
  });
});

describe("verifiche, idempotenza e concorrenza", () => {
  it("10. a check with two candidates: the opened field leaves it and the bus is told; a single-candidate check is cancelled", async () => {
    const s = await w.structure();
    const f1 = await w.field(s.id);
    await w.field(s.id);
    const s2 = await w.structure();
    const g1 = await w.field(s2.id);
    const start = slot(20, 20);
    const p = await w.player({ order: [f1.id, g1.id], auto: false });
    await search(p.id, start);
    const check = (await checksFor(f1.id, start))[0]!;
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    try {
      await openSlots(s.id, single(f1.id, start), gestoreActor(s.gestoreId));
    } finally {
      off();
    }
    const cand = await db.select().from(schema.availabilityCheckFields).where(eq(schema.availabilityCheckFields.checkId, check.id));
    expect(cand.find((c) => c.fieldId === f1.id)?.droppedReason).toBe("opened");
    expect(events.some((e) => e.type === "check.updated" && e.checkId === check.id)).toBe(true);

    // a structure with a single field: its only candidate leaves, the check is cancelled
    const c2 = (await checksFor(g1.id, start))[0]!;
    await openSlots(s2.id, single(g1.id, start), gestoreActor(s2.gestoreId));
    expect((await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, c2.id)))[0]!.status).toBe("CANCELLED");
  });

  it("11. same key and same content: duplicate with the same openingId, nothing written twice; other content: key_reused", async () => {
    const x = await oneField();
    const key = `k-${randomUUID()}`;
    const spec = { kind: "multi" as const, slots: [{ fieldId: x.f.id, startAt: slot(21, 20) }, { fieldId: x.f.id, startAt: slot(21, 21, 30) }] };
    const first = await openSlots(x.s.id, spec, x.actor, { idempotencyKey: key });
    expect(first.status).toBe("applied");
    const second = await openSlots(x.s.id, spec, x.actor, { idempotencyKey: key });
    expect(second.status).toBe("duplicate");
    if (first.status === "rejected" || second.status === "rejected") throw new Error("unexpected");
    expect(second.openingId).toBe(first.openingId);
    expect(second.preview.included).toBe(6);
    expect(second.preview.slots[0]!.startAt).toBeInstanceOf(Date);
    const audits = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, x.s.id))).filter((a) => a.type === "slots.opened");
    expect(audits).toHaveLength(1);
    expect(await openSlots(x.s.id, single(x.f.id, slot(21, 14)), x.actor, { idempotencyKey: key })).toEqual({ status: "rejected", reason: "key_reused" });
  });

  it("12. concurrency: open + booking commit, double submit, open + closure, overwrite + a booking arriving", async () => {
    // open + a search that books the same slot: at most one booking, the slot never double booked
    const x = await oneField();
    const start = slot(22, 20);
    const p = await w.player({ order: [x.f.id], auto: true });
    await Promise.all([openSlots(x.s.id, single(x.f.id, start), x.actor), search(p.id, start)]);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, x.f.id))).filter((b) => b.status === "BOOKED").length).toBeLessThanOrEqual(1);

    // double submit with the same key
    const k = `k-${randomUUID()}`;
    const d = slot(22, 21, 30);
    const [a, b] = await Promise.all([openSlots(x.s.id, single(x.f.id, d), x.actor, { idempotencyKey: k }), openSlots(x.s.id, single(x.f.id, d), x.actor, { idempotencyKey: k })]);
    expect([a.status, b.status].sort()).toEqual(["applied", "duplicate"]);
    expect(a.status !== "rejected" && b.status !== "rejected" && a.openingId === b.openingId).toBe(true);

    // open + closure of the structure on the same day: both complete, the slot ends open or closed (never inconsistent)
    const y = await oneField();
    const day = dayRange("2037-06-25", TIMES)!;
    const t = slot(24, 20);
    const [o, c] = await Promise.all([openSlots(y.s.id, single(y.f.id, t), y.actor), closeStructure({ structureId: y.s.id, ranges: [day], actor: y.actor })]);
    expect(o.status === "applied" || o.status === "rejected").toBe(true);
    expect(c.status).toBe("applied");
    expect((await activeEvents(y.f.id)).length).toBeGreaterThan(0);

    // overwrite with the token + a booking that arrives meanwhile: nothing outside the preview is cancelled
    const z = await oneField();
    const s1 = slot(25, 20);
    const s2 = slot(25, 21, 30);
    const first = await bookedSlot(w, z.s, z.f, s1);
    const range = { kind: "multi" as const, fieldId: z.f.id, from: s1, to: plus(s2, 90) };
    const pv = await prev(z.s.id, range, { overwrite: true });
    await delegate(z.s, z.f.id, s2);
    const late = await w.player({ order: [z.f.id], auto: true });
    const [res] = await Promise.all([openSlots(z.s.id, range, z.actor, { overwrite: true, previewToken: pv.previewToken }), search(late.id, s2)]);
    const lateBooking = (await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, z.f.id))).find((bk) => bk.startAt.getTime() === s2.getTime());
    if (res.status === "applied") {
      expect(res.cancelledBookingIds).toEqual([first.b.id]);
      if (lateBooking) expect(lateBooking.status).toBe("BOOKED");
    } else {
      expect(res).toMatchObject({ status: "rejected", reason: "preview_changed" });
      expect(await statusOf(first.b.id)).toBe("BOOKED");
    }
  });

  it("13. a started slot never opens; an arbitration error after the commit still answers applied", async () => {
    const x = await oneField();
    const t = slot(26, 20);
    expect(await openSlots(x.s.id, single(x.f.id, t), x.actor, { now: plus(t, 91) })).toMatchObject({ status: "rejected", reason: "nothing_to_open" });
    // a meta': le mezz'ore gia' iniziate restano fuori, le altre si aprono (Trello #123)
    const half = await previewOpenSlots(x.s.id, single(x.f.id, t), { now: plus(t, 29) });
    expect(half).toMatchObject({ included: 2, excluded: 1 });
    expect(await stateAt(x.f.id, t)).toBeUndefined();
    arb.fail = true;
    const r = await openSlots(x.s.id, single(x.f.id, t), x.actor);
    expect(r.status).toBe("applied");
    expect(await stateAt(x.f.id, t)).toBe("VERIFIED_FREE");
  });
});

describe("fase 4: elenco per l'agente e audit perField", () => {
  it("14. withBookings: bookingList (stessi id e ordine del codice) e leftAfterSkip; l'anteprima senza withBookings non li porta", async () => {
    const x = await oneField();
    const t1 = slot(50, 20);
    const t2 = slot(50, 21, 30);
    const b1 = await bookedSlot(w, x.s, x.f, t1);
    const range = { kind: "multi" as const, fieldId: x.f.id, from: t1, to: plus(t2, 90) };
    const withList = await prev(x.s.id, range, { overwrite: true, withBookings: true });
    expect(withList.bookingList?.map((b) => b.id)).toEqual([b1.b.id]);
    expect(withList.bookingList![0]).toMatchObject({ code: b1.b.code, fieldId: x.f.id });
    expect(withList.leftAfterSkip).toBe(true); // lo slot delle 21:30 si aprirebbe lo stesso
    expect(withList.previewToken).toBe(bookingsToken(withList.bookingList!));
    const only = await prev(x.s.id, single(x.f.id, t1), { overwrite: true, withBookings: true });
    expect(only.leftAfterSkip).toBe(false); // lasciata la prenotazione non resta nulla
    const plain = await prev(x.s.id, range, { overwrite: true });
    expect(plain).not.toHaveProperty("bookingList");
    expect(plain).not.toHaveProperty("leftAfterSkip");
    const noOverwrite = await prev(x.s.id, range, { withBookings: true });
    expect(noOverwrite).not.toHaveProperty("bookingList");
  });

  it("15. l'audit slots.opened porta perField: gli intervalli uniti degli slot davvero aperti, per campo", async () => {
    const x = await oneField();
    const r = await openSlots(x.s.id, { kind: "multiple", fieldId: x.f.id, from: slot(51, 15, 30), to: slot(51, 21, 30) }, x.actor);
    expect(r.status).toBe("applied");
    const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "slots.opened"))).find((a) => (a.payload as { openingId?: string }).openingId === (r as { openingId: string }).openingId)!;
    expect((audit.payload as { perField: unknown }).perField).toEqual([{ fieldId: x.f.id, ranges: [{ from: slot(51, 15, 30).toISOString(), to: slot(51, 21, 30).toISOString() }] }]);
    // slot separati: due intervalli
    const y = await oneField();
    const r2 = await openSlots(y.s.id, { kind: "multi", slots: [{ fieldId: y.f.id, startAt: slot(52, 15, 30) }, { fieldId: y.f.id, startAt: slot(52, 20) }] }, y.actor);
    const a2 = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "slots.opened"))).find((a) => (a.payload as { openingId?: string }).openingId === (r2 as { openingId: string }).openingId)!;
    expect((a2.payload as { perField: Array<{ ranges: unknown[]; more?: number }> }).perField[0]!.ranges).toHaveLength(2);
    expect((a2.payload as { perField: Array<{ more?: number }> }).perField[0]!.more).toBeUndefined();
  });
});
