/** Giocatore: catalogo, ricerche, opzioni, prenotazioni, alternative di conflitto (docs/01, 02 §7.2). */
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { Router, type Request } from "express";
import { z } from "zod";
import { AcceptAlternativeSchema, SearchRequestSchema, type SearchRequest } from "@cecampo/shared";
import { db, schema } from "../../db/client";
import {
  acceptAlternative,
  acceptOption,
  activeNotesOf,
  activeStructureNotices,
  cancelBookingByPlayer,
  cancelSearch,
  createSearch,
  declineConflict,
  declineOption,
  getActiveSearch,
  getSearch,
  loadCatalog,
  playerCalendar,
  previewSearch,
  proposeAlternatives,
  type SearchDraft,
  type SearchView,
} from "../../domain";
import { resolveStructurePrefs } from "../../domain/profiles";
import { structureOrder } from "../../domain/catalog";
import { isoWeekday, parseYMD } from "../../domain/time";
import { forPlayer, pendingMoveRequestOf, pendingMoveRequestsOf, type MoveRequestView } from "../../domain/change-requests";
import { retryOfferFor, retrySearchForBooking } from "../../domain/retry-search";
import { recordBookingCancelledByPlayer, recordBookingRetried, recordConflictClosed, recordFormSearch } from "../../agent/orchestrator";
import { requireUser } from "../../http/auth";
import { httpError, parse, requireUserId, uuidParam } from "../../http/util";

const { bookings, structures, fields, conflicts, notices } = schema;

const draftOf = (b: SearchRequest): SearchDraft => {
  const d: SearchDraft = { startAt: b.startAt };
  if (b.footballType !== undefined) d.footballType = b.footballType;
  if (b.environment !== undefined) d.environment = b.environment;
  if (b.maxPriceCents !== undefined) d.maxPriceCents = b.maxPriceCents;
  if (b.radiusKm !== undefined) d.radiusKm = b.radiusKm;
  if (b.location !== undefined) d.location = b.location;
  if (b.structureId !== undefined) d.structureId = b.structureId;
  return d;
};

export function searchJson(s: SearchView) {
  return {
    id: s.id,
    status: s.status,
    mode: s.mode,
    startAt: s.startAt.toISOString(),
    endAt: s.endAt.toISOString(),
    createdAt: s.createdAt.toISOString(),
    effectiveFirstChoiceStructureId: s.effectiveFirstChoiceStructureId,
    snapshot: s.snapshot,
    exhausted: s.exhausted,
    bookingId: s.bookingId,
    options: s.options.map((o) => ({
      structureId: o.structureId,
      structureName: o.structureName,
      rank: o.rank,
      state: o.state,
      optionId: o.optionId,
      fieldId: o.fieldId,
      fieldName: o.fieldName,
      fieldCount: o.fieldCount,
      fieldIds: o.fieldIds,
      priceCents: o.priceCents,
      priceMinCents: o.priceMinCents,
      priceMaxCents: o.priceMaxCents,
      footballType: o.footballType,
      photoUrl: o.photoUrl,
      progress: o.progress,
      outcome: o.outcome,
      closedReason: o.closedReason,
      unavailableReason: o.unavailableReason,
      startAt: o.startAt.toISOString(),
      endAt: o.endAt.toISOString(),
      alternativeTo: o.alternativeTo ? o.alternativeTo.toISOString() : null,
    })),
  };
}

type BookingRow = typeof bookings.$inferSelect;
type StructureRow = typeof structures.$inferSelect;
const addressOf = (s: StructureRow) => ({
  street: s.street,
  streetNumber: s.streetNumber,
  postalCode: s.postalCode,
  city: s.city,
  province: s.province,
  entranceNotes: s.entranceNotes,
});
type ConflictRow = typeof conflicts.$inferSelect;
/**
 * Prenotazioni annullate perche' un evento chiuso del gestore (chiusura della struttura o di un campo) le ha coperte:
 * il conflitto e' nato da `markBusy` (l'audit porta l'id dell'evento) e la fonte dell'evento non e' `conflict_report`.
 * Il motivo «Chiusura» di «Segnala variazione» non conta: l'ha scelto il gestore sulla singola prenotazione.
 */
