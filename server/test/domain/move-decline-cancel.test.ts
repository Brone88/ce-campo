/**
 * Trello #111 fase a: la proposta di spostamento del gestore con `onDecline: "cancel"`. Il «no» esplicito del giocatore annulla la
 * prenotazione (cancelledBy gestore, cancelReason structure), il vecchio orario segue l'esito scelto sull'intero intervallo, il giocatore
 * non riceve nessuna notifica, il gestore riceve `gestore.move_result` con l'esito `declined_cancelled`. Scadenza, ritiro e
 * «non piu' disponibile» non annullano; senza `onDecline` vale `keep`.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerMoveRequest, cancelMoveRequest, reportConflict, requestMove, setDomainConfig } from "../../src/domain";
import { renderNotification } from "../../src/channels/templates";
import { retryOfferFor } from "../../src/domain/retry-search";
import { runChangeRequestFallback } from "../../src/domain/phone";
import { World, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, migrateOnce, outbox, plus, resetConfig, schema, search, slot } from "./helpers";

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
const ask = async (x: X, to: Date, oldSlot: OldSlot | undefined, onDecline?: "keep" | "cancel", fieldId?: string) => {
  const r = await requestMove({ bookingId: x.b.id, startAt: to, oldSlot, onDecline, fieldId, actor: x.actor });
  if (r.status !== "requested") throw new Error(r.status);
  return r.requestId;
};
const decline = (x: X, requestId: string) => answerMoveRequest({ requestId, answer: "decline", reason: "No grazie", actor: playerActor(x.p.id) });
const bookingRow = async (id: string) => (await db.select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0]!;
const requestRow = async (id: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id)))[0]!;
const active = async (fieldId: string) => (await db.select().from(schema.externalEvents).where(eq(schema.externalEvents.fieldId, fieldId))).filter((e) => !e.releasedAt && e.source !== "move_hold");
const rowState = async (fieldId: string, start: Date, end = plus(start, 90)) =>
  (await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, fieldId), eq(schema.slotStates.startAt, start), eq(schema.slotStates.endAt, end))))[0]?.state;
const forRequest = (rows: Array<{ payload: unknown }>, id: string) => rows.filter((o) => (o.payload as { requestId?: string }).requestId === id);

describe("rifiuto che annulla (onDecline cancel)", () => {
  it("1. la richiesta salva onDecline e lo porta nel payload di player.move_request; senza onDecline vale keep", async () => {
    const x = await booked(30);
    const id = await ask(x, slot(30, 21, 30), { outcome: "open" }, "cancel");
    expect(await requestRow(id)).toMatchObject({ onDecline: "cancel" });
    expect(forRequest(await outbox({ kind: "player.move_request" }), id)[0]!.payload).toMatchObject({ onDecline: "cancel" });
    expect(await cancelMoveRequest({ requestId: id, actor: x.actor })).toEqual({ status: "cancelled" });
    const id2 = await ask(x, slot(30, 21, 30), { outcome: "open" });
    expect(await requestRow(id2)).toMatchObject({ onDecline: "keep" });
    expect(forRequest(await outbox({ kind: "player.move_request" }), id2)[0]!.payload).toMatchObject({ onDecline: "keep" });
  });

  it("2. busy: prenotazione annullata dalla struttura, tutto il vecchio intervallo occupato, nessun avviso al giocatore, esito al gestore", async () => {
    const x = await booked(31);
    // il giocatore prima aveva l'avviso «nuova prenotazione»: non consegnato, si ritira
    const id = await ask(x, slot(31, 21, 30), { outcome: "busy" }, "cancel");
    const playerBefore = (await outbox({ kind: "player.move_request", userId: x.p.id })).length;
    const allBefore = (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.userId, x.p.id))).length;
    expect(await decline(x, id)).toEqual({ status: "declined", cancelled: true });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
    expect(await requestRow(id)).toMatchObject({ status: "declined", declineReason: "No grazie", resolvedByUserId: x.p.id });
    const evs = await active(x.f.id);
    expect(evs).toHaveLength(1);
    expect([evs[0]!.startAt.getTime(), evs[0]!.endAt.getTime()]).toEqual([x.start.getTime(), plus(x.start, 90).getTime()]);
    expect(await rowState(x.f.id, x.start)).toBe("EXTERNAL_BUSY");
    // il blocco del nuovo orario e' rilasciato
    expect(await active(x.f.id)).toHaveLength(1);
    // nessuna notifica nuova al giocatore (nessun player.conflict, nessun player.move_result), nessuna riga conflicts, nessun gestore.conflict_ack
    expect((await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.userId, x.p.id))).length).toBe(allBefore);
    expect(await outbox({ kind: "player.conflict", userId: x.p.id })).toHaveLength(0);
    expect(await outbox({ kind: "player.move_result", userId: x.p.id })).toHaveLength(0);
    expect((await outbox({ kind: "player.move_request", userId: x.p.id })).length).toBe(playerBefore);
    expect(await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, x.b.id))).toHaveLength(0);
    expect(await outbox({ kind: "gestore.conflict_ack", structureId: x.s.id })).toHaveLength(0);
    const res = forRequest(await outbox({ kind: "gestore.move_result", structureId: x.s.id }), id);
    expect(res).toHaveLength(1);
    expect(res[0]!.payload).toMatchObject({ outcome: "declined_cancelled", oldSlotOutcome: "busy", code: x.b.code, startAt: x.start.toISOString(), playerName: x.p.name });
    expect(await auditOf(x.b.id, "booking.move.declined_cancelled")).toHaveLength(1);
  });

  it("3. closed con nota: il vecchio intervallo si chiude con la nota", async () => {
    const x = await booked(32);
    const id = await ask(x, slot(32, 21, 30), { outcome: "closed", note: "Lavori" }, "cancel", x.f2.id);
    expect(await decline(x, id)).toEqual({ status: "declined", cancelled: true });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
    const evs = await active(x.f.id);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ note: "Lavori" });
    expect([evs[0]!.startAt.getTime(), evs[0]!.endAt.getTime()]).toEqual([x.start.getTime(), plus(x.start, 90).getTime()]);
    expect(await active(x.f2.id)).toHaveLength(0);
    const res = forRequest(await outbox({ kind: "gestore.move_result", structureId: x.s.id }), id);
    expect(res[0]!.payload).toMatchObject({ outcome: "declined_cancelled", oldSlotOutcome: "closed" });
  });

  it("4. open: il vecchio slot torna disponibile (VERIFIED_FREE) e una ricerca in attesa lo prenota (arbitrato)", async () => {
    const x = await booked(33);
    const s2 = await w.structure();
    const g = await w.field(s2.id);
    const q = await w.player({ order: [x.f.id, g.id], auto: true });
    const sq = await search(q.id, x.start);
    await db.update(schema.searchOptions).set({ state: "lost" }).where(and(eq(schema.searchOptions.searchId, sq.id), eq(schema.searchOptions.fieldId, x.f.id)));
    const id = await ask(x, slot(33, 21, 30), { outcome: "open" }, "cancel");
    expect(await decline(x, id)).toEqual({ status: "declined", cancelled: true });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
    expect(await active(x.f.id)).toHaveLength(0);
    expect(await rowState(x.f.id, x.start)).toBe("VERIFIED_FREE");
    // l'arbitrato gira dopo il commit: la ricerca in attesa prenota il vecchio slot
    const nb = (await db.select().from(schema.bookings).where(eq(schema.bookings.searchId, sq.id)))[0];
    expect(nb).toMatchObject({ fieldId: x.f.id, status: "BOOKED" });
    const res = forRequest(await outbox({ kind: "gestore.move_result", structureId: x.s.id }), id);
    expect(res[0]!.payload).toMatchObject({ outcome: "declined_cancelled", oldSlotOutcome: "open" });
  });

  it("4b. senza esito del vecchio orario: la prenotazione si annulla e il vecchio slot torna da verificare; il gestore legge «da verificare»", async () => {
    const x = await booked(36);
    const id = await ask(x, slot(36, 21, 30), undefined, "cancel");
    expect(await decline(x, id)).toEqual({ status: "declined", cancelled: true });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
    expect(await rowState(x.f.id, x.start)).toBe("UNKNOWN");
    expect(await active(x.f.id)).toHaveLength(0);
    const res = forRequest(await outbox({ kind: "gestore.move_result", structureId: x.s.id }), id);
    expect(res).toHaveLength(1);
    expect(res[0]!.payload).toMatchObject({ outcome: "declined_cancelled", oldSlotOutcome: null });
    expect(renderNotification("gestore.move_result", res[0]!.payload as Record<string, unknown>).text).toMatch(/L'orario è ora da verificare\.$/);
  });

  it("5. con keep (o senza onDecline) il rifiuto lascia tutto com'e'", async () => {
    for (const [day, onDecline] of [[34, "keep"], [35, undefined]] as const) {
      const x = await booked(day);
      const id = await ask(x, slot(day, 21, 30), { outcome: "busy" }, onDecline);
      expect(await decline(x, id)).toEqual({ status: "declined" });
      expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", startAt: x.start, fieldId: x.f.id });
      expect(await active(x.f.id)).toHaveLength(0);
      const res = forRequest(await outbox({ kind: "gestore.move_result", structureId: x.s.id }), id);
      expect(res[0]!.payload).toMatchObject({ outcome: "declined" });
      expect(await auditOf(x.b.id, "booking.move.declined_cancelled")).toHaveLength(0);
    }
  });

  it("6. scadenza, ritiro e «non piu' disponibile» con cancel non annullano", async () => {
    const x = await booked(36);
    const to = slot(36, 21, 30);
    const stays = async () => expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", startAt: x.start, fieldId: x.f.id });
    // ritiro
    const a = await ask(x, to, { outcome: "busy" }, "cancel", x.f2.id);
    expect((await cancelMoveRequest({ requestId: a, actor: x.actor })).status).toBe("cancelled");
    await stays();
    // scadenza (scoperta alla risposta del giocatore)
    const b = await ask(x, to, { outcome: "busy" }, "cancel", x.f2.id);
    await db.update(schema.changeRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.changeRequests.id, b));
    expect(await decline(x, b)).toEqual({ status: "expired" });
    await stays();
    // il nuovo orario non e' piu' possibile: il giocatore accetta ma il campo si e' spento
    const c = await ask(x, to, { outcome: "busy" }, "cancel", x.f2.id);
    await db.update(schema.fields).set({ status: "disabled" }).where(eq(schema.fields.id, x.f2.id));
    expect(await answerMoveRequest({ requestId: c, answer: "accept", actor: playerActor(x.p.id) })).toEqual({ status: "not_available" });
    await stays();
    expect(await active(x.f.id)).toHaveLength(0);
    expect(await auditOf(x.b.id, "booking.move.declined_cancelled")).toHaveLength(0);
  });

  it("8. la richiesta del giocatore ignora onDecline", async () => {
    const x = await booked(38);
    const r = await requestMove({ bookingId: x.b.id, startAt: slot(38, 21, 30), onDecline: "cancel", actor: playerActor(x.p.id) });
    if (r.status !== "requested") throw new Error(r.status);
    expect(await requestRow(r.requestId)).toMatchObject({ onDecline: "keep" });
  });
});

describe("rifiuto che annulla: rifiniture (#111, revisione)", () => {
  /** Come `booked`, ma la ricerca d'origine ha un'altra struttura: dopo un annullamento della struttura «cerca un altro campo» sarebbe offerto. */
  async function bookedTwoStructures(day: number) {
    const s = await w.structure();
    const f = await w.field(s.id);
    const f2 = await w.field(s.id);
    const s2 = await w.structure();
    const g = await w.field(s2.id);
    const start = slot(day, 20);
    await delegate(s, f.id, start);
    await delegate(s2, g.id, start);
    const p = await w.player({ order: [f.id, g.id], auto: true });
    const sr = await search(p.id, start);
    const b = (await bookingOfSearch(sr.id))!;
    return { s, f, f2, p, b, start, sr, actor: gestoreActor(s.gestoreId) };
  }
  const snapOf = async (id: string) => (await bookingRow(id)).snapshot as { retryExhausted?: boolean } | null;

  it("9. il rifiuto che annulla non offre «cerca un altro campo»; un annullamento normale della struttura si", async () => {
    const x = await bookedTwoStructures(40);
    expect((await retryOfferFor(await bookingRow(x.b.id))).length).toBe(0); // ancora prenotata
    const id = await ask(x, slot(40, 21, 30), { outcome: "busy" }, "cancel");
    expect(await decline(x, id)).toEqual({ status: "declined", cancelled: true });
    expect((await snapOf(x.b.id))?.retryExhausted).toBe(true);
    expect(await retryOfferFor(await bookingRow(x.b.id))).toEqual([]);
    expect(await bookingRow(x.b.id)).toMatchObject({ cancelReason: "structure" });
    // le opzioni della ricerca d'origine passano a `conflict`
    const opts = await db.select().from(schema.searchOptions).where(eq(schema.searchOptions.searchId, x.sr.id));
    expect(opts.some((o) => o.state === "conflict")).toBe(true);
    expect(opts.some((o) => o.state === "booked")).toBe(false);

    const y = await bookedTwoStructures(41);
    expect((await reportConflict({ bookingId: y.b.id, reason: "already_busy", actor: y.actor })).status).toBe("applied");
    expect((await retryOfferFor(await bookingRow(y.b.id))).length).toBeGreaterThan(0);
  });

  it("10. un secondo «no» (stessa chiave o no) risponde duplicate con cancelled; con keep resta duplicate semplice", async () => {
    const x = await booked(42);
    const id = await ask(x, slot(42, 21, 30), { outcome: "busy" }, "cancel");
    const first = await answerMoveRequest({ requestId: id, answer: "decline", actor: playerActor(x.p.id), idempotencyKey: "k-1" });
    expect(first).toEqual({ status: "declined", cancelled: true });
    expect(await answerMoveRequest({ requestId: id, answer: "decline", actor: playerActor(x.p.id), idempotencyKey: "k-1" })).toEqual({ status: "duplicate", cancelled: true });
    expect(await decline(x, id)).toEqual({ status: "duplicate", cancelled: true });
    const y = await booked(43);
    const id2 = await ask(y, slot(43, 21, 30), { outcome: "busy" }, "keep");
    expect(await decline(y, id2)).toEqual({ status: "declined" });
    expect(await decline(y, id2)).toEqual({ status: "duplicate" });
  });

  it("11. stesso campo con il nuovo orario sovrapposto al vecchio (+30 min): l'esito copre tutto il vecchio intervallo; l'origine dello slot aperto e' booking_cancelled", async () => {
    const x = await booked(44);
    const id = await ask(x, plus(x.start, 30), { outcome: "busy" }, "cancel");
    expect(await decline(x, id)).toEqual({ status: "declined", cancelled: true });
    const evs = await active(x.f.id);
    expect(evs).toHaveLength(1);
    expect([evs[0]!.startAt.getTime(), evs[0]!.endAt.getTime()]).toEqual([x.start.getTime(), plus(x.start, 90).getTime()]);
    const y = await booked(45);
    // la riga e' da verificare: cosi' l'origine scritta all'apertura si vede
    await db.update(schema.slotStates).set({ state: "UNKNOWN", source: "seed" }).where(and(eq(schema.slotStates.fieldId, y.f.id), eq(schema.slotStates.startAt, y.start)));
    const id2 = await ask(y, plus(y.start, 30), { outcome: "open" }, "cancel");
    expect(await decline(y, id2)).toEqual({ status: "declined", cancelled: true });
    const [row] = await db.select().from(schema.slotStates).where(and(eq(schema.slotStates.fieldId, y.f.id), eq(schema.slotStates.startAt, y.start)));
    expect(row).toMatchObject({ state: "VERIFIED_FREE", source: "booking_cancelled" });
  });

  it("12. l'avviso «nuova prenotazione» non consegnato si ritira", async () => {
    const x = await booked(46);
    const notices = async () => (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.bookingId, x.b.id))).filter((o) => o.kind === "booking.notice");
    const pendingBefore = (await notices()).filter((o) => o.status === "pending" && o.attempts === 0);
    expect(pendingBefore.length).toBeGreaterThan(0);
    const id = await ask(x, slot(46, 21, 30), { outcome: "busy" }, "cancel");
    expect(await decline(x, id)).toEqual({ status: "declined", cancelled: true });
    const after = await notices();
    expect(after.filter((o) => o.status === "pending")).toHaveLength(0);
    expect(after.filter((o) => o.status === "failed" && o.lastError === "cancelled:booking_cancelled_by_structure").length).toBe(pendingBefore.length);
  });

  it("13. accettare una proposta con cancel sposta la prenotazione come sempre", async () => {
    const x = await booked(47);
    const to = slot(47, 21, 30);
    const id = await ask(x, to, { outcome: "busy" }, "cancel", x.f2.id);
    expect(await answerMoveRequest({ requestId: id, answer: "accept", actor: playerActor(x.p.id) })).toEqual({ status: "accepted" });
    expect(await bookingRow(x.b.id)).toMatchObject({ status: "BOOKED", fieldId: x.f2.id, startAt: to });
    expect((await snapOf(x.b.id))?.retryExhausted).toBeUndefined();
  });

  it("14. stessa proposta con onDecline diverso e' request_pending; con lo stesso e' duplicate", async () => {
    const x = await booked(48);
    const to = slot(48, 21, 30);
    await ask(x, to, { outcome: "busy" }, "cancel");
    expect(await requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "busy" }, onDecline: "cancel", actor: x.actor })).toEqual({ status: "duplicate" });
    expect(await requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "busy" }, onDecline: "keep", actor: x.actor })).toEqual({ status: "request_pending" });
  });

  it("15. la chiamata di ripiego al giocatore porta onDecline", async () => {
    const x = await booked(49);
    const id = await ask(x, slot(49, 21, 30), { outcome: "busy" }, "cancel");
    await db.update(schema.users).set({ phoneE164: "+393331234567", phoneVerifiedAt: new Date() }).where(eq(schema.users.id, x.p.id));
    await db.update(schema.changeRequests).set({ fallbackAt: new Date(Date.now() - 1000) }).where(eq(schema.changeRequests.id, id));
    const r = await runChangeRequestFallback(id, new Date(Date.now() + 1000));
    expect(r.status).toBe("enqueued");
    const row = forRequest(await outbox({ kind: "move.fallback_call", userId: x.p.id }), id)[0];
    expect(row!.payload).toMatchObject({ recipientRole: "player", onDecline: "cancel" });
  });
});
