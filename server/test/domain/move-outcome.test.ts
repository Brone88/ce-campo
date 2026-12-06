/**
 * Trello #103 fase 2: la richiesta di spostamento del gestore porta l'esito del vecchio orario (occupato da terzi, chiuso con nota,
 * aperto). L'esito vale solo se il giocatore accetta; rifiuto, scadenza e ritiro non toccano niente.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerMoveRequest, cancelMoveRequest, requestMove, setDomainConfig } from "../../src/domain";
import { World, bookingOfSearch, closeDb, db, delegate, gestoreActor, insertBooking, migrateOnce, plus, resetConfig, schema, search, slot } from "./helpers";

const worlds: World[] = [];
let w = new World();
beforeAll(async () => {
  await migrateOnce();
});
beforeEach(() => {
  resetConfig();
  setDomainConfig({ moveRequests: true });
  w = new World();
  worlds.push(w);
});
afterAll(async () => {
  setDomainConfig({ moveRequests: false });
  for (const x of worlds) await x.cleanup();
  await closeDb();
});

const playerActor = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
type OldSlot = { outcome: "busy" | "closed" | "open"; note?: string };

/** Prenotazione automatica sul campo 1 (20:00 del giorno `day`), con un secondo campo e lo slot già aperto. */
async function booked(day: number) {
  const s = await w.structure();
  const f = await w.field(s.id);
  const f2 = await w.field(s.id);
  const start = slot(day, 20);
  await delegate(s, f.id, start);
  const p = await w.player({ order: [f.id], auto: true });
  const b = (await bookingOfSearch((await search(p.id, start)).id))!;
  return { s, f, f2, p, b, start, actor: gestoreActor(s.gestoreId) };
}
type X = Awaited<ReturnType<typeof booked>>;
const ask = (x: X, to: Date, oldSlot?: OldSlot, extra: { fieldId?: string; idempotencyKey?: string } = {}) =>
  requestMove({ bookingId: x.b.id, startAt: to, oldSlot, actor: x.actor, ...extra });
const accept = (x: X, requestId: string) => answerMoveRequest({ requestId, answer: "accept", actor: playerActor(x.p.id) });
const active = async (fieldId: string) => (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId))).filter((e) => !e.releasedAt && e.source !== "move_hold");
const rowState = async (fieldId: string, start: Date, end = plus(start, 90)) =>
  (await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, fieldId), eq(schema.slotStates.startAt, start), eq(schema.slotStates.endAt, end))))[0]?.state;
const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
const idOf = (r: Awaited<ReturnType<typeof requestMove>>) => {
  if (r.status !== "requested") throw new Error(r.status);
  return r.requestId;
};

describe("la proposta del gestore: l'esito del vecchio orario e' facoltativo, la nota di «chiuso» no", () => {
  it("1. chiuso senza nota: old_slot_note_required; la chiave non si consuma; il giocatore non e' toccato", async () => {
    const x = await booked(10);
    const key = `k-${randomUUID()}`;
    const to = slot(10, 21, 30);
    expect(await ask(x, to, { outcome: "closed" }, { idempotencyKey: key })).toEqual({ status: "old_slot_note_required" });
    expect(await ask(x, to, { outcome: "closed", note: "   " }, { idempotencyKey: key })).toEqual({ status: "old_slot_note_required" });
    expect(await ask(x, to, { outcome: "busy", note: "x".repeat(301) }, { idempotencyKey: key })).toEqual({ status: "note_too_long" });
    expect(await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, key))).toHaveLength(0);
    expect(await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, x.b.id))).toHaveLength(0);
    // la richiesta del giocatore ignora oldSlot e lascia le colonne a NULL
    const r = await requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "busy" }, actor: playerActor(x.p.id) });
    const [row] = await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, idOf(r)));
    expect(row).toMatchObject({ requestedBy: "player", oldSlotOutcome: null, oldSlotNote: null });
  });

  it("6. la stessa proposta con lo stesso esito e' duplicate; con un altro esito e' request_pending", async () => {
    const x = await booked(11);
    const to = slot(11, 21, 30);
    expect((await ask(x, to, { outcome: "open" })).status).toBe("requested");
    expect(await ask(x, to, { outcome: "open" })).toEqual({ status: "duplicate" });
    expect(await ask(x, to, { outcome: "busy" })).toEqual({ status: "request_pending" });
    expect(await ask(x, to, { outcome: "closed", note: "Lavori" })).toEqual({ status: "request_pending" });
  });
});

