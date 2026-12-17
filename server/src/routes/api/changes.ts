/**
 * Richieste di spostamento della partita (Trello #79/#80, docs/01 §8): POST /api/bookings/:id/move-requests (il giocatore chiede),
 * POST /api/move-requests/:id/answer (risponde la controparte: il gestore), POST /api/move-requests/:id/cancel (ritira chi ha chiesto).
 * Il dominio decide chi puo' farlo; qui solo validazione, idempotenza (`Idempotency-Key`) e codici HTTP.
 */
import { eq } from "drizzle-orm";
import { Router, type Request } from "express";
import { MoveAnswerSchema, MoveRequestSchema } from "@cecampo/shared";
import { answerMoveRequest, cancelMoveRequest, requestMove, type Actor } from "../../domain";
import { db, schema } from "../../db/client";
import { requireUser } from "../../http/auth";
import { httpError, parse, requireUserId, uuidParam } from "../../http/util";

const idemKey = (req: Request): string | undefined => {
  const h = req.get("idempotency-key");
  return h ? `${requireUserId(req)}:${h.slice(0, 200)}` : undefined;
};

const actorOf = (req: Request): Actor => ({ userId: requireUserId(req), role: req.user!.role === "gestore" ? "gestore" : "player", channel: "pwa" });

/** Esiti che non sono un successo: codice HTTP e codice stabile (il web mostra il messaggio inline). */
const FAILURE: Record<string, number> = {
  not_found: 404,
  forbidden: 403,
  disabled: 409,
  booking_not_active: 409,
  slot_not_free: 409,
  request_pending: 409,
  not_pending: 409,
  not_available: 409,
  expired: 409,
  start_in_past: 422,
  start_not_aligned: 422,
  outside_hours: 422,
  invalid_start: 422,
  same_slot: 422,
  invalid_field: 422,
  note_too_long: 400,
  no_player: 422,
  old_slot_note_required: 422,
  reason_too_long: 400,
};
/** Errore HTTP di un esito del dominio (anche per la richiesta del gestore, in gestore.ts). */
export const moveFailure = (status: string) => httpError(FAILURE[status] ?? 422, status);
const fail = moveFailure;

export function changesRouter(): Router {
  const r = Router();
  r.use(["/move-requests", "/bookings/:id/move-requests"], requireUser);

  // «Sposta la partita» del giocatore: nuovo inizio sullo stesso campo
  r.post("/bookings/:id/move-requests", async (req, res) => {
    // la richiesta del gestore e' un'altra rotta (/api/gestore/bookings/:id/move-requests): qui chiede il giocatore
    if (req.user!.role === "gestore") throw httpError(403, "forbidden");
    const body = parse(MoveRequestSchema, req.body);
    const out = await requestMove({
      bookingId: uuidParam(req, "id"),
      startAt: new Date(body.startAt),
      note: body.note,
      actor: actorOf(req),
      idempotencyKey: idemKey(req),
    });
    if (out.status === "requested") return void res.json({ status: "requested", requestId: out.requestId });
    if (out.status === "duplicate") return void res.json({ status: "duplicate" });
    throw fail(out.status);
  });

  r.post("/move-requests/:id/answer", async (req, res) => {
    const body = parse(MoveAnswerSchema, req.body);
    // un «no» che annulla la prenotazione va confermato (`cancelBooking: true`): le app in cache mandano un «Rifiuta» senza avviso
    if (body.answer === "decline" && body.cancelBooking !== true) {
      const [pending] = await db.select({ requestedBy: schema.changeRequests.requestedBy, onDecline: schema.changeRequests.onDecline, status: schema.changeRequests.status }).from(schema.changeRequests).where(eq(schema.changeRequests.id, uuidParam(req, "id")));
      if (pending && pending.status === "pending" && pending.requestedBy === "gestore" && pending.onDecline === "cancel") throw httpError(409, "decline_cancels");
    }
    const out = await answerMoveRequest({ requestId: uuidParam(req, "id"), answer: body.answer, reason: body.reason, actor: actorOf(req), idempotencyKey: idemKey(req) });
    if (out.status === "accepted" || out.status === "declined" || out.status === "duplicate") return void res.json({ status: out.status, ...(out.cancelled ? { cancelled: true } : {}) });
    throw fail(out.status);
  });

  r.post("/move-requests/:id/cancel", async (req, res) => {
    const out = await cancelMoveRequest({ requestId: uuidParam(req, "id"), actor: actorOf(req), idempotencyKey: idemKey(req) });
    if (out.status === "cancelled" || out.status === "duplicate") return void res.json({ status: out.status });
    throw fail(out.status);
  });

  return r;
}
