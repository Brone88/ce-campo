/**
 * S6a (Trello #79/#80): API delle richieste di spostamento. POST /api/bookings/:id/move-requests (giocatore),
 * POST /api/move-requests/:id/answer (gestore), POST /api/move-requests/:id/cancel (chi ha chiesto); le viste portano `moveRequest`.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApiError, createApiClient } from "@cecampo/shared";
import { setDomainConfig } from "../../src/domain/config";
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
  const p = await w.player({ order: [f.id], auto: true });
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
    const late = slot(124, 23);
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
      await expect(api.player.requestMove(x.b.id, { startAt: slot(128, 23).toISOString() })).rejects.toMatchObject({ status: 409, body: { error: "request_pending" } });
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