describe("quando il giocatore accetta", () => {
  it("2a. stesso campo 20:00 -> 20:30 con busy: un evento 20:00-20:30, la prenotazione resta e il nuovo orario e' suo", async () => {
    const x = await booked(12);
    const to = slot(12, 20, 30);
    const id = idOf(await ask(x, to, { outcome: "busy", note: "Torneo" }));
    expect(await accept(x, id)).toEqual({ status: "accepted" });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", startAt: to, fieldId: x.f.id });
    const evs = await active(x.f.id);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "busy", note: "Torneo" });
    expect([evs[0]!.startAt.getTime(), evs[0]!.endAt.getTime()]).toEqual([x.start.getTime(), to.getTime()]);
    const audit = (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, evs[0]!.id))).find((a) => a.type === "external.booking.recorded");
    expect(audit?.payload).toMatchObject({ moveRequestId: id });
  });

  it("2b. 20:30 -> 20:00 con closed: il resto 21:30-22:00 si chiude con la nota", async () => {
    const x = await booked(13);
    // un'altra prenotazione fuori griglia, spostata sul 20:00 che il campo 1 non ha piu'
    const s = await w.structure();
    const f = await w.field(s.id);
    const from = slot(13, 20, 30);
    const b = await insertBooking(w, s, f.id, from);
    const to = slot(13, 20);
    const actor = gestoreActor(s.gestoreId);
    const r = await requestMove({ bookingId: b.id, startAt: to, oldSlot: { outcome: "closed", note: "Lavori" }, actor });
    expect(await answerMoveRequest({ requestId: idOf(r), answer: "accept", actor: playerActor(b.userId!) })).toEqual({ status: "accepted" });
    const evs = await active(f.id);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "closed", note: "Lavori" });
    expect([evs[0]!.startAt.getTime(), evs[0]!.endAt.getTime()]).toEqual([plus(to, 90).getTime(), plus(from, 90).getTime()]);
    expect(x.b.id).toBeTruthy();
  });

  it("2c. su un altro campo: busy occupa tutto il vecchio slot, open lo lascia aperto", async () => {
    const x = await booked(14);
    const to = slot(14, 21, 30);
    const id = idOf(await ask(x, to, { outcome: "busy" }, { fieldId: x.f2.id }));
    expect(await accept(x, id)).toEqual({ status: "accepted" });
    expect(await bookingRow(x.b.id)).toMatchObject({ fieldId: x.f2.id, startAt: to });
    const evs = await active(x.f.id);
    expect(evs).toHaveLength(1);
    expect([evs[0]!.startAt.getTime(), evs[0]!.endAt.getTime()]).toEqual([x.start.getTime(), plus(x.start, 90).getTime()]);
    expect(await rowState(x.f.id, x.start)).toBe("EXTERNAL_BUSY");

    const y = await booked(15);
    const id2 = idOf(await ask(y, slot(15, 21, 30), { outcome: "open" }, { fieldId: y.f2.id }));
    expect(await accept(y, id2)).toEqual({ status: "accepted" });
    expect(await active(y.f.id)).toHaveLength(0);
    expect(await rowState(y.f.id, y.start)).toBe("VERIFIED_FREE");
  });

  it("3. con busy/closed un'opzione persa di una ricerca automatica sul vecchio slot non si riapre; con open si prenota", async () => {
    for (const [day, outcome] of [[16, "busy"], [17, "open"]] as const) {
      const x = await booked(day);
      const s2 = await w.structure();
      const g = await w.field(s2.id);
      const q = await w.player({ order: [x.f.id, g.id], auto: true });
      const sq = await search(q.id, x.start);
      // l'opzione sul campo 1 e' persa (la partita era prenotata): la ricerca resta attiva sull'altra struttura
      await db.update(schema.searchOptions).set({ state: "lost" }).where(and(eq(schema.searchOptions.searchId, sq.id), eq(schema.searchOptions.fieldId, x.f.id)));
      const id = idOf(await ask(x, slot(day, 21, 30), { outcome }, { fieldId: x.f2.id }));
      expect(await accept(x, id)).toEqual({ status: "accepted" });
      const booking = (await db.select().from(schema.bookings).where(eq(schema.bookings.searchId, sq.id)))[0];
      if (outcome === "busy") {
        expect(booking).toBeUndefined();
        const [o] = await db.select().from(schema.searchOptions).where(and(eq(schema.searchOptions.searchId, sq.id), eq(schema.searchOptions.fieldId, x.f.id)));
        expect(o!.state).toBe("lost");
      } else {
        expect(booking).toMatchObject({ fieldId: x.f.id, status: "BOOKED" });
      }
    }
  });

  it("4. senza esito (eccezione voluta a D44): il vecchio slot non si apre, la riga aperta torna da verificare", async () => {
    const x = await booked(18);
    const id = idOf(await ask(x, slot(18, 21, 30), undefined, { fieldId: x.f2.id }));
    const [req] = await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id));
    expect(req).toMatchObject({ oldSlotOutcome: null, oldSlotNote: null });
    expect(await rowState(x.f.id, x.start)).toBe("VERIFIED_FREE");
    expect(await accept(x, id)).toEqual({ status: "accepted" });
    expect(await rowState(x.f.id, x.start)).toBe("UNKNOWN");
    expect(await active(x.f.id)).toHaveLength(0);
  });
});

