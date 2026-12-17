/**
 * S6a (Trello #79/#80): API delle richieste di spostamento. POST /api/bookings/:id/move-requests (giocatore),
 * POST /api/move-requests/:id/answer (gestore), POST /api/move-requests/:id/cancel (chi ha chiesto); le viste portano `moveRequest`.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApiError, createApiClient } from "@cecampo/shared";
import { setDomainConfig } from "../../src/domain/config";
import { recordExternalEvent, removeExternalEvent, requestMove } from "../../src/domain";
import { db, schema } from "../../src/db/client";
import { eq } from "drizzle-orm";
import { World, bookingOfSearch, delegate, migrateOnce, plus, resetConfig, search, slot } from "../domain/helpers";
import { as, app, closeDb, createTestSession, listen } from "./helpers";

const w = new World();
beforeAll(async () => {
  await migrateOnce();
});
beforeEach(() => {
  resetConfig();
  setDomainConfig({ moveRequests: true });
});
afterAll(async () => {
  setDomainConfig({ moveRequests: false });
  await w.cleanup();
  await closeDb();
});

async function scenario(day: number) {
  const s = await w.structure();
  const f = await w.field(s.id);
  const start = slot(day, 20);
  await delegate(s, f.id, start);
  // il World sposta ogni nuova struttura di 55 m: con molti test nel file finirebbe oltre i 5 km del profilo, il giocatore parte da lì
  const [loc] = await db.select({ lat: schema.structures.lat, lng: schema.structures.lng }).from(schema.structures).where(eq(schema.structures.id, s.id));
  const p = await w.player({ order: [f.id], auto: true, at: { lat: loc!.lat!, lng: loc!.lng! } });
  const b = (await bookingOfSearch((await search(p.id, start)).id))!;
  return { s, f, p, b, start };
}
const body = (start: Date, extra: object = {}) => ({ startAt: start.toISOString(), ...extra });

describe("API: richieste di spostamento", () => {
  it("flag: /api/config lo espone; spento, la richiesta risponde 409 disabled", async () => {
    expect((await request(app).get("/api/config")).body.features.moveRequests).toBe(true);
    const x = await scenario(120);
    setDomainConfig({ moveRequests: false });
    expect((await request(app).get("/api/config")).body.features.moveRequests).toBe(false);
    const r = await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(120, 22)));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "disabled" });
  });

  it("autenticazione e validazione: 401, 400, 404, 403", async () => {
    const x = await scenario(121);
    expect((await request(app).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(121, 22)))).status).toBe(401);
    expect((await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send({})).status).toBe(400);
    expect((await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(121, 22), { note: "x".repeat(301) }))).status).toBe(400);
    expect((await as(x.p.id).post(`/api/bookings/${randomUUID()}/move-requests`).send(body(slot(121, 22)))).status).toBe(404);
    const other = await w.player();
    const r = await as(other.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(121, 22)));
    expect(r.status).toBe(403);
    // il gestore non chiede (S7): forbidden
    expect((await as(x.s.gestoreId).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(121, 22)))).status).toBe(403);
  });

  it("richiesta: 200, la vista del giocatore e del gestore la mostrano; errori del dominio con codici stabili", async () => {
    const x = await scenario(122);
    const to = slot(122, 22);
    const key = `m-${randomUUID()}`;
    const r = await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).set("Idempotency-Key", key).send(body(to, { note: "Posso un'ora dopo?" }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "requested", requestId: expect.any(String) });
    const view = (await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking;
    expect(view.moveRequest).toMatchObject({ id: r.body.requestId, requestedBy: "player", status: "pending", toStartAt: to.toISOString(), toEndAt: plus(to, 90).toISOString(), toFieldName: x.f.name, toPriceCents: 8000, note: "Posso un'ora dopo?" });
    expect(view.startAt).toBe(x.start.toISOString());
    const list = (await as(x.p.id).get("/api/bookings")).body.bookings.find((b: { id: string }) => b.id === x.b.id);
    expect(list.moveRequest).toMatchObject({ id: r.body.requestId });
    const gv = (await as(x.s.gestoreId).get(`/api/gestore/bookings/${x.b.id}`)).body.booking;
    expect(gv.moveRequest).toMatchObject({ id: r.body.requestId, note: "Posso un'ora dopo?" });
    // seconda richiesta, o stessa chiave: già in attesa (409); orari non validi (422)
    expect((await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).set("Idempotency-Key", key).send(body(to))).body).toEqual({ status: "duplicate" });
    expect((await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(123, 20)))).status).toBe(409);
    const past = await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(new Date(Date.now() - 3600_000)));
    expect([past.status, past.body.error]).toEqual([422, "start_in_past"]);
    const same = await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(x.start));
    expect([same.status, same.body.error]).toEqual([422, "same_slot"]);
  });

  it("slot occupato: 409 slot_not_free", async () => {
    const x = await scenario(124);
    const late = slot(124, 21, 30);
    await delegate(x.s, x.f.id, late);
    const p2 = await w.player({ order: [x.f.id], auto: true });
    await bookingOfSearch((await search(p2.id, late)).id);
    const r = await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(124, 22, 30)));
    expect([r.status, r.body.error]).toEqual([409, "slot_not_free"]);
  });

  it("risposta: solo il gestore della struttura; accetta sposta la prenotazione (vista aggiornata), poi duplicate / not_pending", async () => {
    const x = await scenario(125);
    const to = slot(125, 22);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(to))).body;
    const other = await w.player();
    const outsider = await w.structure();
    expect((await request(app).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" })).status).toBe(401);
    expect((await as(x.p.id).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" })).status).toBe(403);
    expect((await as(other.id).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" })).status).toBe(403);
    expect((await as(outsider.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" })).status).toBe(403);
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "boh" })).status).toBe(400);
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${randomUUID()}/answer`).send({ answer: "accept" })).status).toBe(404);

    const key = `a-${randomUUID()}`;
    const ok = await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).set("Idempotency-Key", key).send({ answer: "accept" });
    expect([ok.status, ok.body]).toEqual([200, { status: "accepted" }]);
    const view = (await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking;
    expect(view).toMatchObject({ code: x.b.code, startAt: to.toISOString(), endAt: plus(to, 90).toISOString(), moveRequest: null });
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" })).body).toEqual({ status: "duplicate" });
    const after = await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "decline" });
    expect([after.status, after.body.error]).toEqual([409, "not_pending"]);
  });

  it("rifiuto con motivo: la vista torna senza richiesta, la prenotazione resta com'è", async () => {
    const x = await scenario(126);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(126, 22)))).body;
    const r = await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "decline", reason: "Il campo è occupato" });
    expect([r.status, r.body]).toEqual([200, { status: "declined" }]);
    const view = (await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking;
    expect(view.moveRequest).toBeNull();
    expect(view.startAt).toBe(x.start.toISOString());
  });

  it("ritiro: solo chi ha chiesto; poi 200 duplicate e la vista senza richiesta", async () => {
    const x = await scenario(127);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(127, 22)))).body;
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/cancel`).send({})).status).toBe(403);
    const other = await w.player();
    expect((await as(other.id).post(`/api/move-requests/${requestId}/cancel`).send({})).status).toBe(403);
    expect((await as(x.p.id).post(`/api/move-requests/${requestId}/cancel`).send({})).body).toEqual({ status: "cancelled" });
    expect((await as(x.p.id).post(`/api/move-requests/${requestId}/cancel`).send({})).body).toEqual({ status: "duplicate" });
    expect((await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking.moveRequest).toBeNull();
    expect((await as(x.p.id).post(`/api/move-requests/${randomUUID()}/cancel`).send({})).status).toBe(404);
  });

  it("il blocco non si libera né si modifica dall'API degli eventi esterni: 409 held_by_move_request", async () => {
    const x = await scenario(130);
    const to = slot(130, 22);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(to))).body;
    const cal = (await as(x.s.gestoreId).get(`/api/gestore/calendar?fieldId=${x.f.id}&from=${to.toISOString().slice(0, 10)}&to=${to.toISOString().slice(0, 10)}`)).body;
    const hold = cal.externalEvents.find((e: { source: string | null }) => e.source === "move_hold");
    expect(hold).toMatchObject({ note: `Spostamento in attesa · #${x.b.code}`, kind: "busy" });
    const del = await as(x.s.gestoreId).delete(`/api/gestore/external-events/${hold.id}`);
    expect([del.status, del.body.error]).toEqual([409, "held_by_move_request"]);
    const patch = await as(x.s.gestoreId).patch(`/api/gestore/external-events/${hold.id}`).send({ note: "altro" });
    expect([patch.status, patch.body.error]).toEqual([409, "held_by_move_request"]);
    // rispondendo alla richiesta il blocco sparisce
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "decline" })).status).toBe(200);
    const after = (await as(x.s.gestoreId).get(`/api/gestore/calendar?fieldId=${x.f.id}&from=${to.toISOString().slice(0, 10)}&to=${to.toISOString().slice(0, 10)}`)).body;
    expect(after.externalEvents.find((e: { id: string }) => e.id === hold.id)).toBeUndefined(); // rilasciato: non compare piu' sul calendario
  });

  it("flag spento: risposta e ritiro rispondono 409 disabled", async () => {
    const x = await scenario(131);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(131, 22)))).body;
    setDomainConfig({ moveRequests: false });
    const a = await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" });
    expect([a.status, a.body.error]).toEqual([409, "disabled"]);
    const c = await as(x.p.id).post(`/api/move-requests/${requestId}/cancel`).send({});
    expect([c.status, c.body.error]).toEqual([409, "disabled"]);
  });

  it("client tipizzato (contratto): requestMove, answer, cancel e le viste con moveRequest", async () => {
    const x = await scenario(128);
    const srv = await listen();
    try {
      const jar = (userId: string): typeof fetch => {
        let ready: Promise<string> | undefined;
        return (async (input: string | URL | Request, init: RequestInit = {}) => {
          ready ??= createTestSession(userId);
          const headers = new Headers(init.headers);
          headers.set("cookie", `cc_session=${await ready}`);
          return fetch(input as string, { ...init, headers });
        }) as typeof fetch;
      };
      const api = createApiClient(srv.base, { fetch: jar(x.p.id) });
      const g = createApiClient(srv.base, { fetch: jar(x.s.gestoreId) });
      const to = slot(128, 22);
      const r = await api.player.requestMove(x.b.id, { startAt: to.toISOString(), note: "ok?" }, "mv-k1");
      expect(r).toMatchObject({ status: "requested", requestId: expect.any(String) });
      expect((await api.player.booking(x.b.id)).booking.moveRequest).toMatchObject({ id: r.requestId, toPriceCents: 8000, note: "ok?" });
      expect((await g.gestore.booking(x.b.id)).booking.moveRequest).toMatchObject({ id: r.requestId });
      await expect(api.player.requestMove(x.b.id, { startAt: slot(128, 22, 30).toISOString() })).rejects.toMatchObject({ status: 409, body: { error: "request_pending" } });
      await expect(api.moveRequests.answer(r.requestId!, { answer: "accept" })).rejects.toBeInstanceOf(ApiError);
      expect(await api.moveRequests.cancel(r.requestId!)).toEqual({ status: "cancelled" });
      const r2 = await api.player.requestMove(x.b.id, { startAt: to.toISOString() });
      expect(await g.moveRequests.answer(r2.requestId!, { answer: "accept" }, "mv-a1")).toEqual({ status: "accepted" });
      expect((await api.player.booking(x.b.id)).booking).toMatchObject({ startAt: to.toISOString(), moveRequest: null });
    } finally {
      await srv.close();
    }
  });
});

describe("API: richieste di spostamento del gestore (S7)", () => {
  /** Come `scenario`, con un secondo campo dello stesso formato (€ 95) e un campo di un altro formato. */
  async function scenario2(day: number) {
    const x = await scenario(day);
    const f2 = await w.field(x.s.id, { priceCents: 9500 });
    const f9 = await w.field(x.s.id, { type: 7 });
    return { ...x, f2, f9 };
  }
  const post = (x: { b: { id: string } }, userId: string, b: object, key?: string) => {
    const r = as(userId).post(`/api/gestore/bookings/${x.b.id}/move-requests`);
    return (key ? r.set("Idempotency-Key", key) : r).send({ oldSlot: { outcome: "open" }, ...b });
  };

  it("autenticazione e validazione: 401, 403 al giocatore e a un'altra struttura, 400, 404", async () => {
    const x = await scenario2(210);
    const to = slot(210, 22);
    expect((await request(app).post(`/api/gestore/bookings/${x.b.id}/move-requests`).send(body(to))).status).toBe(401);
    expect((await post(x, x.p.id, body(to))).status).toBe(403);
    const outsider = await w.structure();
    expect((await post(x, outsider.gestoreId, body(to))).status).toBe(403);
    expect((await post(x, x.s.gestoreId, {})).status).toBe(400);
    expect((await post(x, x.s.gestoreId, body(to, { fieldId: "non-un-uuid" }))).status).toBe(400);
    expect((await post(x, x.s.gestoreId, body(to, { note: "x".repeat(301) }))).status).toBe(400);
    expect((await as(x.s.gestoreId).post(`/api/gestore/bookings/${randomUUID()}/move-requests`).send(body(to))).status).toBe(404);
  });

  it("errori del dominio con codici stabili: campo non valido (altro formato, altra struttura, inesistente), stesso orario, orario passato, orario occupato, gia' in attesa", async () => {
    const x = await scenario2(211);
    const to = slot(211, 22);
    const other = await scenario(212);
    for (const fieldId of [x.f9.id, other.f.id, randomUUID()]) {
      const r = await post(x, x.s.gestoreId, body(to, { fieldId }));
      expect([r.status, r.body.error]).toEqual([422, "invalid_field"]);
    }
    const same = await post(x, x.s.gestoreId, body(x.start));
    expect([same.status, same.body.error]).toEqual([422, "same_slot"]);
    const past = await post(x, x.s.gestoreId, body(new Date(Date.now() - 3600_000)));
    expect([past.status, past.body.error]).toEqual([422, "start_in_past"]);
    // il campo 2 e' occupato alle 22:00 da un'altra prenotazione
    const late = slot(211, 21, 30);
    await delegate(x.s, x.f2.id, late);
    const p2 = await w.player({ order: [x.f2.id], auto: true });
    await bookingOfSearch((await search(p2.id, late)).id);
    const busy = await post(x, x.s.gestoreId, body(late, { fieldId: x.f2.id }));
    expect([busy.status, busy.body.error]).toEqual([409, "slot_not_free"]);
    expect((await post(x, x.s.gestoreId, body(slot(211, 22, 30)))).status).toBe(200);
    const pending = await post(x, x.s.gestoreId, body(slot(211, 21)));
    expect([pending.status, pending.body.error]).toEqual([409, "request_pending"]);
  });

  it("senza l'esito del vecchio orario: 200 (torna «Da verificare»); «chiuso» senza nota: 422 old_slot_note_required; con oldSlot: 200 (#103)", async () => {
    const x = await scenario2(215);
    const to = slot(215, 22);
    const raw = (b: object) => as(x.s.gestoreId).post(`/api/gestore/bookings/${x.b.id}/move-requests`).send(b);
    const closed = await raw(body(to, { oldSlot: { outcome: "closed" } }));
    expect([closed.status, closed.body.error]).toEqual([422, "old_slot_note_required"]);
    expect((await raw(body(to, { oldSlot: { outcome: "closed", note: "Manutenzione" } }))).status).toBe(200);
  });

  it("onDecline (#111): assente vale keep; cancel si salva e le viste lo mostrano; valore non valido 400; il rifiuto che annulla risponde cancelled", async () => {
    const x = await scenario2(216);
    const raw = (b: object) => as(x.s.gestoreId).post(`/api/gestore/bookings/${x.b.id}/move-requests`).send({ oldSlot: { outcome: "busy" }, ...b });
    expect((await raw(body(slot(216, 22), { onDecline: "boh" }))).status).toBe(400);
    const keep = await raw(body(slot(216, 22)));
    expect(keep.status).toBe(200);
    const view = async () => (await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking.moveRequest;
    expect(await view()).toMatchObject({ id: keep.body.requestId, onDecline: "keep" });
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${keep.body.requestId}/cancel`).send({})).status).toBe(200);
    const cancel = await raw(body(slot(216, 22), { onDecline: "cancel" }));
    expect(cancel.status).toBe(200);
    const [row] = await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, cancel.body.requestId));
    expect(row).toMatchObject({ onDecline: "cancel" });
    expect(await view()).toMatchObject({ onDecline: "cancel" });
    expect((await as(x.s.gestoreId).get(`/api/gestore/bookings/${x.b.id}`)).body.booking.moveRequest).toMatchObject({ onDecline: "cancel" });
    // app in cache: «no» senza conferma non cambia nulla
    const gated = await as(x.p.id).post(`/api/move-requests/${cancel.body.requestId}/answer`).send({ answer: "decline" });
    expect([gated.status, gated.body.error ?? gated.body.code]).toEqual([409, "decline_cancels"]);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id)))[0]).toMatchObject({ status: "BOOKED" });
    expect((await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, cancel.body.requestId)))[0]).toMatchObject({ status: "pending" });
    const dec = await as(x.p.id).post(`/api/move-requests/${cancel.body.requestId}/answer`).send({ answer: "decline", cancelBooking: true });
    expect([dec.status, dec.body]).toEqual([200, { status: "declined", cancelled: true }]);
    expect((await db.select().from(schema.bookings).where(eq(schema.bookings.id, x.b.id)))[0]).toMatchObject({ status: "CANCELLED", cancelledBy: "gestore", cancelReason: "structure" });
  });

  it("richiesta su un altro campo: le viste di giocatore e gestore la mostrano (campo e prezzo nuovi); il giocatore accetta e la prenotazione si sposta; il gestore non puo' rispondere", async () => {
    const x = await scenario2(213);
    const to = slot(213, 22);
    const key = `g-${randomUUID()}`;
    const r = await post(x, x.s.gestoreId, body(to, { fieldId: x.f2.id, note: "Serve il campo" }), key);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "requested", requestId: expect.any(String) });
    expect((await post(x, x.s.gestoreId, body(to, { fieldId: x.f2.id }), key)).body).toEqual({ status: "duplicate" });
    const requestId = r.body.requestId as string;
    for (const view of [(await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking, (await as(x.s.gestoreId).get(`/api/gestore/bookings/${x.b.id}`)).body.booking]) {
      expect(view.moveRequest).toMatchObject({ id: requestId, requestedBy: "gestore", status: "pending", toStartAt: to.toISOString(), toFieldName: x.f2.name, toPriceCents: 9500, note: "Serve il campo" });
      expect(view.startAt).toBe(x.start.toISOString());
    }
    // chi risponde e' il giocatore: il gestore e un altro giocatore no
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" })).status).toBe(403);
    const other = await w.player();
    expect((await as(other.id).post(`/api/move-requests/${requestId}/answer`).send({ answer: "accept" })).status).toBe(403);
    expect((await as(x.p.id).post(`/api/move-requests/${requestId}/cancel`).send({})).status).toBe(403);
    const ok = await as(x.p.id).post(`/api/move-requests/${requestId}/answer`).set("Idempotency-Key", `p-${randomUUID()}`).send({ answer: "accept" });
    expect([ok.status, ok.body]).toEqual([200, { status: "accepted" }]);
    const view = (await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking;
    expect(view).toMatchObject({ code: x.b.code, startAt: to.toISOString(), fieldName: x.f2.name, priceCents: 9500, moveRequest: null });
    expect((await as(x.s.gestoreId).get(`/api/gestore/bookings/${x.b.id}`)).body.booking).toMatchObject({ fieldId: x.f2.id, priceCents: 9500, moveRequest: null });
  });

  it("rifiuto del giocatore: tutto com'e'; ritiro del gestore: solo lui, poi duplicate", async () => {
    const x = await scenario2(214);
    const a = (await post(x, x.s.gestoreId, body(slot(214, 22), { fieldId: x.f2.id }))).body.requestId as string;
    const dec = await as(x.p.id).post(`/api/move-requests/${a}/answer`).send({ answer: "decline", reason: "Non posso" });
    expect([dec.status, dec.body]).toEqual([200, { status: "declined" }]);
    const view = (await as(x.p.id).get(`/api/bookings/${x.b.id}`)).body.booking;
    expect(view).toMatchObject({ startAt: x.start.toISOString(), fieldName: x.f.name, moveRequest: null });

    const b = (await post(x, x.s.gestoreId, body(slot(214, 22, 30)))).body.requestId as string;
    expect((await as(x.p.id).post(`/api/move-requests/${b}/cancel`).send({})).status).toBe(403);
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${b}/cancel`).send({})).body).toEqual({ status: "cancelled" });
    expect((await as(x.s.gestoreId).post(`/api/move-requests/${b}/cancel`).send({})).body).toEqual({ status: "duplicate" });
    expect((await as(x.s.gestoreId).get(`/api/gestore/bookings/${x.b.id}`)).body.booking.moveRequest).toBeNull();
  });

  it("flag spento: la richiesta del gestore risponde 409 disabled", async () => {
    const x = await scenario2(215);
    setDomainConfig({ moveRequests: false });
    const r = await post(x, x.s.gestoreId, body(slot(215, 22)));
    expect([r.status, r.body.error]).toEqual([409, "disabled"]);
  });

  it("client tipizzato (contratto): gestore.requestMove, risposta del giocatore e ritiro del gestore", async () => {
    const x = await scenario2(216);
    const srv = await listen();
    try {
      const jar = (userId: string): typeof fetch => {
        let ready: Promise<string> | undefined;
        return (async (input: string | URL | Request, init: RequestInit = {}) => {
          ready ??= createTestSession(userId);
          const headers = new Headers(init.headers);
          headers.set("cookie", `cc_session=${await ready}`);
          return fetch(input as string, { ...init, headers });
        }) as typeof fetch;
      };
      const api = createApiClient(srv.base, { fetch: jar(x.p.id) });
      const g = createApiClient(srv.base, { fetch: jar(x.s.gestoreId) });
      const to = slot(216, 22);
      const r = await g.gestore.requestMove(x.b.id, { startAt: to.toISOString(), fieldId: x.f2.id, note: "ok?", oldSlot: { outcome: "open" } }, "gmv-k1");
      expect(r).toMatchObject({ status: "requested", requestId: expect.any(String) });
      expect((await api.player.booking(x.b.id)).booking.moveRequest).toMatchObject({ id: r.requestId, requestedBy: "gestore", toFieldName: x.f2.name, toPriceCents: 9500, note: "ok?" });
      await expect(g.gestore.requestMove(x.b.id, { startAt: slot(216, 22, 30).toISOString(), oldSlot: { outcome: "open" } })).rejects.toMatchObject({ status: 409, body: { error: "request_pending" } });
      await expect(g.moveRequests.answer(r.requestId!, { answer: "accept" })).rejects.toBeInstanceOf(ApiError);
      expect(await g.moveRequests.cancel(r.requestId!)).toEqual({ status: "cancelled" });
      const r2 = await g.gestore.requestMove(x.b.id, { startAt: to.toISOString(), fieldId: x.f2.id, oldSlot: { outcome: "open" } });
      expect(await api.moveRequests.answer(r2.requestId!, { answer: "accept" }, "gmv-a1")).toEqual({ status: "accepted" });
      expect((await g.gestore.booking(x.b.id)).booking).toMatchObject({ startAt: to.toISOString(), priceCents: 9500, moveRequest: null });
    } finally {
      await srv.close();
    }
  });
});