export async function closureCancelledIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const audits = await db
    .select({ bookingId: schema.eventsAudit.entityId, eventId: sql<string | null>`${schema.eventsAudit.payload}->>'externalEventId'` })
    .from(schema.eventsAudit)
    .where(and(eq(schema.eventsAudit.entityType, "booking"), eq(schema.eventsAudit.type, "booking.conflict.reported"), inArray(schema.eventsAudit.entityId, ids)));
  const withEvent = audits.filter((a) => !!a.eventId);
  if (withEvent.length === 0) return new Set();
  const evs = await db
    .select({ id: schema.externalEvents.id })
    .from(schema.externalEvents)
    .where(and(inArray(schema.externalEvents.id, withEvent.map((a) => a.eventId!)), eq(schema.externalEvents.kind, "closed"), or(isNull(schema.externalEvents.source), ne(schema.externalEvents.source, "conflict_report"))));
  const ok = new Set(evs.map((e) => e.id));
  return new Set(withEvent.filter((a) => ok.has(a.eventId!) && a.bookingId).map((a) => a.bookingId!));
}

/** Blocco «annullamento» delle viste prenotazione: chi, perche', e il motivo scritto dalla struttura (null se non annullata). */
export function cancellationOf(b: BookingRow, cf: ConflictRow | null, fromClosure = false) {
  if (b.status !== "CANCELLED") return null;
  return {
    by: b.cancelledBy,
    reason: b.cancelReason,
    structureReason: cf && (b.cancelReason === "conflict" || b.cancelReason === "replaced" || b.cancelReason === "structure") && cf.reasonCode ? { code: cf.reasonCode, details: cf.details, fromClosure } : null,
  };
}
function bookingJson(b: BookingRow, st: StructureRow, fieldName: string, conflict: ConflictRow | null | undefined, cancelledAfterConflict: boolean, notes: Array<{ id: string; text: string; createdAt: string }>, retrySearchAvailable = false, moveRequest: MoveRequestView | null = null, fromClosure = false) {
  return {
    id: b.id,
    code: b.code,
    status: b.status,
    origin: b.origin,
    startAt: b.startAt.toISOString(),
    endAt: b.endAt.toISOString(),
    priceCents: b.priceCents,
    structureId: b.structureId,
    structureName: st.name,
    structureAddress: addressOf(st),
    fieldId: b.fieldId,
    fieldName,
    searchId: b.searchId,
    cancellationFreeWindowMinutes: b.cancellationFreeWindowMinutes,
    conflict: conflict ? { id: conflict.id, status: conflict.status, reason: conflict.reason, reasonCode: conflict.reasonCode, details: conflict.details } : null,
    // annullata perché la giocatrice non ha autorizzato nessuna alternativa dopo il problema della struttura
    cancelledAfterConflict: cancelledAfterConflict && b.cancelReason !== "player",
    cancellation: cancellationOf(b, conflict ?? null, fromClosure),
    notes,
    // «Cerca un altro campo» (S3b): annullata dalla struttura, prima dell'inizio, una sola volta, con altre strutture da provare
    retrySearchAvailable,
    // richiesta di spostamento in attesa (solo `pending`: le chiuse non compaiono)
    // senza l'esito del vecchio orario: e' una decisione della struttura
    moveRequest: forPlayer(moveRequest),
    createdAt: b.createdAt.toISOString(),
  };
}

/** Prenotazioni il cui conflitto si è chiuso con «Annulla la prenotazione» (esito `declined`). */
async function declinedBookingIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ bookingId: conflicts.bookingId })
    .from(conflicts)
    .where(and(inArray(conflicts.bookingId, ids), eq(conflicts.status, "declined")));
  return new Set(rows.map((x) => x.bookingId));
}

