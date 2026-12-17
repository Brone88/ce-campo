/**
 * S6a (Trello #79/#80): spostamento della partita chiesto dal giocatore. La prenotazione resta com'è finché la struttura non risponde;
 * il nuovo orario è bloccato da `external_events.source = 'move_hold'`; accetta = UPDATE in place (stesso codice).
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, answer, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, optionState, outbox, plus, resetConfig, schema, search, slot } from "./helpers";
import {
  acceptOption,
  answerMoveRequest,
  cancelBookingByPlayer,
  cancelMoveRequest,
  recordExternalEvent,
  removeExternalEvent,
  reportConflict,
  requestMove,
  setDomainConfig,
  sweepExpiredChangeRequests,
  updateExternalEvent,
} from "../../src/domain";
import { activeExternalEvents } from "../../src/agent/queries";
import { bus, type RealtimeEvent } from "../../src/domain/ports";
import { deleteUserAccount } from "../../src/domain/account";

describe.skipIf(!hasDb)("richieste di spostamento del giocatore (Trello #79/#80 S6a)", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => {
    resetConfig();
    setDomainConfig({ moveRequests: true });
  });
  afterAll(async () => {
    setDomainConfig({ moveRequests: false });
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const playerActor = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
  const ask = (x: { b: { id: string }; p: { id: string } }, start: Date, extra: { note?: string; idempotencyKey?: string } = {}) =>
    requestMove({ bookingId: x.b.id, startAt: start, actor: playerActor(x.p.id), ...extra });
  const answerAs = (x: { s: { gestoreId: string } }, requestId: string, answer: "accept" | "decline", reason?: string, key?: string) =>
    answerMoveRequest({ requestId, answer, reason, actor: gestoreActor(x.s.gestoreId), idempotencyKey: key });
  const requestRow = async (id: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id)))[0]!;
  const hold = async (id: string) => (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, id)))[0]!;
  const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
  const withEvents = async <T>(fn: () => Promise<T>) => {
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    try {
      return { r: await fn(), events };
    } finally {
      off();
    }
  };

  /** L'interrogazione della ricerca e' finita (scaduta/annullata): la gamba resta `pending` senza verifica viva. */
  async function dropChecks(searchId: string) {
    const legs = await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, searchId));
    for (const l of legs) {
      if (l.checkId) await db.update(schema.availabilityChecks).set({ status: "CANCELLED" }).where(eq(schema.availabilityChecks.id, l.checkId));
      await db.update(schema.slotStates).set({ state: "UNKNOWN" }).where(and(eq(schema.slotStates.fieldId, l.fieldId), eq(schema.slotStates.startAt, l.startAt), eq(schema.slotStates.state, "CHECKING")));
    }
    await db.update(schema.searchOptions).set({ checkId: null, slotVersion: null }).where(eq(schema.searchOptions.searchId, searchId));
  }

  /** Prenotazione automatica su uno slot delegato di un campo (alle 20:00 del giorno `day`), con il giocatore. */
  async function booked(day: number, opts: { w?: World } = {}) {
    const w = opts.w ?? world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const sr = await search(p.id, start);
    const b = (await bookingOfSearch(sr.id))!;
    return { w, s, f, p, b, start };
  }

  it("crea la richiesta: blocco move_hold con nota, richiesta pending, avviso al gestore, audit ed eventi; la prenotazione non cambia", async () => {
    const x = await booked(10);
    const to = slot(10, 22);
    const key = `m-${randomUUID()}`;
    const { r, events } = await withEvents(() => ask(x, to, { note: "  Posso un'ora dopo?  ", idempotencyKey: key }));
    expect(r.status).toBe("requested");
    const requestId = (r as { requestId: string }).requestId;
    const row = await requestRow(requestId);
    expect(row).toMatchObject({
      status: "pending",
      requestedBy: "player",
      requestedByUserId: x.p.id,
      bookingId: x.b.id,
      structureId: x.s.id,
      fromFieldId: x.f.id,
      toFieldId: x.f.id,
      toPriceCents: 8000,
      note: "Posso un'ora dopo?",
      phoneAttempts: 0,
    });
    expect(row.toStartAt.getTime()).toBe(to.getTime());
    expect(row.toEndAt.getTime()).toBe(plus(to, 90).getTime());
    expect(row.fromStartAt.getTime()).toBe(x.b.startAt.getTime());
    // scade a min(inizio attuale, inizio proposto)
    expect(row.expiresAt.getTime()).toBe(x.b.startAt.getTime());
    expect(row.fallbackAt).toBeInstanceOf(Date);
    const ev = await hold(row.holdEventId!);
    expect(ev).toMatchObject({ source: "move_hold", kind: "busy", fieldId: x.f.id, structureId: x.s.id, releasedAt: null, note: `Spostamento in attesa · #${x.b.code}` });
    expect(ev.startAt.getTime()).toBe(to.getTime());
    // la prenotazione resta com'è
    const b = await bookingRow(x.b.id);
    expect(b).toMatchObject({ status: "BOOKED", fieldId: x.f.id });
    expect(b.startAt.getTime()).toBe(x.b.startAt.getTime());
    const notices = await outbox({ kind: "gestore.move_request", structureId: x.s.id });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.bookingId).toBe(x.b.id);
    expect(notices[0]!.payload).toMatchObject({ requestId, bookingId: x.b.id, code: x.b.code, counterpartName: x.p.name, toStartAt: to.toISOString(), toPriceCents: 8000, note: "Posso un'ora dopo?" });
    expect(await auditOf(x.b.id, "booking.move.requested")).toHaveLength(1);
    expect(events).toContainEqual({ type: "move.requested", structureId: x.s.id, requestId });
    expect(events).toContainEqual({ type: "booking.updated", bookingId: x.b.id, structureId: x.s.id, userId: x.p.id });
    expect(events).toContainEqual({ type: "calendar.updated", structureId: x.s.id, fieldId: x.f.id });
    // la stessa chiave non rifà nulla
    // lo stesso tentativo ripetuto (stessa chiave, stesso orario): gia' fatto
    expect(await ask(x, to, { idempotencyKey: key })).toEqual({ status: "duplicate" });
    expect(await ask(x, to, { idempotencyKey: `m-${randomUUID()}` })).toEqual({ status: "duplicate" });
    expect(await ask(x, slot(10, 22, 30))).toEqual({ status: "request_pending" });
    expect(await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, x.b.id))).toHaveLength(1);
  });

  it("flag spento: disabled, nulla scritto", async () => {
    const x = await booked(11);
    setDomainConfig({ moveRequests: false });
    expect(await ask(x, slot(11, 22))).toEqual({ status: "disabled" });
    expect(await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, x.b.id))).toHaveLength(0);
    expect(await outbox({ kind: "gestore.move_request", structureId: x.s.id })).toHaveLength(0);
  });

  it("spostamento di 30 minuti sullo stesso campo: ammesso (la prenotazione non conta contro se stessa) e, accettato, la prenotazione si sposta", async () => {
    const x = await booked(12);
    const to = plus(x.start, 30);
    const r = await ask(x, to);
    expect(r.status).toBe("requested");
    expect((await bookingRow(x.b.id)).status).toBe("BOOKED");
    const requestId = (r as { requestId: string }).requestId;
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "accepted" });
    const b = await bookingRow(x.b.id);
    expect(b.startAt.getTime()).toBe(to.getTime());
    expect(b.endAt.getTime()).toBe(plus(to, 90).getTime());
    expect(b.status).toBe("BOOKED");
  });

  it("rifiuti: forbidden, not_found, booking_not_active, start_in_past, invalid_start, same_slot, note_too_long", async () => {
    const x = await booked(13);
    const other = await x.w.player();
    expect(await requestMove({ bookingId: x.b.id, startAt: slot(13, 22), actor: playerActor(other.id) })).toEqual({ status: "forbidden" });
    // il gestore di un'altra struttura non puo' chiedere (il gestore della struttura si’: S7)
    const elsewhere = await x.w.structure();
    expect(await requestMove({ bookingId: x.b.id, startAt: slot(13, 22), oldSlot: { outcome: "open" }, actor: gestoreActor(elsewhere.gestoreId) })).toEqual({ status: "forbidden" });
    expect(await requestMove({ bookingId: randomUUID(), startAt: slot(13, 22), actor: playerActor(x.p.id) })).toEqual({ status: "not_found" });
    expect(await ask(x, new Date(Date.now() - 3600_000))).toEqual({ status: "start_in_past" });
    expect(await ask(x, new Date("not a date"))).toEqual({ status: "invalid_start" });
    // il nuovo inizio e' alle :00 o alle :30 (Trello #123)
    expect(await ask(x, slot(13, 22, 15))).toEqual({ status: "start_not_aligned" });
    expect(await ask(x, slot(13, 22, 45))).toEqual({ status: "start_not_aligned" });
    // il nuovo inizio cade negli orari di apertura (14:00-23:00); la fine puo' sforare (#146)
    expect(await ask(x, slot(13, 13, 30))).toEqual({ status: "outside_hours" });
    expect(await ask(x, slot(13, 23))).toEqual({ status: "outside_hours" });
    expect(await ask(x, slot(13, 0))).toEqual({ status: "outside_hours" });
    expect(await ask(x, x.start)).toEqual({ status: "same_slot" });
    expect(await ask(x, slot(13, 22), { note: "x".repeat(301) })).toEqual({ status: "note_too_long" });
    expect(await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, x.b.id))).toHaveLength(0);
    // prenotazione annullata: non attiva
    expect(await cancelBookingByPlayer({ bookingId: x.b.id, userId: x.p.id, actor: playerActor(x.p.id) })).toEqual({ status: "cancelled" });
    expect(await ask(x, slot(13, 22))).toEqual({ status: "booking_not_active" });
  });

  it("slot_not_free: un'altra prenotazione o un evento sul nuovo orario; il rifiuto non brucia la chiave", async () => {
    const x = await booked(14);
    // un'altra prenotazione alle 21:30 sullo stesso campo (21:30-23:00)
    const late = slot(14, 21, 30);
    await delegate(x.s, x.f.id, late);
    const p2 = await x.w.player({ order: [x.f.id], auto: true });
    const b2 = await bookingOfSearch((await search(p2.id, late)).id);
    expect(b2).toBeTruthy();
    expect(await ask(x, slot(14, 22))).toEqual({ status: "slot_not_free" });
    // un evento del gestore sul giorno dopo
    const nextDay = slot(15, 20);
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: nextDay, to: plus(nextDay, 90), actor: gestoreActor(x.s.gestoreId) });
    expect(ev.status).toBe("applied");
    const key = `m-${randomUUID()}`;
    expect(await ask(x, nextDay, { idempotencyKey: key })).toEqual({ status: "slot_not_free" });
    expect((await removeExternalEvent(ev.eventId!, gestoreActor(x.s.gestoreId))).status).toBe("applied");
    // liberato: la stessa chiave del tentativo respinto non è un falso duplicate
    expect((await ask(x, nextDay, { idempotencyKey: key })).status).toBe("requested");
  });

  it("una sola richiesta pending: request_pending (anche con un'altra chiave) e indice unico parziale", async () => {
    const x = await booked(16);
    const first = await ask(x, slot(16, 22), { idempotencyKey: `m-${randomUUID()}` });
    expect(first.status).toBe("requested");
    const key = `m-${randomUUID()}`;
    expect(await ask(x, slot(17, 20), { idempotencyKey: key })).toEqual({ status: "request_pending" });
    const row = await requestRow((first as { requestId: string }).requestId);
    // inserimento diretto di una seconda pending: l'indice parziale lo rifiuta
    await expect(
      db.insert(schema.changeRequests).values({
        bookingId: x.b.id,
        structureId: x.s.id,
        requestedBy: "player",
        fromFieldId: x.f.id,
        fromStartAt: x.b.startAt,
        fromEndAt: x.b.endAt,
        toFieldId: x.f.id,
        toStartAt: slot(18, 20),
        toEndAt: slot(18, 21, 30),
        toPriceCents: 8000,
        expiresAt: row.expiresAt,
      }),
    ).rejects.toThrow();
    // ritirata la prima, la chiave del tentativo respinto vale
    expect((await cancelMoveRequest({ requestId: row.id, actor: playerActor(x.p.id) })).status).toBe("cancelled");
    expect((await ask(x, slot(17, 20), { idempotencyKey: key })).status).toBe("requested");
  });

  it("rifiuto del gestore: blocco rilasciato, esito al giocatore, prenotazione intatta; chi non può rispondere è forbidden; poi duplicate / not_pending", async () => {
    const x = await booked(19);
    const to = slot(19, 22);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    const holdId = (await requestRow(requestId)).holdEventId!;
    // un altro gestore e il giocatore stesso non rispondono
    const w2 = world();
    const s2 = await w2.structure();
    expect(await answerMoveRequest({ requestId, answer: "decline", actor: gestoreActor(s2.gestoreId) })).toEqual({ status: "forbidden" });
    expect(await answerMoveRequest({ requestId, answer: "decline", actor: playerActor(x.p.id) })).toEqual({ status: "forbidden" });
    expect(await answerAs(x, requestId, "decline", "x".repeat(301))).toEqual({ status: "reason_too_long" });

    const { r, events } = await withEvents(() => answerAs(x, requestId, "decline", "Il campo è occupato"));
    expect(r).toEqual({ status: "declined" });
    expect(await requestRow(requestId)).toMatchObject({ status: "declined", declineReason: "Il campo è occupato", resolvedByUserId: x.s.gestoreId });
    expect((await hold(holdId)).releasedAt).toBeInstanceOf(Date);
    const b = await bookingRow(x.b.id);
    expect(b.startAt.getTime()).toBe(x.b.startAt.getTime());
    const res = await outbox({ kind: "player.move_result", userId: x.p.id });
    expect(res).toHaveLength(1);
    expect(res[0]!.payload).toMatchObject({ outcome: "declined", code: x.b.code, startAt: x.b.startAt.toISOString() });
    expect(await auditOf(x.b.id, "booking.move.declined")).toHaveLength(1);
    expect(events).toContainEqual({ type: "booking.updated", bookingId: x.b.id, structureId: x.s.id, userId: x.p.id });
    expect(events).toContainEqual({ type: "calendar.updated", structureId: x.s.id, fieldId: x.f.id });
    expect(await answerAs(x, requestId, "decline")).toEqual({ status: "duplicate" });
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "not_pending" });
    // di nuovo libera di chiedere
    expect((await ask(x, to)).status).toBe("requested");
  });

  it("rifiuto: le opzioni di un'altra ricerca bloccate dal blocco si riaprono e si rivalutano", async () => {
    const x = await booked(20);
    const first = await x.w.field((await x.w.structure()).id); // prima scelta mai verificata: la ricerca resta viva
    const p2 = await x.w.player({ order: [first.id, x.f.id] });
    const to = slot(20, 22);
    const sr = await search(p2.id, to);
    expect((await optionState(sr.id, x.f.id))?.state).toBe("pending");
    // con una verifica viva sullo slot la richiesta e' rifiutata (lo slot si sta chiedendo al gestore)
    expect(await ask(x, to)).toEqual({ status: "slot_not_free" });
    await dropChecks(sr.id);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    // il blocco non chiude le gambe di altre ricerche: restano in attesa, la ricerca resta viva e nessuno e' avvisato «nessuna disponibilita»
    expect((await optionState(sr.id, x.f.id))?.state).toBe("pending");
    expect(await answerAs(x, requestId, "decline")).toEqual({ status: "declined" });
    expect((await optionState(sr.id, x.f.id))?.state).toBe("pending");
  });

  it("ritiro del giocatore: blocco rilasciato, l'avviso al gestore non ancora consegnato è ritirato, solo chi ha chiesto ritira", async () => {
    const x = await booked(21);
    const requestId = ((await ask(x, slot(21, 22))) as { requestId: string }).requestId;
    const other = await x.w.player();
    expect(await cancelMoveRequest({ requestId, actor: playerActor(other.id) })).toEqual({ status: "forbidden" });
    expect(await cancelMoveRequest({ requestId, actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "forbidden" });
    const key = `c-${randomUUID()}`;
    expect(await cancelMoveRequest({ requestId, actor: playerActor(x.p.id), idempotencyKey: key })).toEqual({ status: "cancelled" });
    const row = await requestRow(requestId);
    expect(row.status).toBe("cancelled");
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    const [n] = await outbox({ kind: "gestore.move_request", structureId: x.s.id });
    expect(n).toMatchObject({ status: "failed" });
    expect(n!.lastError).toContain("cancelled:");
    expect(await cancelMoveRequest({ requestId, actor: playerActor(x.p.id) })).toEqual({ status: "duplicate" });
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "not_pending" });
  });

  it("accetta: stesso codice, campo e orario aggiornati, prezzo del nuovo slot, storico, vecchio slot libero con le opzioni riaperte, nuovo slot occupato", async () => {
    const w = world();
    const s0 = await w.structure();
    const first = await w.field(s0.id); // prima scelta mai verificata: le ricerche restano vive
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(22, 20);
    await delegate(s, f.id, start);
    const pa = await w.player({ order: [first.id, f.id] });
    const pb = await w.player({ order: [first.id, f.id] });
    const sa = await search(pa.id, start);
    const sb = await search(pb.id, start);
    expect((await acceptOption(sa.id, (await optionState(sa.id, f.id))!.id, { userId: pa.id })).status).toBe("booked");
    expect((await optionState(sb.id, f.id))?.state).toBe("lost");
    const b = (await bookingOfSearch(sa.id))!;
    // il listino del campo cambia: il nuovo orario costa quanto il campo oggi
    await db.update(schema.fields).set({ price90Cents: 9500 }).where(eq(schema.fields.id, f.id)); // il prezzo della prenotazione non si rivede
    const to = slot(22, 22);
    const requestId = ((await ask({ b, p: pa }, to)) as { requestId: string }).requestId;

    const { r, events } = await withEvents(() => answerAs({ s }, requestId, "accept"));
    expect(r).toEqual({ status: "accepted" });
    const after = await bookingRow(b.id);
    expect(after).toMatchObject({ code: b.code, status: "BOOKED", fieldId: f.id, priceCents: 8000 });
    expect(after.startAt.getTime()).toBe(to.getTime());
    expect(after.endAt.getTime()).toBe(plus(to, 90).getTime());
    const moves = (after.snapshot as { moves?: Array<{ requestId: string; from: { startAt: string; priceCents: number } }> }).moves!;
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ requestId, from: { startAt: start.toISOString(), priceCents: 8000 } });
    const row = await requestRow(requestId);
    expect(row).toMatchObject({ status: "accepted", resolvedByUserId: s.gestoreId });
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    // esito al giocatore con lo slot nuovo
    const res = await outbox({ kind: "player.move_result", userId: pa.id });
    expect(res[0]!.payload).toMatchObject({ outcome: "accepted", code: b.code, startAt: to.toISOString() });
    expect(await auditOf(b.id, "booking.moved")).toHaveLength(1);
    expect(events).toContainEqual({ type: "calendar.updated", structureId: s.id, fieldId: f.id });
    expect(events).toContainEqual({ type: "booking.updated", bookingId: b.id, structureId: s.id, userId: pa.id });
    // vecchio slot di nuovo libero (delega): chi era stato battuto può prenotarlo
    expect((await optionState(sb.id, f.id))?.state).toBe("available");
    // nuovo slot occupato: un'altra prenotazione lì è impossibile
    const allBookings = await db.select().from(schema.bookings).where(eq(schema.bookings.fieldId, f.id));
    expect(allBookings).toHaveLength(1);
    expect(await answerAs({ s }, requestId, "accept")).toEqual({ status: "duplicate" });
  });

  it("un evento esterno sul nuovo orario durante l'attesa: richiesta declinata (slot_not_free), blocco rilasciato, prenotazione intatta, esito al giocatore", async () => {
    const x = await booked(23);
    const to = slot(23, 22);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    // il gestore registra comunque un evento sul nuovo orario (il blocco non lo impedisce): la richiesta si chiude subito
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: to, to: plus(to, 90), actor: gestoreActor(x.s.gestoreId) });
    expect(ev.status).toBe("applied");
    const row = await requestRow(requestId);
    expect(row).toMatchObject({ status: "declined", declineReason: "slot_not_free" });
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "not_pending" });
    const b = await bookingRow(x.b.id);
    expect(b.startAt.getTime()).toBe(x.b.startAt.getTime());
    const res = await outbox({ kind: "player.move_result", userId: x.p.id });
    expect(res[0]!.payload).toMatchObject({ outcome: "declined" });
  });

  it("corsa: accetta contro annullamento del giocatore: nessun blocco resta, la richiesta si chiude, la prenotazione annullata non ha nulla di pendente", async () => {
    const x = await booked(24);
    const requestId = ((await ask(x, slot(24, 22))) as { requestId: string }).requestId;
    const [a, c] = await Promise.all([answerAs(x, requestId, "accept"), cancelBookingByPlayer({ bookingId: x.b.id, userId: x.p.id, actor: playerActor(x.p.id) })]);
    expect(c.status).toBe("cancelled");
    expect(["accepted", "not_pending"]).toContain(a.status);
    const row = await requestRow(requestId);
    expect(row.status).not.toBe("pending");
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    expect((await bookingRow(x.b.id)).status).toBe("CANCELLED");
  });

  it("l'annullamento del giocatore chiude la richiesta pendente e rilascia il blocco", async () => {
    const x = await booked(25);
    const requestId = ((await ask(x, slot(25, 22))) as { requestId: string }).requestId;
    expect(await cancelBookingByPlayer({ bookingId: x.b.id, userId: x.p.id, actor: playerActor(x.p.id) })).toEqual({ status: "cancelled" });
    const row = await requestRow(requestId);
    expect(row).toMatchObject({ status: "cancelled", declineReason: "booking_cancelled_by_player" });
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    expect(await auditOf(x.b.id, "booking.move.closed")).toHaveLength(1);
  });

  it("l'annullamento della struttura (S3b) chiude la richiesta pendente e rilascia il blocco", async () => {
    const x = await booked(26);
    const requestId = ((await ask(x, slot(26, 22))) as { requestId: string }).requestId;
    expect((await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s.gestoreId) })).status).toBe("applied");
    const row = await requestRow(requestId);
    expect(row).toMatchObject({ status: "cancelled", declineReason: "booking_cancelled_by_structure" });
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    expect((await bookingRow(x.b.id)).status).toBe("CANCELLED");
    // nessuna richiesta nuova su una prenotazione annullata
    expect(await ask(x, slot(26, 22))).toEqual({ status: "booking_not_active" });
  });

  it("scadenza: lo sweep (filtrato, con l'ora passata come argomento) scade la richiesta, rilascia il blocco e avvisa solo il giocatore; idempotente", async () => {
    const x = await booked(27);
    // verso un orario piu' vicino: scade prima dell'inizio della partita, quindi il giocatore ne e' avvisato
    const requestId = ((await ask(x, slot(27, 18))) as { requestId: string }).requestId;
    const row = await requestRow(requestId);
    const only = { requestIds: [requestId] };
    expect(await sweepExpiredChangeRequests(10, new Date(row.expiresAt.getTime() - 1), only)).toEqual([]);
    expect((await requestRow(requestId)).status).toBe("pending");
    const done = await sweepExpiredChangeRequests(10, new Date(row.expiresAt.getTime() + 1), only);
    expect(done).toEqual([{ requestId, bookingId: x.b.id }]);
    expect(await requestRow(requestId)).toMatchObject({ status: "expired" });
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    const res = await outbox({ kind: "player.move_result", userId: x.p.id });
    expect(res).toHaveLength(1);
    expect(res[0]!.payload).toMatchObject({ outcome: "expired", startAt: x.b.startAt.toISOString() });
    expect(await outbox({ kind: "player.move_result", structureId: x.s.id })).toHaveLength(0);
    // scaduta per un sistema: nessun utente risolve la richiesta
    expect((await requestRow(requestId)).resolvedByUserId).toBeNull();
    expect(await sweepExpiredChangeRequests(10, new Date(row.expiresAt.getTime() + 1), only)).toEqual([]);
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(1);
  });

  it("scadenza = min(inizio della partita, inizio proposto): spostare a un orario più vicino scade al nuovo inizio", async () => {
    const x = await booked(28);
    const earlier = slot(28, 18);
    const requestId = ((await ask(x, earlier)) as { requestId: string }).requestId;
    expect((await requestRow(requestId)).expiresAt.getTime()).toBe(earlier.getTime());
  });

  it("risposta a una richiesta già scaduta ma non ancora ripulita dallo sweep: expired, nessuno spostamento", async () => {
    const x = await booked(29);
    const requestId = ((await ask(x, slot(29, 22))) as { requestId: string }).requestId;
    await db.update(schema.changeRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.changeRequests.id, requestId));
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "expired" });
    expect(await requestRow(requestId)).toMatchObject({ status: "expired" });
    expect((await bookingRow(x.b.id)).startAt.getTime()).toBe(x.b.startAt.getTime());
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(1);
  });

  it("il blocco non si libera né si modifica a mano (held_by_move_request) e non compare tra gli eventi del gestore per l'agente", async () => {
    const x = await booked(30);
    const to = slot(30, 22);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    const holdId = (await requestRow(requestId)).holdEventId!;
    const actor = gestoreActor(x.s.gestoreId);
    expect(await removeExternalEvent(holdId, actor)).toMatchObject({ status: "rejected", reason: "held_by_move_request" });
    expect(await updateExternalEvent({ eventId: holdId, from: to, to: plus(to, 60), kind: "busy", actor })).toMatchObject({ status: "rejected", reason: "held_by_move_request" });
    expect((await hold(holdId)).releasedAt).toBeNull();
    // un evento normale compare, il blocco no
    const other = slot(31, 20);
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: other, to: plus(other, 90), actor });
    const listed = await activeExternalEvents([x.s.id], new Date(), plus(slot(40, 0), 0));
    expect(listed.map((e) => e.id)).toContain(ev.eventId);
    expect(listed.map((e) => e.id)).not.toContain(holdId);
  });

  it("la chiave di idempotenza vale per la richiesta: la stessa chiave su un'altra richiesta non è un duplicato (risposta e ritiro)", async () => {
    const x = await booked(33);
    const y = await booked(34);
    const key = `k-${randomUUID()}`;
    const r1 = ((await ask(x, slot(33, 22))) as { requestId: string }).requestId;
    const r2 = ((await ask(y, slot(34, 22))) as { requestId: string }).requestId;
    expect(await answerAs(x, r1, "decline", undefined, key)).toEqual({ status: "declined" });
    // la stessa chiave, un'altra richiesta (la pagina del gestore e' rimasta aperta): si esegue davvero
    expect(await answerAs(y, r2, "decline", undefined, key)).toEqual({ status: "declined" });
    expect((await requestRow(r2)).status).toBe("declined");
    // e il ritiro
    const r3 = ((await ask(x, slot(33, 22))) as { requestId: string }).requestId;
    const r4 = ((await ask(y, slot(34, 22))) as { requestId: string }).requestId;
    expect(await cancelMoveRequest({ requestId: r3, actor: playerActor(x.p.id), idempotencyKey: key })).toEqual({ status: "cancelled" });
    expect(await cancelMoveRequest({ requestId: r4, actor: playerActor(y.p.id), idempotencyKey: key })).toEqual({ status: "cancelled" });
    expect((await requestRow(r4)).status).toBe("cancelled");
  });

  it("flag spento: anche risposta e ritiro rispondono disabled; lo sweep di scadenza e la chiusura con la prenotazione restano attivi", async () => {
    const x = await booked(35);
    const requestId = ((await ask(x, slot(35, 22))) as { requestId: string }).requestId;
    setDomainConfig({ moveRequests: false });
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "disabled" });
    expect(await cancelMoveRequest({ requestId, actor: playerActor(x.p.id) })).toEqual({ status: "disabled" });
    expect((await requestRow(requestId)).status).toBe("pending");
    // il blocco gia' creato si rilascia comunque: scadenza
    const row = await requestRow(requestId);
    const done = await sweepExpiredChangeRequests(10, new Date(row.expiresAt.getTime() + 1), { requestIds: [requestId] });
    expect(done).toHaveLength(1);
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
  });

  it("eliminazione dell'account del giocatore con una richiesta pendente e una chiusa: nessun vincolo si rompe, i riferimenti all'utente si annullano", async () => {
    const x = await booked(36);
    const y = await booked(37, { w: x.w });
    const pending = ((await ask(x, slot(36, 22))) as { requestId: string }).requestId;
    const resolved = ((await ask(y, slot(37, 22))) as { requestId: string }).requestId;
    expect(await answerAs(y, resolved, "decline")).toEqual({ status: "declined" });
    const info = await db.transaction((tx) => deleteUserAccount(tx, x.p.id));
    expect(info?.userId).toBe(x.p.id);
    expect(await requestRow(pending)).toMatchObject({ status: "pending", requestedByUserId: null });
    const info2 = await db.transaction((tx) => deleteUserAccount(tx, y.p.id));
    expect(info2?.userId).toBe(y.p.id);
    expect(await requestRow(resolved)).toMatchObject({ status: "declined", requestedByUserId: null });
    // il gestore risponde alla richiesta rimasta: nessun esito da spedire a un account che non c'e' piu'
    expect(await answerAs(x, pending, "decline")).toEqual({ status: "declined" });
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(0);
  });

  it("scadenza all'inizio della partita: la richiesta scade in silenzio (nessun esito al giocatore)", async () => {
    const x = await booked(38);
    const requestId = ((await ask(x, slot(38, 22))) as { requestId: string }).requestId;
    const row = await requestRow(requestId);
    expect(row.expiresAt.getTime()).toBe(x.b.startAt.getTime());
    expect(await sweepExpiredChangeRequests(10, new Date(x.b.startAt.getTime() + 1000), { requestIds: [requestId] })).toHaveLength(1);
    expect((await requestRow(requestId)).status).toBe("expired");
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(0);
  });

  /** Una struttura con un campo delegato e una prima scelta mai verificata (le ricerche restano vive). */
  async function withRival(day: number, rivalAt: number) {
    const w = world();
    const s0 = await w.structure();
    const first = await w.field(s0.id);
    const s = await w.structure();
    const f = await w.field(s.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const pa = await w.player({ order: [first.id, f.id] });
    const pb = await w.player({ order: [first.id, f.id] });
    const sa = await search(pa.id, start);
    const sb = await search(pb.id, plus(start, rivalAt)); // la ricerca del rivale c'e' gia' quando si prenota: la sua opzione diventa `lost`
    expect((await acceptOption(sa.id, (await optionState(sa.id, f.id))!.id, { userId: pa.id })).status).toBe("booked");
    expect((await optionState(sb.id, f.id))?.state).toBe("lost");
    const b = (await bookingOfSearch(sa.id))!;
    return { w, s, f, first, pa, pb, sb, b, start };
  }

  it("un altro giocatore con una ricerca a una sola gamba sul nuovo orario: richiesta e rifiuto/ritiro/scadenza non la chiudono mai (nessun «nessuna disponibilità»); accetta la rende `lost`", async () => {
    const x = await booked(39);
    const pb = await x.w.player({ order: [x.f.id] });
    const to = slot(39, 22);
    const sb = await search(pb.id, to);
    const statusOf = async () => (await db.select().from(schema.searches).where(eq(schema.searches.id, sb.id)))[0]!.status;
    const exhausted = () => outbox({ kind: "player.search_exhausted", userId: pb.id });
    expect(await statusOf()).toBe("SEARCHING");
    for (const how of ["decline", "withdraw", "expire"] as const) {
      await dropChecks(sb.id);
      const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
      expect((await optionState(sb.id, x.f.id))?.state).toBe("pending");
      expect(await statusOf()).toBe("SEARCHING");
      if (how === "decline") await answerAs(x, requestId, "decline");
      else if (how === "withdraw") await cancelMoveRequest({ requestId, actor: playerActor(x.p.id) });
      else await sweepExpiredChangeRequests(10, new Date((await requestRow(requestId)).expiresAt.getTime() + 1), { requestIds: [requestId] });
      expect((await requestRow(requestId)).status).not.toBe("pending");
      expect((await optionState(sb.id, x.f.id))?.state).toBe("pending");
      expect(await statusOf()).toBe("SEARCHING");
      expect(await exhausted()).toHaveLength(0);
    }
    // sul nuovo orario nessuno puo' prenotare finche' il blocco c'e': l'opzione non e' ne' chiusa ne' prenotabile
    await dropChecks(sb.id);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "accepted" });
    expect((await optionState(sb.id, x.f.id))?.state).toBe("lost");
  });

  it("uno spostamento di 30 minuti con l'opzione di un'altra ricerca che copre entrambi gli intervalli: dopo accetta resta `lost`, e un annullamento successivo la riapre", async () => {
    const r = await withRival(40, 30); // 20:30-22:00: si sovrappone a 20:00-21:30 e a 20:30-22:00
    const sb = r.sb;
    const to = plus(r.start, 30);
    const requestId = ((await ask({ b: r.b, p: r.pa }, to)) as { requestId: string }).requestId;
    expect(await answerAs(r, requestId, "accept")).toEqual({ status: "accepted" });
    expect((await optionState(sb.id, r.f.id))?.state).toBe("lost");
    expect(await cancelBookingByPlayer({ bookingId: r.b.id, userId: r.pa.id, actor: playerActor(r.pa.id) })).toEqual({ status: "cancelled" });
    // la delega copre solo 20:00-21:30: l'orario di B non e' piu' occupato ma ancora da verificare, quindi torna in gioco (non `lost`)
    expect((await optionState(sb.id, r.f.id))?.state).not.toBe("lost");
  });

  it("accetta: l'avviso «nuova prenotazione» ancora in coda porta il nuovo orario", async () => {
    const x = await booked(41);
    // l'avviso al gestore e' ancora in coda
    await db.update(schema.notificationsOutbox).set({ status: "pending" }).where(and(eq(schema.notificationsOutbox.kind, "booking.notice"), eq(schema.notificationsOutbox.bookingId, x.b.id)));
    const to = slot(41, 22);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "accepted" });
    const [n] = await outbox({ kind: "booking.notice", bookingId: x.b.id });
    expect(n!.payload).toMatchObject({ startAt: to.toISOString(), endAt: plus(to, 90).toISOString(), code: x.b.code });
  });

  it("dopo uno spostamento la pulizia della sessione avviene al NUOVO orario, non al vecchio", async () => {
    const x = await booked(42);
    const to = slot(42, 18); // piu' presto del vecchio orario? no: 18:00 < 20:00
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    expect(await answerAs(x, requestId, "accept")).toEqual({ status: "accepted" });
    const { sweepSessionCleanups } = await import("../../src/agent/cleanup");
    const only = { bookingIds: [x.b.id], userIds: [x.p.id] };
    const mark = async () => (await bookingRow(x.b.id)).sessionCleanedAt;
    expect((await sweepSessionCleanups(new Date(to.getTime() - 60_000), only)).cleaned).toBe(0);
    expect(await mark()).toBeNull();
    expect((await sweepSessionCleanups(new Date(to.getTime() + 60_000), only)).cleaned).toBe(1);
    expect(await mark()).not.toBeNull();
  });

  it("hasLiveItems: una ricerca che ha prodotto una prenotazione non tiene viva la chat al vecchio orario", async () => {
    const { hasLiveItems } = await import("../../src/agent/queries");
    const x = await booked(43);
    // dopo la prenotazione l'unica cosa viva e' la prenotazione: a un istante dopo il suo inizio non resta nulla (la ricerca, piu' lunga, non conta)
    expect(await hasLiveItems(x.p.id, "player", new Date(x.b.startAt.getTime() + 1000))).toBe(false);
    expect(await hasLiveItems(x.p.id, "player", new Date(x.b.startAt.getTime() - 3600_000))).toBe(true);
  });

  it("corsa accetta contro annullamento: tra le due la coerenza regge (nessun blocco, opzione di B riaperta)", async () => {
    const r = await withRival(44, 0);
    const sb = r.sb;
    const requestId = ((await ask({ b: r.b, p: r.pa }, slot(44, 22))) as { requestId: string }).requestId;
    await Promise.all([answerAs(r, requestId, "accept"), cancelBookingByPlayer({ bookingId: r.b.id, userId: r.pa.id, actor: playerActor(r.pa.id) })]);
    const row = await requestRow(requestId);
    expect(row.status).not.toBe("pending");
    expect((await hold(row.holdEventId!)).releasedAt).toBeInstanceOf(Date);
    expect((await bookingRow(r.b.id)).status).toBe("CANCELLED");
    expect((await db.select().from(schema.externalEvents).where(and(eq(schema.externalEvents.fieldId, r.f.id), eq(schema.externalEvents.source, "move_hold")))).every((e) => e.releasedAt)).toBe(true);
    // la delega e' ancora li' sul vecchio orario: B puo' prenotare (riaperta e rivalutata in entrambi gli ordini)
    expect((await optionState(sb.id, r.f.id))?.state).toBe("available");
  });

  it("un evento che copre sia la prenotazione sia il nuovo orario: il giocatore riceve solo l'annullamento, non «non ha accettato lo spostamento»", async () => {
    const x = await booked(50);
    const to = plus(x.start, 30);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: x.start, to: plus(to, 90), actor: gestoreActor(x.s.gestoreId) });
    expect(ev.status).toBe("applied");
    expect((await bookingRow(x.b.id)).status).toBe("CANCELLED");
    expect(await requestRow(requestId)).toMatchObject({ status: "cancelled", declineReason: "booking_cancelled_by_structure" });
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(0);
    expect((await outbox({ kind: "player.conflict", userId: x.p.id })).length).toBe(1);
  });

  it("una chiusura sul nuovo orario durante l'attesa declina allo stesso modo, e l'evento resta", async () => {
    const x = await booked(45);
    const to = slot(45, 22);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: plus(to, 30), to: plus(to, 120), kind: "closed", actor: gestoreActor(x.s.gestoreId) });
    expect(ev.status).toBe("applied");
    expect(await requestRow(requestId)).toMatchObject({ status: "declined", declineReason: "slot_not_free" });
    const res = await outbox({ kind: "player.move_result", userId: x.p.id });
    expect(res).toHaveLength(1);
    expect(res[0]!.payload).toMatchObject({ outcome: "declined" });
    const [closure] = await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, ev.eventId!));
    expect(closure!.releasedAt).toBeNull();
  });

  it("richiesta rifiutata se lo slot e' gia' promesso: opzione `available` di un altro giocatore, o gamba in attesa con verifica viva", async () => {
    const x = await booked(46);
    const first = await x.w.field((await x.w.structure()).id);
    const to = slot(46, 22);
    // gamba in attesa con verifica viva
    const pb = await x.w.player({ order: [first.id, x.f.id] });
    const sb = await search(pb.id, to);
    expect(await ask(x, to)).toEqual({ status: "slot_not_free" });
    // il gestore dice si': l'opzione e' `available` (promessa a B)
    await answer(x.s, x.f.id, to, "yes");
    expect((await optionState(sb.id, x.f.id))?.state).toBe("available");
    expect(await ask(x, to)).toEqual({ status: "slot_not_free" });
    expect(await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, x.b.id))).toHaveLength(0);
    // la stessa A puo' chiedere uno slot dove B non ha nulla
    expect((await ask(x, slot(46, 17))).status).toBe("requested");
  });

  it("il blocco non tocca le righe di slot: uno slot VERIFIED_FREE resta tale durante l'attesa e dopo il rifiuto", async () => {
    const x = await booked(47);
    const to = slot(47, 22);
    await db.insert(schema.slotStates).values({ fieldId: x.f.id, startAt: to, endAt: plus(to, 90), state: "VERIFIED_FREE" });
    const rowOf = async () => (await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, x.f.id), eq(schema.slotStates.startAt, to))))[0]!;
    const before = await rowOf();
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    expect((await rowOf()).state).toBe("VERIFIED_FREE");
    expect((await rowOf()).version).toBe(before.version);
    expect(await answerAs(x, requestId, "decline")).toEqual({ status: "declined" });
    expect(await rowOf()).toMatchObject({ state: "VERIFIED_FREE", version: before.version });
  });

  it("un'apertura chiesta durante l'attesa su quello slot e' respinta (held); dopo il rifiuto si apre", async () => {
    const x = await booked(48);
    const to = slot(48, 21, 30);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    await expect(delegate(x.s, x.f.id, to)).rejects.toThrow(/nothing_to_open/);
    const state = async () => (await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, x.f.id), eq(schema.slotStates.startAt, to))))[0]?.state;
    expect(await state()).not.toBe("VERIFIED_FREE");
    expect(await answerAs(x, requestId, "decline")).toEqual({ status: "declined" });
    await delegate(x.s, x.f.id, to);
    expect(await state()).toBe("VERIFIED_FREE");
  });

  it("sweepOrphanLegs salta i gruppi sotto un blocco (restano in attesa senza verifica finche' la richiesta non si risolve)", async () => {
    const { sweepOrphanLegs } = await import("../../src/domain");
    const x = await booked(49);
    const first = await x.w.field((await x.w.structure()).id);
    const pb = await x.w.player({ order: [first.id, x.f.id] });
    const to = slot(49, 22);
    const sb = await search(pb.id, to);
    await dropChecks(sb.id);
    const requestId = ((await ask(x, to)) as { requestId: string }).requestId;
    const later = new Date(Date.now() + 3600_000);
    await sweepOrphanLegs(later, 200);
    // nessuna verifica aperta per la gamba sotto il blocco
    expect((await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, sb.id))).find((o) => o.fieldId === x.f.id)!.checkId).toBeNull();
    expect(await answerAs(x, requestId, "decline")).toEqual({ status: "declined" });
    // rilasciato, la gamba si rivaluta: ora c'e' una verifica
    const leg = (await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, sb.id))).find((o) => o.fieldId === x.f.id)!;
    expect(leg.checkId).not.toBeNull();
  });

  it("sul calendario del gestore il blocco ha la sua nota", async () => {
    const x = await booked(32);
    const requestId = ((await ask(x, slot(32, 22))) as { requestId: string }).requestId;
    const [ev] = await db.select().from(schema.externalEvents).where(and(eq(schema.externalEvents.fieldId, x.f.id), eq(schema.externalEvents.source, "move_hold"), eq(schema.externalEvents.id, (await requestRow(requestId)).holdEventId!)));
    expect(ev!.note).toBe(`Spostamento in attesa · #${x.b.code}`);
  });

  describe("move.updated (Trello #108): ogni uscita da pending, una volta sola", () => {
    const updated = (events: RealtimeEvent[], requestId: string) => events.filter((e) => e.type === "move.updated" && e.requestId === requestId);

    it("richiesta del giocatore: nessun move.updated alla creazione; rifiuto, accetta, ritiro, scadenza, chiusura con la prenotazione e evento sullo slot lo pubblicano", async () => {
      const a = await booked(40);
      const created = await withEvents(() => ask(a, slot(40, 22)));
      const idA = (created.r as { requestId: string }).requestId;
      expect(updated(created.events, idA)).toHaveLength(0);
      const dec = await withEvents(() => answerAs(a, idA, "decline"));
      expect(updated(dec.events, idA)).toEqual([{ type: "move.updated", structureId: a.s.id, requestId: idA }]);
      // già chiusa: nessun secondo evento
      expect(updated((await withEvents(() => answerAs(a, idA, "decline"))).events, idA)).toHaveLength(0);

      const b = await booked(41);
      const idB = ((await ask(b, slot(41, 22))) as { requestId: string }).requestId;
      expect(updated((await withEvents(() => answerAs(b, idB, "accept"))).events, idB)).toHaveLength(1);

      const c = await booked(42);
      const idC = ((await ask(c, slot(42, 22))) as { requestId: string }).requestId;
      expect(updated((await withEvents(() => cancelMoveRequest({ requestId: idC, actor: playerActor(c.p.id) }))).events, idC)).toHaveLength(1);

      const d = await booked(43);
      const idD = ((await ask(d, slot(43, 18))) as { requestId: string }).requestId;
      const rowD = await requestRow(idD);
      const exp = await withEvents(() => sweepExpiredChangeRequests(10, new Date(rowD.expiresAt.getTime() + 1), { requestIds: [idD] }));
      expect(updated(exp.events, idD)).toHaveLength(1);

      const e = await booked(44);
      const idE = ((await ask(e, slot(44, 22))) as { requestId: string }).requestId;
      const closed = await withEvents(() => cancelBookingByPlayer({ bookingId: e.b.id, userId: e.p.id, actor: playerActor(e.p.id) }));
      expect(updated(closed.events, idE)).toEqual([{ type: "move.updated", structureId: e.s.id, requestId: idE }]);

      const f = await booked(45);
      const toF = slot(45, 22);
      const idF = ((await ask(f, toF)) as { requestId: string }).requestId;
      const onSlot = await withEvents(() => recordExternalEvent({ structureId: f.s.id, fieldId: f.f.id, from: toF, to: plus(toF, 90), actor: gestoreActor(f.s.gestoreId) }));
      expect(updated(onSlot.events, idF)).toHaveLength(1);
    });

    it("proposta del gestore: il giocatore che rifiuta o il gestore che ritira pubblicano move.updated", async () => {
      const x = await booked(46);
      const to = slot(46, 22);
      const r = await withEvents(() => requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) }));
      const id = (r.r as { requestId: string }).requestId;
      expect(updated(r.events, id)).toHaveLength(0);
      expect(updated((await withEvents(() => cancelMoveRequest({ requestId: id, actor: gestoreActor(x.s.gestoreId) }))).events, id)).toEqual([{ type: "move.updated", structureId: x.s.id, requestId: id }]);
      const id2 = ((await requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) })) as { requestId: string }).requestId;
      const ans = await withEvents(() => answerMoveRequest({ requestId: id2, answer: "decline", actor: playerActor(x.p.id) }));
      expect(updated(ans.events, id2)).toHaveLength(1);
    });
  });
});