describe("API: elenco delle richieste di spostamento in attesa (Trello #108)", () => {
  const list = (userId: string) => as(userId).get("/api/gestore/move-requests");
  const playerActor = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
  const gestoreActor = (id: string) => ({ userId: id, role: "gestore" as const, channel: "pwa" as const });

  it("401 senza sessione, 403 al giocatore; un gestore senza strutture riceve l'elenco vuoto", async () => {
    const x = await scenario(400);
    expect((await request(app).get("/api/gestore/move-requests")).status).toBe(401);
    expect((await list(x.p.id)).status).toBe(403);
    const noStructures = await w.player();
    const asGestore = await db.update(schema.users).set({ role: "gestore" }).where(eq(schema.users.id, noStructures.id)).returning();
    expect(asGestore).toHaveLength(1);
    const r = await list(noStructures.id);
    expect([r.status, r.body]).toEqual([200, { moveRequests: [], total: 0 }]);
  });

  it("contiene solo le richieste del giocatore della sua struttura, con tutti i campi; ordine per inizio; total", async () => {
    const x = await scenario(401);
    const outsider = await scenario(402);
    const to = slot(401, 22);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(to, { note: "Posso un'ora dopo?" }))).body;
    await as(outsider.p.id).post(`/api/bookings/${outsider.b.id}/move-requests`).send(body(slot(402, 22)));
    const r = await list(x.s.gestoreId);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    expect(r.body.moveRequests).toHaveLength(1);
    expect(r.body.moveRequests[0]).toMatchObject({
      id: requestId,
      bookingId: x.b.id,
      code: x.b.code,
      playerName: x.p.name,
      structureId: x.s.id,
      structureName: expect.any(String),
      fieldId: x.f.id,
      fieldName: x.f.name,
      toFieldId: x.f.id,
      toFieldName: x.f.name,
      fromStartAt: x.start.toISOString(),
      fromEndAt: plus(x.start, 90).toISOString(),
      toStartAt: to.toISOString(),
      toEndAt: plus(to, 90).toISOString(),
      priceCents: 8000,
      toPriceCents: 8000,
      note: "Posso un'ora dopo?",
      expiresAt: x.start.toISOString(),
    });
    // l'altra struttura vede solo la sua
    const o = await list(outsider.s.gestoreId);
    expect(o.body.total).toBe(1);
    expect(o.body.moveRequests[0].bookingId).toBe(outsider.b.id);
  });

  it("le proposte del gestore non ci sono; ritirata, risposta e scaduta escono dall'elenco", async () => {
    const x = await scenario(403);
    // proposta del gestore: non e' una richiesta da rispondere
    const prop = await requestMove({ bookingId: x.b.id, startAt: slot(403, 22), oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) });
    expect(prop.status).toBe("requested");
    expect((await list(x.s.gestoreId)).body).toEqual({ moveRequests: [], total: 0 });
    await as(x.s.gestoreId).post(`/api/move-requests/${(prop as { requestId: string }).requestId}/cancel`).send({});

    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(403, 22)))).body;
    expect((await list(x.s.gestoreId)).body.total).toBe(1);
    await as(x.p.id).post(`/api/move-requests/${requestId}/cancel`).send({});
    expect((await list(x.s.gestoreId)).body.total).toBe(0);

    const r2 = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(403, 22)))).body.requestId;
    await as(x.s.gestoreId).post(`/api/move-requests/${r2}/answer`).send({ answer: "decline" });
    expect((await list(x.s.gestoreId)).body.total).toBe(0);
  });

  it("scaduta ma non ancora ripulita dallo sweep, o con la prenotazione non piu' prenotata: esclusa", async () => {
    const x = await scenario(404);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(404, 22)))).body;
    expect((await list(x.s.gestoreId)).body.total).toBe(1);
    await db.update(schema.changeRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.changeRequests.id, requestId));
    expect((await list(x.s.gestoreId)).body).toEqual({ moveRequests: [], total: 0 });
    await db.update(schema.changeRequests).set({ expiresAt: x.start }).where(eq(schema.changeRequests.id, requestId));
    expect((await list(x.s.gestoreId)).body.total).toBe(1);
    await db.update(schema.bookings).set({ status: "CANCELLED" }).where(eq(schema.bookings.id, x.b.id));
    expect((await list(x.s.gestoreId)).body.total).toBe(0);
    await db.update(schema.bookings).set({ status: "BOOKED" }).where(eq(schema.bookings.id, x.b.id));
  });

  it("flag spento: elenco vuoto", async () => {
    const x = await scenario(405);
    await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(405, 22)));
    setDomainConfig({ moveRequests: false });
    expect((await list(x.s.gestoreId)).body).toEqual({ moveRequests: [], total: 0 });
  });

  it("client tipizzato: api.gestore.moveRequests()", async () => {
    const x = await scenario(406);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(slot(406, 22)))).body;
    const srv = await listen();
    try {
      const cookie = await createTestSession(x.s.gestoreId);
      const g = createApiClient(srv.base, {
        fetch: (async (input: string | URL | Request, init: RequestInit = {}) => {
          const headers = new Headers(init.headers);
          headers.set("cookie", `cc_session=${cookie}`);
          return fetch(input as string, { ...init, headers });
        }) as typeof fetch,
      });
      const r = await g.gestore.moveRequests();
      expect(r.total).toBe(1);
      expect(r.moveRequests[0]).toMatchObject({ id: requestId, priceCents: 8000 });
    } finally {
      await srv.close();
    }
  });
});