export async function loadBookingView(bookingId: string) {
  const [row] = await db
    .select({ b: bookings, s: structures, fName: fields.name })
    .from(bookings)
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .where(eq(bookings.id, bookingId));
  if (!row) return null;
  // l'ultimo conflitto in qualsiasi stato: serve anche a prenotazioni annullate, per mostrare il motivo
  const [cf] = await db.select().from(conflicts).where(eq(conflicts.bookingId, bookingId)).orderBy(desc(conflicts.reportedAt)).limit(1);
  const declined = row.b.status === "CANCELLED" && (await declinedBookingIds([bookingId])).has(bookingId);
  return { row, view: bookingJson(row.b, row.s, row.fName, cf ?? null, declined, await activeNotesOf(bookingId), (await retryOfferFor(row.b)).length > 0, await pendingMoveRequestOf(bookingId), (await closureCancelledIds([bookingId])).has(bookingId)) };
}

const footballTypeQuery = (req: Request): number => {
  const n = Number(typeof req.query.footballType === "string" ? req.query.footballType : NaN);
  if (!Number.isInteger(n) || n < 1 || n > 99) throw httpError(400, "invalid_football_type");
  return n;
};

const idemKey = (req: Request, userId: string): string | undefined => {
  const h = req.get("idempotency-key");
  return h ? `${userId}:${h.slice(0, 200)}` : undefined;
};

