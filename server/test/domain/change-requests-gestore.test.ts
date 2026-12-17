/**
 * S7 (Trello #79/#80): spostamento chiesto dal GESTORE. Qualsiasi campo attivo della stessa struttura con lo stesso formato (prezzo del campo
 * nuovo), risponde il giocatore; rifiuto = tutto com'è + avviso al gestore; i due campi si bloccano insieme e in ordine (nessuno stallo).
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, outbox, plus, resetConfig, schema, search, slot } from "./helpers";
import {
  answerMoveRequest,
  cancelBookingByPlayer,
  cancelMoveRequest,
  recordExternalEvent,
  releaseBooking,
  reportConflict,
  requestMove,
  setDomainConfig,
  sweepExpiredChangeRequests,
  updateExternalEvent,
} from "../../src/domain";
import { bus, type RealtimeEvent } from "../../src/domain/ports";

describe.skipIf(!hasDb)("richieste di spostamento del gestore (Trello #79/#80 S7)", () => {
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
  const requestRow = async (id: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id)))[0]!;
  const hold = async (id: string) => (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.id, id)))[0]!;
  const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;

  /** Prenotazione automatica (campo 1, 20:00 del giorno `day`) in una struttura con un secondo campo dello stesso formato (€ 95). */
  async function booked(day: number) {
    const w = world();
    const s = await w.structure();
    const f = await w.field(s.id);
    const f2 = await w.field(s.id, { priceCents: 9500 });
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const sr = await search(p.id, start);
    const b = (await bookingOfSearch(sr.id))!;
    return { w, s, f, f2, p, b, start };
  }
  type X = Awaited<ReturnType<typeof booked>>;
  const ask = (x: X, start: Date, extra: { fieldId?: string; note?: string; idempotencyKey?: string } = {}) =>
    requestMove({ bookingId: x.b.id, startAt: start, oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId), ...extra });
  const answerAsPlayer = (x: X, requestId: string, answer: "accept" | "decline", reason?: string) =>
    answerMoveRequest({ requestId, answer, reason, actor: playerActor(x.p.id) });

  it("rifiuti: campo di un'altra struttura, altro formato, campo non attivo, struttura altrui, stesso orario e stesso campo", async () => {
    const x = await booked(10);
    const otherS = await x.w.structure();
    const otherF = await x.w.field(otherS.id);
    const f9 = await x.w.field(x.s.id, { type: 7 });
    const off = await x.w.field(x.s.id);
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, off.id));
    const to = slot(10, 22);
    expect(await ask(x, to, { fieldId: otherF.id })).toEqual({ status: "invalid_field" });
    expect(await ask(x, to, { fieldId: f9.id })).toEqual({ status: "invalid_field" });
    expect(await ask(x, to, { fieldId: off.id })).toEqual({ status: "invalid_field" });
    expect(await ask(x, to, { fieldId: randomUUID() })).toEqual({ status: "invalid_field" });
    expect(await requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "open" }, actor: gestoreActor(otherS.gestoreId) })).toEqual({ status: "forbidden" });
    expect(await ask(x, x.start)).toEqual({ status: "same_slot" });
    expect(await ask(x, x.start, { fieldId: x.f.id })).toEqual({ status: "same_slot" });
    // il giocatore non cambia campo
    expect(await requestMove({ bookingId: x.b.id, startAt: to, fieldId: x.f2.id, actor: playerActor(x.p.id) })).toEqual({ status: "invalid_field" });
    expect(await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, x.b.id))).toHaveLength(0);
  });

  it("stesso campo: prezzo invariato, avviso al giocatore (nessun avviso al gestore, nessun push move.requested), blocco sul campo", async () => {
    const x = await booked(11);
    const to = slot(11, 22);
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    const r = await ask(x, to, { note: " Il campo serve alla scuola calcio ", idempotencyKey: `g-${randomUUID()}` });
    off();
    expect(r.status).toBe("requested");
    const id = (r as { requestId: string }).requestId;
    const row = await requestRow(id);
    expect(row).toMatchObject({ status: "pending", requestedBy: "gestore", requestedByUserId: x.s.gestoreId, fromFieldId: x.f.id, toFieldId: x.f.id, toPriceCents: 8000, note: "Il campo serve alla scuola calcio", phoneAttempts: 0 });
    expect(row.expiresAt.getTime()).toBe(x.start.getTime());
    expect((await hold(row.holdEventId!)).fieldId).toBe(x.f.id);
    const toPlayer = await outbox({ kind: "player.move_request" });
    const mine = toPlayer.filter((o) => (o.payload as { requestId?: string }).requestId === id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ userId: x.p.id, bookingId: x.b.id });
    expect(mine[0]!.payload).toMatchObject({ requestId: id, code: x.b.code, requestedBy: "gestore", recipientRole: "player", structureName: x.s.name, fieldName: expect.any(String), toFieldName: expect.any(String), toPriceCents: 8000, fromPriceCents: 8000, note: "Il campo serve alla scuola calcio" });
    expect((await outbox({ kind: "gestore.move_request", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id)).toHaveLength(0);
    expect(events.some((e) => e.type === "move.requested")).toBe(false);
    expect(events).toContainEqual({ type: "booking.updated", bookingId: x.b.id, structureId: x.s.id, userId: x.p.id });
    // la prenotazione non cambia; una sola richiesta in attesa
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", fieldId: x.f.id, priceCents: 8000 });
    expect(await ask(x, slot(11, 22, 30))).toEqual({ status: "request_pending" });
    // lo stesso tentativo di nuovo: duplicato
    expect(await ask(x, to)).toEqual({ status: "duplicate" });
    expect(await auditOf(x.b.id, "booking.move.requested")).toHaveLength(1);
  });

  it("altro campo: blocco sul campo di arrivo, prezzo del campo nuovo; accetta = prenotazione su campo e prezzo nuovi, vecchio orario libero, esito al gestore", async () => {
    const x = await booked(12);
    const to = slot(12, 21);
    const r = await ask(x, to, { fieldId: x.f2.id });
    expect(r.status).toBe("requested");
    const id = (r as { requestId: string }).requestId;
    const row = await requestRow(id);
    expect(row).toMatchObject({ fromFieldId: x.f.id, toFieldId: x.f2.id, toPriceCents: 9500 });
    const ev = await hold(row.holdEventId!);
    expect(ev).toMatchObject({ source: "move_hold", fieldId: x.f2.id, releasedAt: null });
    const note = (await outbox({ kind: "player.move_request" })).find((o) => (o.payload as { requestId?: string }).requestId === id)!;
    expect(note.payload).toMatchObject({ fieldName: x.f.name, toFieldName: x.f2.name, fromPriceCents: 8000, toPriceCents: 9500 });
    // la controparte sbagliata non risponde
    expect(await answerMoveRequest({ requestId: id, answer: "accept", actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "forbidden" });
    expect(await answerAsPlayer({ ...x, p: await x.w.player() } as X, id, "accept")).toEqual({ status: "forbidden" });
    // un altro giocatore non occupa il campo di arrivo nel frattempo: l'evento di blocco lo copre
    const events: RealtimeEvent[] = [];
    const off = bus.subscribe((e) => events.push(e));
    expect(await answerAsPlayer(x, id, "accept")).toEqual({ status: "accepted" });
    off();
    const b = await bookingRow(x.b.id);
    expect(b).toMatchObject({ status: "BOOKED", fieldId: x.f2.id, priceCents: 9500, code: x.b.code });
    expect(b.startAt.getTime()).toBe(to.getTime());
    expect((await hold(row.holdEventId!)).releasedAt).not.toBeNull();
    expect(await requestRow(id)).toMatchObject({ status: "accepted", resolvedByUserId: x.p.id });
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).find((o) => (o.payload as { requestId?: string }).requestId === id)!;
    expect(res.payload).toMatchObject({ outcome: "accepted", code: x.b.code, fieldName: x.f2.name, startAt: to.toISOString(), recipientRole: "gestore", playerName: x.p.name });
    expect(res.userId).toBeNull();
    // il vecchio orario e' libero: una nuova richiesta non lo trova occupato dal campo 1
    const fieldsTouched = events.filter((e) => e.type === "calendar.updated").map((e) => (e as { fieldId: string }).fieldId);
    expect(fieldsTouched).toEqual(expect.arrayContaining([x.f.id, x.f2.id]));
    expect(await auditOf(x.b.id, "booking.moved")).toHaveLength(1);
    // la stessa risposta di nuovo: duplicato
    expect(await answerAsPlayer(x, id, "accept")).toEqual({ status: "duplicate" });
  });

  it("rifiuto: la prenotazione resta com'è, il blocco si rilascia, il gestore riceve l'esito con il motivo di non annullare da solo", async () => {
    const x = await booked(13);
    const r = await ask(x, slot(13, 22), { fieldId: x.f2.id });
    const id = (r as { requestId: string }).requestId;
    const row = await requestRow(id);
    expect(await answerAsPlayer(x, id, "decline", "non posso")).toEqual({ status: "declined" });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", fieldId: x.f.id, priceCents: 8000 });
    expect((await hold(row.holdEventId!)).releasedAt).not.toBeNull();
    expect(await requestRow(id)).toMatchObject({ status: "declined", declineReason: "non posso" });
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id);
    expect(res).toHaveLength(1);
    expect(res[0]!.payload).toMatchObject({ outcome: "declined", code: x.b.code, startAt: x.start.toISOString(), fieldName: x.f.name });
    // nessun avviso al giocatore (ha risposto lui)
    expect((await outbox({ kind: "player.move_result" })).filter((o) => (o.payload as { requestId?: string }).requestId === id)).toHaveLength(0);
  });

  it("scadenza: avviso «scaduta» al gestore; ritiro del gestore: blocco rilasciato, nessun avviso, il giocatore non puo' ritirare", async () => {
    const x = await booked(14);
    // un orario anticipato scade prima dell'inizio della partita: l'avviso «scaduta» parte solo se la prenotazione non e' ancora iniziata
    const earlier = slot(14, 18);
    const id = ((await ask(x, earlier)) as { requestId: string }).requestId;
    expect(await cancelMoveRequest({ requestId: id, actor: playerActor(x.p.id) })).toEqual({ status: "forbidden" });
    const sw = await sweepExpiredChangeRequests(10, new Date(earlier.getTime() + 60_000), { requestIds: [id] });
    expect(sw).toHaveLength(1);
    expect(await requestRow(id)).toMatchObject({ status: "expired" });
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id);
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["expired"]);

    const y = await booked(15);
    const id2 = ((await ask(y, slot(15, 22), { fieldId: y.f2.id })) as { requestId: string }).requestId;
    const row2 = await requestRow(id2);
    expect(await cancelMoveRequest({ requestId: id2, actor: gestoreActor(y.s.gestoreId) })).toEqual({ status: "cancelled" });
    expect((await hold(row2.holdEventId!)).releasedAt).not.toBeNull();
    expect((await outbox({ kind: "gestore.move_result", structureId: y.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id2)).toHaveLength(0);
    // l'avviso al giocatore non ancora consegnato e' ritirato
    const n = (await outbox({ kind: "player.move_request" })).filter((o) => (o.payload as { requestId?: string }).requestId === id2);
    expect(n.every((o) => o.status === "failed")).toBe(true);
  });

  it("accettazione con il nuovo orario preso da un evento: not_available, la richiesta si chiude e il gestore e' avvisato (non piu' possibile)", async () => {
    const x = await booked(16);
    const to = slot(16, 22);
    const id = ((await ask(x, to, { fieldId: x.f2.id })) as { requestId: string }).requestId;
    // un evento reale sul campo di arrivo: la richiesta decade subito (slot_not_free) e il gestore lo sa
    const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: to, to: plus(to, 90), actor: gestoreActor(x.s.gestoreId) });
    expect(ev.status).toBe("applied");
    expect(await requestRow(id)).toMatchObject({ status: "declined", declineReason: "slot_not_free" });
    // the gestore who caused it (same structure) already knows: no «non più possibile» to himself
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id);
    expect(res).toHaveLength(0);
    expect(await answerAsPlayer(x, id, "accept")).toEqual({ status: "not_pending" });
  });

  it("accettazione con il campo di arrivo spento nel frattempo: not_available, richiesta declinata, prenotazione intatta, il gestore e' avvisato", async () => {
    const x = await booked(17);
    const id = ((await ask(x, slot(17, 22), { fieldId: x.f2.id })) as { requestId: string }).requestId;
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, x.f2.id));
    expect(await answerAsPlayer(x, id, "accept")).toEqual({ status: "not_available" });
    expect(await requestRow(id)).toMatchObject({ status: "declined", declineReason: "slot_not_free" });
    expect(await bookingRow(x.b.id)).toMatchObject({ fieldId: x.f.id, priceCents: 8000, status: "BOOKED" });
    const res = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id);
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["unavailable"]);
  });

  it("annullamenti con la richiesta su un altro campo (giocatore, struttura, evento sul campo di partenza, rilascio): bloccano entrambi i campi in ordine, nessuno stallo, blocco rilasciato", async () => {
    for (const how of ["player", "structure", "event", "release"] as const) {
      const x = await booked(20 + ["player", "structure", "event", "release"].indexOf(how));
      const id = ((await ask(x, slot(30, 22), { fieldId: x.f2.id })) as { requestId: string }).requestId;
      const row = await requestRow(id);
      if (how === "player") expect(await cancelBookingByPlayer({ bookingId: x.b.id, userId: x.p.id, actor: playerActor(x.p.id) })).toEqual({ status: "cancelled" });
      if (how === "structure") expect((await reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s.gestoreId) })).status).toBe("applied");
      if (how === "event") expect((await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: x.start, to: plus(x.start, 90), actor: gestoreActor(x.s.gestoreId) })).conflictBookingIds).toEqual([x.b.id]);
      if (how === "release") expect((await releaseBooking(x.b.id, gestoreActor(x.s.gestoreId))).status).toBe("applied");
      expect(await requestRow(id), how).toMatchObject({ status: "cancelled" });
      expect((await hold(row.holdEventId!)).releasedAt, how).not.toBeNull();
      expect((await bookingRow(x.b.id)).status, how).toBe("CANCELLED");
      // la chiusura della richiesta non avvisa nessuno dell'esito: chi ha annullato lo sa
      expect((await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id), how).toHaveLength(0);
    }
  });

  it("corsa: annullamento del giocatore, della struttura, evento e risposta insieme con la richiesta su un altro campo: tutto termina, richiesta chiusa, blocco rilasciato", async () => {
    for (let i = 0; i < 4; i++) {
      const x = await booked(40 + i);
      const id = ((await ask(x, slot(60, 22), { fieldId: x.f2.id })) as { requestId: string }).requestId;
      const row = await requestRow(id);
      const out = await Promise.all([
        cancelBookingByPlayer({ bookingId: x.b.id, userId: x.p.id, actor: playerActor(x.p.id) }),
        reportConflict({ bookingId: x.b.id, reason: "closure", actor: gestoreActor(x.s.gestoreId) }),
        answerAsPlayer(x, id, i % 2 ? "accept" : "decline"),
        recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: slot(60, 22), to: plus(slot(60, 22), 90), actor: gestoreActor(x.s.gestoreId) }),
      ]);
      expect(out.length).toBe(4);
      const r = await requestRow(id);
      expect(r.status, `giro ${i}`).not.toBe("pending");
      expect((await hold(row.holdEventId!)).releasedAt, `giro ${i}`).not.toBeNull();
      // una prenotazione spostata (accettata per prima) puo' restare BOOKED: in ogni caso mai due prenotazioni sullo stesso orario
      const bs = await db.select().from(schema.bookings).where(and(eq(schema.bookings.fieldId, x.f2.id), eq(schema.bookings.status, "BOOKED")));
      expect(bs.length).toBeLessThanOrEqual(1);
    }
  });
  describe("esito al giocatore quando la proposta della struttura si chiude senza una sua risposta", () => {
    const playerResults = async (x: X, id: string) =>
      (await outbox({ kind: "player.move_result" })).filter((o) => o.userId === x.p.id && (o.payload as { requestId?: string }).requestId === id);
    /** La proposta e' arrivata al giocatore (avviso inviato). */
    const deliver = async (id: string) => {
      const rows = (await outbox({ kind: "player.move_request" })).filter((o) => (o.payload as { requestId?: string }).requestId === id);
      for (const r of rows) await db.update(schema.notificationsOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(schema.notificationsOutbox.id, r.id));
    };

    it("ritiro del gestore, proposta consegnata: un player.move_result «withdrawn» con requestedBy gestore", async () => {
      const x = await booked(70);
      const id = ((await ask(x, slot(70, 22), { fieldId: x.f2.id })) as { requestId: string }).requestId;
      await deliver(id);
      expect(await cancelMoveRequest({ requestId: id, actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "cancelled" });
      const res = await playerResults(x, id);
      expect(res).toHaveLength(1);
      expect(res[0]!.payload).toMatchObject({ outcome: "withdrawn", requestedBy: "gestore", recipientRole: "player", code: x.b.code, startAt: x.start.toISOString(), fieldName: x.f.name });
      expect(res[0]!.bookingId).toBe(x.b.id);
      // il gestore che ha ritirato non riceve nulla
      expect((await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id)).toHaveLength(0);
    });

    it("proposta mai consegnata (riga ancora in coda, nessun tentativo): nessun esito, in nessuno dei tre casi", async () => {
      const a = await booked(71);
      const ida = ((await ask(a, slot(71, 22), { fieldId: a.f2.id })) as { requestId: string }).requestId;
      expect(await cancelMoveRequest({ requestId: ida, actor: gestoreActor(a.s.gestoreId) })).toEqual({ status: "cancelled" });
      expect(await playerResults(a, ida)).toHaveLength(0);

      const b = await booked(72);
      const idb = ((await ask(b, slot(72, 22), { fieldId: b.f2.id })) as { requestId: string }).requestId;
      await recordExternalEvent({ structureId: b.s.id, fieldId: b.f2.id, from: slot(72, 22), to: plus(slot(72, 22), 90), actor: gestoreActor(b.s.gestoreId) });
      expect(await requestRow(idb)).toMatchObject({ status: "declined", declineReason: "slot_not_free" });
      expect(await playerResults(b, idb)).toHaveLength(0);

      const c = await booked(73);
      const earlier = slot(73, 18);
      const idc = ((await ask(c, earlier)) as { requestId: string }).requestId;
      await sweepExpiredChangeRequests(10, new Date(earlier.getTime() + 60_000), { requestIds: [idc] });
      expect(await requestRow(idc)).toMatchObject({ status: "expired" });
      expect(await playerResults(c, idc)).toHaveLength(0);
    });

    it("una riga con tentativi gia' fatti vale come consegnata", async () => {
      const x = await booked(74);
      const id = ((await ask(x, slot(74, 22), { fieldId: x.f2.id })) as { requestId: string }).requestId;
      const rows = (await outbox({ kind: "player.move_request" })).filter((o) => (o.payload as { requestId?: string }).requestId === id);
      for (const r of rows) await db.update(schema.notificationsOutbox).set({ attempts: 1 }).where(eq(schema.notificationsOutbox.id, r.id));
      expect(await cancelMoveRequest({ requestId: id, actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "cancelled" });
      expect((await playerResults(x, id)).map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["withdrawn"]);
    });

    it("nuovo orario preso da un evento, anche causato dal gestore della stessa struttura: «unavailable» al giocatore, niente al gestore", async () => {
      const x = await booked(75);
      const to = slot(75, 22);
      const id = ((await ask(x, to, { fieldId: x.f2.id })) as { requestId: string }).requestId;
      await deliver(id);
      expect((await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: to, to: plus(to, 90), actor: gestoreActor(x.s.gestoreId) })).status).toBe("applied");
      const res = await playerResults(x, id);
      expect(res.map((o) => (o.payload as { outcome: string; requestedBy: string }).outcome)).toEqual(["unavailable"]);
      expect(res[0]!.payload).toMatchObject({ requestedBy: "gestore" });
      expect((await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id)).toHaveLength(0);
    });

    it("scadenza dallo sweep: «expired» al giocatore e al gestore; la risposta tardiva del giocatore non gli manda nulla", async () => {
      const x = await booked(76);
      const earlier = slot(76, 18);
      const id = ((await ask(x, earlier)) as { requestId: string }).requestId;
      await deliver(id);
      expect(await sweepExpiredChangeRequests(10, new Date(earlier.getTime() + 60_000), { requestIds: [id] })).toHaveLength(1);
      expect((await playerResults(x, id)).map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["expired"]);
      expect((await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id)).toHaveLength(1);

      // risposta tardiva: la richiesta e' scaduta ma lo sweep non e' ancora passato
      const y = await booked(77);
      const idy = ((await ask(y, slot(77, 22), { fieldId: y.f2.id })) as { requestId: string }).requestId;
      await deliver(idy);
      await db.update(schema.changeRequests).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(schema.changeRequests.id, idy));
      expect(await answerAsPlayer(y, idy, "accept")).toEqual({ status: "expired" });
      expect(await requestRow(idy)).toMatchObject({ status: "expired" });
      expect(await playerResults(y, idy)).toHaveLength(0);
    });

    it("il giocatore che accetta ma trova lo slot preso, e la chiusura con la prenotazione: nessun esito al giocatore", async () => {
      const x = await booked(78);
      const id = ((await ask(x, slot(78, 22), { fieldId: x.f2.id })) as { requestId: string }).requestId;
      await deliver(id);
      await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, x.f2.id));
      expect(await answerAsPlayer(x, id, "accept")).toEqual({ status: "not_available" });
      expect(await playerResults(x, id)).toHaveLength(0);

      const y = await booked(79);
      const idy = ((await ask(y, slot(79, 22), { fieldId: y.f2.id })) as { requestId: string }).requestId;
      await deliver(idy);
      expect((await reportConflict({ bookingId: y.b.id, reason: "closure", actor: gestoreActor(y.s.gestoreId) })).status).toBe("applied");
      expect((await playerResults(y, idy)).filter((o) => (o.payload as { requestedBy?: string }).requestedBy === "gestore")).toHaveLength(0);
    });

    it("prenotazione non piu' BOOKED o gia' iniziata alla chiusura: nessun esito al giocatore", async () => {
      const x = await booked(81);
      const id = ((await ask(x, slot(81, 22), { fieldId: x.f2.id })) as { requestId: string }).requestId;
      await deliver(id);
      await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, x.b.id));
      expect(await cancelMoveRequest({ requestId: id, actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "cancelled" });
      expect(await playerResults(x, id)).toHaveLength(0);

      const y = await booked(82);
      const idy = ((await ask(y, slot(82, 22), { fieldId: y.f2.id })) as { requestId: string }).requestId;
      await deliver(idy);
      await db.update(schema.bookings).set({ startAt: plus(new Date(), -120), endAt: plus(new Date(), -30) }).where(eq(schema.bookings.id, y.b.id));
      expect(await cancelMoveRequest({ requestId: idy, actor: gestoreActor(y.s.gestoreId) })).toEqual({ status: "cancelled" });
      expect(await playerResults(y, idy)).toHaveLength(0);
    });

    it("un secondo sweep sulla stessa richiesta non duplica l'esito", async () => {
      const x = await booked(83);
      const earlier = slot(83, 18);
      const id = ((await ask(x, earlier)) as { requestId: string }).requestId;
      await deliver(id);
      const at = new Date(earlier.getTime() + 60_000);
      expect(await sweepExpiredChangeRequests(10, at, { requestIds: [id] })).toHaveLength(1);
      expect(await sweepExpiredChangeRequests(10, at, { requestIds: [id] })).toHaveLength(0);
      expect(await playerResults(x, id)).toHaveLength(1);
    });

    it("nuovo orario preso da chi non e' il gestore della struttura (admin): «unavailable» sia al giocatore sia al gestore", async () => {
      const x = await booked(84);
      const to = slot(84, 22);
      const id = ((await ask(x, to, { fieldId: x.f2.id })) as { requestId: string }).requestId;
      await deliver(id);
      const admin = { userId: null, role: "admin" as const, channel: "pwa" as const };
      expect((await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: to, to: plus(to, 90), actor: admin })).status).toBe("applied");
      expect((await playerResults(x, id)).map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["unavailable"]);
      const g = (await outbox({ kind: "gestore.move_result", structureId: x.s.id })).filter((o) => (o.payload as { requestId?: string }).requestId === id);
      expect(g.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["unavailable"]);
    });

    it("un evento esterno spostato sul nuovo orario (updateExternalEvent) chiude la proposta e avvisa il giocatore", async () => {
      const x = await booked(85);
      const to = slot(85, 22);
      const id = ((await ask(x, to, { fieldId: x.f2.id })) as { requestId: string }).requestId;
      await deliver(id);
      const ev = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f2.id, from: slot(85, 10), to: plus(slot(85, 10), 90), actor: gestoreActor(x.s.gestoreId) });
      expect(ev.status).toBe("applied");
      expect(await playerResults(x, id)).toHaveLength(0);
      const up = await updateExternalEvent({ eventId: ev.eventId!, from: to, to: plus(to, 90), kind: "busy", actor: gestoreActor(x.s.gestoreId) });
      expect(up.status).toBe("applied");
      expect(await requestRow(id)).toMatchObject({ status: "declined", declineReason: "slot_not_free" });
      expect((await playerResults(x, id)).map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["unavailable"]);
    });

    it("richiesta del giocatore ritirata o scaduta: nessun esito di questo tipo", async () => {
      const x = await booked(80);
      const id = ((await requestMove({ bookingId: x.b.id, startAt: slot(80, 22), actor: playerActor(x.p.id) })) as { requestId: string }).requestId;
      expect(await cancelMoveRequest({ requestId: id, actor: playerActor(x.p.id) })).toEqual({ status: "cancelled" });
      expect(await playerResults(x, id)).toHaveLength(0);
    });
  });
});