describe("API: calendario con le richieste di spostamento (Trello #108)", () => {
  const gestoreActor = (id: string) => ({ userId: id, role: "gestore" as const, channel: "pwa" as const });
  const cal = async (x: { s: { gestoreId: string }; f: { id: string } }, at: Date) => {
    const day = at.toISOString().slice(0, 10);
    return (await as(x.s.gestoreId).get(`/api/gestore/calendar?fieldId=${x.f.id}&from=${day}&to=${day}`)).body;
  };
  const slotAt = (c: { slots: Array<{ startAt: string }> }, at: Date) => c.slots.find((s) => s.startAt === at.toISOString()) as Record<string, unknown>;

  it("richiesta del giocatore: lo slot bloccato resta EXTERNAL_BUSY con moveHold, quello prenotato porta movePending; il blocco ha il bookingId", async () => {
    const x = await scenario(410);
    // la griglia è di 90 minuti dalle 14:00: dopo le 20:00 c'è lo slot delle 21:30; lo si apre per provare che la risposta lo riporta com'era
    const to = plus(x.start, 90);
    await delegate(x.s, x.f.id, to);
    expect(slotAt(await cal(x, to), to)).toMatchObject({ state: "VERIFIED_FREE" });
    // slot libero della sera prima di rispondere: nessun campo nuovo
    expect(slotAt(await cal(x, x.start), x.start)).not.toHaveProperty("movePending");
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(to))).body;
    const c = await cal(x, x.start);
    expect(slotAt(c, x.start)).toMatchObject({ state: "BOOKED", movePending: "player" });
    expect(slotAt(c, x.start)).not.toHaveProperty("moveHold");
    const held = slotAt(c, to);
    expect(held).toMatchObject({ state: "EXTERNAL_BUSY", moveHold: { bookingId: x.b.id, requestedBy: "player" } });
    const hold = c.externalEvents.find((e: { source: string | null }) => e.source === "move_hold");
    expect(hold).toMatchObject({ bookingId: x.b.id });
    // risposta: tutto torna come prima
    await as(x.s.gestoreId).post(`/api/move-requests/${requestId}/answer`).send({ answer: "decline" });
    const after = await cal(x, x.start);
    expect(slotAt(after, x.start)).not.toHaveProperty("movePending");
    expect(slotAt(after, to)).not.toHaveProperty("moveHold");
    expect(slotAt(after, to)).toMatchObject({ state: "VERIFIED_FREE" });
  });

  it("proposta del gestore: moveHold con requestedBy gestore, movePending gestore sulla prenotazione", async () => {
    const x = await scenario(411);
    const to = plus(x.start, 90);
    const r = await requestMove({ bookingId: x.b.id, startAt: to, oldSlot: { outcome: "open" }, actor: gestoreActor(x.s.gestoreId) });
    expect(r.status).toBe("requested");
    const c = await cal(x, x.start);
    expect(slotAt(c, x.start)).toMatchObject({ state: "BOOKED", movePending: "gestore" });
    expect(slotAt(c, to)).toMatchObject({ state: "EXTERNAL_BUSY", moveHold: { bookingId: x.b.id, requestedBy: "gestore" } });
  });

  it("precedenza: prenotazione > chiusura > occupazione vera > blocco (nessun moveHold se c'e' altro nello slot)", async () => {
    const x = await scenario(412);
    // blocco di 30 minuti dopo: 20:30-22:00 copre lo slot prenotato (20:00) e quello delle 21:30
    const to = plus(x.start, 30);
    const { requestId } = (await as(x.p.id).post(`/api/bookings/${x.b.id}/move-requests`).send(body(to))).body;
    expect(requestId).toBeTruthy();
    const late = plus(x.start, 90); // slot 21:30-23:00
    let c = await cal(x, x.start);
    expect(slotAt(c, x.start)).toMatchObject({ state: "BOOKED", movePending: "player" });
    expect(slotAt(c, x.start)).not.toHaveProperty("moveHold"); // prenotazione vince
    expect(slotAt(c, late)).toMatchObject({ state: "EXTERNAL_BUSY", moveHold: { bookingId: x.b.id } });
    // un'occupazione vera dopo il blocco (22:00-23:00): le sue celle (22:00, 22:30) sono esterno senza moveHold;
    // la cella del blocco (21:30-22:00) mantiene stato e moveHold
    const ext = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: plus(to, 90), to: plus(late, 90), actor: gestoreActor(x.s.gestoreId) });
    expect(ext.status).toBe("applied");
    c = await cal(x, x.start);
    expect(slotAt(c, plus(to, 90))).toMatchObject({ state: "EXTERNAL_BUSY" });
    expect(slotAt(c, plus(to, 90))).not.toHaveProperty("moveHold");
    expect(slotAt(c, late)).toMatchObject({ state: "EXTERNAL_BUSY", moveHold: { bookingId: x.b.id } });
    // tolta l'occupazione resta il blocco; poi arriva una chiusura sopra il blocco e sopra la cella dopo
    expect((await removeExternalEvent(ext.eventId!, gestoreActor(x.s.gestoreId))).status).toBe("applied");
    // lo spostamento in attesa vince sulla chiusura (21:30), la chiusura vale dove non c'e' il blocco (22:00)
    const closed = await recordExternalEvent({ structureId: x.s.id, fieldId: x.f.id, from: plus(to, 90), to: plus(late, 90), kind: "closed", actor: gestoreActor(x.s.gestoreId) });
    expect(closed.status).toBe("applied");
    c = await cal(x, x.start);
    expect(slotAt(c, late)).toMatchObject({ state: "EXTERNAL_BUSY", moveHold: { bookingId: x.b.id } });
    expect(slotAt(c, plus(to, 90))).toMatchObject({ state: "CLOSED" });
    expect(slotAt(c, plus(to, 90))).not.toHaveProperty("moveHold");
    // l'evento vero non ha bookingId, il blocco si'
    expect(c.externalEvents.filter((e: { source: string | null }) => e.source !== "move_hold").every((e: object) => !("bookingId" in e))).toBe(true);
    expect(c.externalEvents.find((e: { source: string | null }) => e.source === "move_hold")).toMatchObject({ bookingId: x.b.id });
  });
});