export function playerRouter(): Router {
  const r = Router();
  // solo i propri percorsi: il router e' montato su /api e non deve intercettare altro (404 vs 401)
  r.use(["/catalog", "/searches", "/bookings", "/notices", "/player"], requireUser);

  // Avvisi vivi di strutture e campi (Trello #63): letti da ogni utente autenticato, giocatore o gestore
  r.get("/notices", async (req, res) => {
    const raw = typeof req.query.structureIds === "string" ? req.query.structureIds : "";
    const ids = [...new Set(raw.split(",").map((x) => x.trim()).filter(Boolean))];
    if (ids.length > 20 || !ids.every((x) => z.string().uuid().safeParse(x).success)) throw httpError(400, "invalid_structure_ids");
    const found = await activeStructureNotices(ids);
    res.json({ notices: Object.fromEntries(ids.map((id) => [id, found.get(id) ?? []])) });
  });

  r.get("/catalog", async (_req, res) => {
    const catalog = await loadCatalog();
    const sts = catalog.length
      ? await db.select({ id: structures.id, city: structures.city, street: structures.street, streetNumber: structures.streetNumber }).from(structures).where(inArray(structures.id, [...new Set(catalog.map((c) => c.structureId))]))
      : [];
    const byId = new Map(sts.map((s) => [s.id, s]));
    res.json({
      fields: catalog.map((c) => ({
        fieldId: c.fieldId,
        fieldName: c.fieldName,
        structureId: c.structureId,
        structureName: c.structureName,
        footballType: c.footballType,
        environment: c.environment,
        priceCents: c.priceCents,
        lat: c.lat,
        lng: c.lng,
        city: byId.get(c.structureId)?.city ?? null,
        address: [byId.get(c.structureId)?.street, byId.get(c.structureId)?.streetNumber].filter(Boolean).join(" ") || null,
      })),
    });
  });

  /* ───────── Tab «Calendario» (D58) ───────── */

  /** Strutture attive con almeno un campo attivo del formato: le scelte dal giocatore per prime, poi per nome, in fondo le escluse. */
  r.get("/player/structures", async (req, res) => {
    const footballType = footballTypeQuery(req);
    const catalog = (await loadCatalog()).filter((f) => f.footballType === footballType);
    const prefs = await resolveStructurePrefs(requireUserId(req));
    const excluded = new Set(prefs.excluded);
    const order = structureOrder(catalog, prefs.ordered.filter((id) => !excluded.has(id)));
    const ordered = [...order.filter((id) => !excluded.has(id)), ...order.filter((id) => excluded.has(id))];
    const names = new Map(catalog.map((f) => [f.structureId, f.structureName]));
    const vis = ordered.length ? await db.select({ id: structures.id, v: structures.playerCalendarVisible }).from(structures).where(inArray(structures.id, ordered)) : [];
    const visible = new Map(vis.map((x) => [x.id, x.v]));
    res.json({ structures: ordered.map((id) => ({ id, name: names.get(id)!, calendarVisible: visible.get(id) ?? true })) });
  });

  r.get("/player/structures/:id/calendar", async (req, res) => {
    const id = uuidParam(req, "id");
    const footballType = footballTypeQuery(req);
    let week: string | undefined;
    if (req.query.week !== undefined) {
      const raw = typeof req.query.week === "string" ? req.query.week : "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw httpError(400, "invalid_week");
      const p = parseYMD(raw);
      // data reale e lunedi'
      if (new Date(Date.UTC(p.year, p.month - 1, p.day)).toISOString().slice(0, 10) !== raw || isoWeekday(p) !== 1) throw httpError(400, "invalid_week");
      week = raw;
    }
    // D67: `firstAvailable=true` chiede la settimana del primo orario disponibile (fino a 4 settimane); con `week` non ha senso
    const firstAvailable = req.query.firstAvailable === "true";
    if (req.query.firstAvailable !== undefined && (!firstAvailable || week)) throw httpError(400, "invalid_first_available");
    const out = await playerCalendar(id, footballType, { week, firstAvailable });
    if (!out) throw httpError(404, "unknown_structure");
    res.json(out);
  });

  /* ───────── Ricerche ───────── */

  r.post("/searches/preview", async (req, res) => {
    const b = parse(SearchRequestSchema, req.body);
    const p = await previewSearch(requireUserId(req), draftOf(b), b.overrides);
    if ("error" in p) throw httpError(p.error === "user_not_found" ? 401 : p.error === "unknown_profile" || p.error === "unknown_structure" ? 404 : p.error === "calendar_hidden" ? 403 : p.error === "not_available" ? 409 : p.error === "too_many_searches" ? 429 : 422, p.error);
    res.json({
      profile: p.profile,
      startAt: p.startAt.toISOString(),
      endAt: p.endAt.toISOString(),
      mode: p.mode,
      criteria: p.criteria,
      effectiveFirstChoiceStructureId: p.effectiveFirstChoiceStructureId,
      orderedStructureIds: p.orderedStructureIds,
      excludedStructureIds: p.excludedStructureIds,
      list: p.list.map(({ fields: _fields, ...st }) => st),
      candidates: p.candidates,
      fullOrder: p.fullOrder,
      verification: p.verification,
    });
  });

  r.post("/searches", async (req, res) => {
    const userId = requireUserId(req);
    const b = parse(SearchRequestSchema, req.body);
    const out = await createSearch(userId, draftOf(b), b.overrides, { channel: "pwa", ...(b.replaceSearchId ? { replaceSearchId: b.replaceSearchId } : {}) });
    if (out.ok) {
      await recordFormSearch(userId, out.search);
      return void res.status(201).json({ search: searchJson(out.search) });
    }
    switch (out.error) {
      case "active_search_exists":
        throw httpError(409, out.error, { searchId: out.searchId });
      case "verification_required":
        throw httpError(403, out.error, { missing: out.missing });
      case "no_eligible_fields":
        throw httpError(422, out.error);
      case "user_not_found":
        throw httpError(401, "unauthenticated");
      case "unknown_profile":
      case "unknown_structure":
        throw httpError(404, out.error);
      case "calendar_hidden":
        throw httpError(403, out.error);
      case "too_many_searches":
        throw httpError(429, out.error);
      case "not_available":
        throw httpError(409, out.error);
      default:
        throw httpError(422, out.error);
    }
  });

  r.get("/searches/active", async (req, res) => {
    const s = await getActiveSearch(requireUserId(req));
    res.json({ search: s ? searchJson(s) : null });
  });

  r.get("/searches/:id", async (req, res) => {
    const s = await getSearch(uuidParam(req, "id"));
    if (!s || s.userId !== requireUserId(req)) throw httpError(404, "not_found");
    res.json({ search: searchJson(s) });
  });

  r.post("/searches/:id/cancel", async (req, res) => {
    const out = await cancelSearch(requireUserId(req), uuidParam(req, "id"));
    if (out.status === "cancelled") return void res.json({ ok: true });
    if (out.status === "not_active") throw httpError(409, "not_active");
    throw httpError(404, "not_found"); // forbidden e not_found: non si rivela l'esistenza
  });

  r.post("/searches/:id/options/:optionId/accept", async (req, res) => {
    const userId = requireUserId(req);
    const searchId = uuidParam(req, "id");
    const out = await acceptOption(searchId, uuidParam(req, "optionId"), { userId, idempotencyKey: idemKey(req, userId) });
    switch (out.status) {
      case "booked":
        return void res.json({ status: "booked", bookingId: out.bookingId, code: out.code, duplicate: out.duplicate ?? false });
      case "duplicate": {
        // stessa Idempotency-Key gia' consumata: stesso esito della prima chiamata
        const [b] = await db.select().from(bookings).where(eq(bookings.searchId, searchId));
        if (b) return void res.json({ status: "booked", bookingId: b.id, code: b.code, duplicate: true });
        throw httpError(409, "request_in_progress");
      }
      case "not_available":
        throw httpError(409, "not_available", out.reason ? { reason: out.reason } : {});
      default:
        throw httpError(404, "not_found");
    }
  });

  r.post("/searches/:id/options/:optionId/decline", async (req, res) => {
    const out = await declineOption(uuidParam(req, "id"), uuidParam(req, "optionId"), { userId: requireUserId(req) });
    if (out.status === "declined") return void res.json({ ok: true });
    if (out.status === "not_available") throw httpError(409, "not_available");
    throw httpError(404, "not_found");
  });

  /* ───────── Prenotazioni ───────── */

  r.get("/bookings", async (req, res) => {
    const userId = requireUserId(req);
    const rows = await db
      .select({ b: bookings, s: structures, fName: fields.name })
      .from(bookings)
      .innerJoin(structures, eq(structures.id, bookings.structureId))
      .innerJoin(fields, eq(fields.id, bookings.fieldId))
      .where(eq(bookings.userId, userId))
      .orderBy(desc(bookings.startAt))
      .limit(200);
    const cancelledIds = rows.filter((x) => x.b.status === "CANCELLED").map((x) => x.b.id);
    const declined = await declinedBookingIds(cancelledIds);
    // l'elenco non porta il conflitto, ma per le annullate serve il motivo (blocco `cancellation`): conflitto piu' recente per prenotazione
    const latest = new Map<string, ConflictRow>();
    if (cancelledIds.length) {
      const cfs = await db.select().from(conflicts).where(inArray(conflicts.bookingId, cancelledIds)).orderBy(asc(conflicts.reportedAt));
      for (const cf of cfs) latest.set(cf.bookingId, cf);
    }
    const noteRows = rows.length
      ? await db
          .select({ id: notices.id, bookingId: notices.bookingId, text: notices.text, createdAt: notices.createdAt })
          .from(notices)
          .where(and(inArray(notices.bookingId, rows.map((x) => x.b.id)), isNull(notices.removedAt)))
          .orderBy(asc(notices.createdAt), asc(notices.id))
      : [];
    const notesOf = (bookingId: string) => noteRows.filter((n) => n.bookingId === bookingId).map((n) => ({ id: n.id, text: n.text, createdAt: n.createdAt.toISOString() }));
    const moves = await pendingMoveRequestsOf(rows.map((x) => x.b.id));
    const fromClosure = await closureCancelledIds(cancelledIds);
    res.json({
      bookings: await Promise.all(
        rows.map(async (x) => {
          const cf = latest.get(x.b.id) ?? null;
          const retry = x.b.cancelReason === "structure" ? (await retryOfferFor(x.b)).length > 0 : false;
          return { ...bookingJson(x.b, x.s, x.fName, null, declined.has(x.b.id), notesOf(x.b.id), retry, moves.get(x.b.id) ?? null), cancellation: cancellationOf(x.b, cf, fromClosure.has(x.b.id)) };
        }),
      ),
    });
  });

  async function ownBooking(req: Request) {
    const found = await loadBookingView(uuidParam(req, "id"));
    if (!found || found.row.b.userId !== requireUserId(req)) throw httpError(404, "not_found");
    return found;
  }

  r.get("/bookings/:id", async (req, res) => {
    res.json({ booking: (await ownBooking(req)).view });
  });

  r.get("/bookings/:id/alternatives", async (req, res) => {
    const userId = requireUserId(req);
    const out = await proposeAlternatives(uuidParam(req, "id"), { userId });
    if (out.status !== "ok") throw httpError(out.status === "not_in_conflict" ? 409 : 404, out.status);
    res.json({
      conflictId: out.conflictId,
      options: out.options.map((o) => ({ ...o, startAt: o.startAt.toISOString(), endAt: o.endAt.toISOString() })),
    });
  });

  // «Annulla la prenotazione»: nessuna alternativa autorizzata, la prenotazione si chiude (idempotente)
  r.post("/bookings/:id/alternatives/decline", async (req, res) => {
    const userId = requireUserId(req);
    const out = await declineConflict(uuidParam(req, "id"), { userId, role: "player", channel: "pwa" }, { userId });
    if (out.status === "declined" || out.status === "already_declined") {
      // le chat del giocatore perdono l'avviso e i pulsanti di questa prenotazione; il modello trova la nota
      if (out.status === "declined") await recordConflictClosed(userId, uuidParam(req, "id"), "page").catch(console.error);
      return void res.json({ status: "declined" });
    }
    throw httpError(out.status === "not_in_conflict" ? 409 : 404, out.status);
  });

  // «Annulla la prenotazione» del giocatore, in qualsiasi momento prima dell'inizio: libera lo slot e avvisa la struttura
  r.post("/bookings/:id/cancel", async (req, res) => {
    const userId = requireUserId(req);
    const bookingId = uuidParam(req, "id");
    const key = req.get("idempotency-key");
    const out = await cancelBookingByPlayer({
      bookingId,
      userId,
      actor: { userId, role: "player", channel: "pwa" },
      idempotencyKey: key ? `${userId}:${key}` : undefined,
    });
    if (out.status === "cancelled" || out.status === "duplicate") {
      // le chat del giocatore perdono le azioni su questa prenotazione; il modello trova la nota
      if (out.status === "cancelled") await recordBookingCancelledByPlayer(userId, bookingId, "page").catch(console.error);
      return void res.json({ status: out.status });
    }
    throw httpError(out.status === "not_found" ? 404 : out.status === "forbidden" ? 403 : 409, out.status);
  });

  // «Cerca un altro campo» dopo l'annullamento della struttura: nuova ricerca, stesso orario, strutture d'origine meno questa
  r.post("/bookings/:id/retry-search", async (req, res) => {
    const userId = requireUserId(req);
    const out = await retrySearchForBooking({ bookingId: uuidParam(req, "id"), userId, channel: "pwa" });
    if (out.status === "started" || out.status === "already_started") {
      if (out.status === "started") await recordBookingRetried(userId, uuidParam(req, "id")).catch(console.error);
      return void res.json({ status: out.status, searchId: out.searchId });
    }
    if (out.status === "failed") {
      const e = out.error;
      if (e.error === "active_search_exists") throw httpError(409, "active_search_exists");
      if (e.error === "verification_required") throw httpError(422, "verification_required");
      if (e.error === "too_many_searches") throw httpError(429, e.error);
      throw httpError(422, e.error);
    }
    throw httpError(out.status === "not_found" ? 404 : out.status === "forbidden" ? 403 : 409, out.status);
  });

  const acceptAlt = async (req: Request, res: import("express").Response, fieldId: string) => {
    const userId = requireUserId(req);
    const out = await acceptAlternative({ bookingId: uuidParam(req, "id"), fieldId, userId, authorized: true });
    if (out.status === "replaced") return void res.json({ status: "replaced", newBookingId: out.newBookingId, code: out.code });
    const code = out.status === "forbidden" || out.status === "not_found" ? 404 : out.status === "authorization_required" ? 400 : 409;
    throw httpError(code, out.status);
  };
  r.post("/bookings/:id/alternatives/accept", async (req, res) => {
    const b = parse(AcceptAlternativeSchema, req.body);
    await acceptAlt(req, res, b.fieldId);
  });
  // forma del docs/05 (UC17): l'opzione e' il campo alternativo
  r.post("/bookings/:id/alternatives/:optionId/accept", async (req, res) => {
    parse(AcceptAlternativeSchema.pick({ authorized: true }), req.body);
    await acceptAlt(req, res, uuidParam(req, "optionId"));
  });

  return r;
}