describe("senza esito del vecchio orario: torna «Da verificare»", () => {
  it("4b. stesso campo 20:00 -> 20:30: solo la parte lasciata libera torna da verificare, nessuna prenotazione automatica", async () => {
    const x = await booked(20);
    const s2 = await w.structure();
    const g = await w.field(s2.id);
    const q = await w.player({ order: [x.f.id, g.id], auto: true });
    const sq = await search(q.id, x.start);
    await db.update(schema.searchOptions).set({ state: "lost" }).where(and(eq(schema.searchOptions.searchId, sq.id), eq(schema.searchOptions.fieldId, x.f.id)));
    const to = slot(20, 20, 30);
    const id = idOf(await ask(x, to));
    expect(await accept(x, id)).toEqual({ status: "accepted" });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", startAt: to, fieldId: x.f.id });
    expect(await rowState(x.f.id, x.start)).toBe("UNKNOWN");
    expect(await active(x.f.id)).toHaveLength(0);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.searchId, sq.id)))[0]).toBeUndefined();
  });
});

describe("quando non si sposta niente", () => {
  it("5. rifiuto, scadenza e ritiro: vecchio slot e prenotazione invariati, nessun evento scritto", async () => {
    const x = await booked(19);
    const to = slot(19, 21, 30);
    const check = async () => {
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", startAt: x.start, fieldId: x.f.id });
      expect(await rowState(x.f.id, x.start)).toBe("VERIFIED_FREE");
      expect(await active(x.f.id)).toHaveLength(0);
      expect(await active(x.f2.id)).toHaveLength(0);
    };
    const a = idOf(await ask(x, to, { outcome: "busy" }, { fieldId: x.f2.id }));
    expect(await answerMoveRequest({ requestId: a, answer: "decline", actor: playerActor(x.p.id) })).toEqual({ status: "declined" });
    await check();
    const b = idOf(await ask(x, to, { outcome: "closed", note: "Lavori" }, { fieldId: x.f2.id }));
    expect((await cancelMoveRequest({ requestId: b, actor: x.actor })).status).toBe("cancelled");
    await check();
    const c = idOf(await ask(x, to, { outcome: "busy" }, { fieldId: x.f2.id }));
    await db.update(schema.changeRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.changeRequests.id, c));
    expect(await accept(x, c)).toEqual({ status: "expired" });
    await check();
  });
});

describe("fase 4: canale dell'esito e richieste incrociate", () => {
  const recordedAudit = async (fieldId: string) =>
    (await db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.type, "external.booking.recorded"))).filter((a) => (a.payload as { fieldId?: string }).fieldId === fieldId);

  it("7. l'esito «occupato» scritto all'accettazione porta il canale da cui il gestore ha proposto (whatsapp); senza la riga di audit della proposta, l'app", async () => {
    const x = await booked(30);
    const id = idOf(await requestMove({ bookingId: x.b.id, startAt: slot(30, 21, 30), fieldId: x.f2.id, oldSlot: { outcome: "busy" }, actor: { ...x.actor, channel: "whatsapp" } }));
    expect(await accept(x, id)).toEqual({ status: "accepted" });
    expect((await recordedAudit(x.f.id)).map((a) => (a.payload as { channel?: string }).channel)).toEqual(["whatsapp"]);

    const y = await booked(31);
    const id2 = idOf(await requestMove({ bookingId: y.b.id, startAt: slot(31, 21, 30), fieldId: y.f2.id, oldSlot: { outcome: "busy" }, actor: { ...y.actor, channel: "telegram" } }));
    // senza la riga di audit di questa richiesta il canale ripiega sull'app
    await db.execute(sql`delete from events_audit where type = 'booking.move.requested' and payload->>'requestId' = ${id2}`);
    expect(await accept(y, id2)).toEqual({ status: "accepted" });
    expect((await recordedAudit(y.f.id)).map((a) => (a.payload as { channel?: string }).channel)).toEqual(["pwa"]);
  });

  it("8. due richieste che si incrociano (A verso il campo di B, B verso il campo di A): accettare A non si blocca e l'esito dell'orario di A si scrive", async () => {
    const x = await booked(32);
    const to = slot(32, 21, 30);
    // B: una prenotazione sul campo 2 alle 20:00 (altro giocatore) che chiede di andare sul campo 1 alle 21:30
    await delegate(x.s, x.f2.id, slot(32, 20));
    const pB = await w.player({ order: [x.f2.id], auto: true });
    const bB = (await bookingOfSearch((await search(pB.id, slot(32, 20))).id))!;
    expect(bB.fieldId).toBe(x.f2.id);
    const rB = await requestMove({ bookingId: bB.id, startAt: to, fieldId: x.f.id, actor: playerActor(pB.id) });
    expect(["requested", "invalid_field"]).toContain(rB.status);
    const rA = idOf(await ask(x, to, { outcome: "busy" }, { fieldId: x.f2.id }));
    const done = await Promise.race([accept(x, rA), new Promise<string>((r) => setTimeout(() => r("timeout"), 15_000))]);
    expect(done).toEqual({ status: "accepted" });
    expect((await active(x.f.id)).map((e) => [e.startAt, e.endAt])).toContainEqual([x.start, plus(x.start, 90)]);
    expect((await bookingRow(bB.id)).status).toBe("BOOKED");
  });
});
