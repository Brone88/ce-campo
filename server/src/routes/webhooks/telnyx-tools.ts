/**
 * Tool webhook del Telnyx AI Assistant (D17), sotto /webhooks/telnyx/assistant/tools/:
 *  - report-conflict: il gestore dice che lo slot prenotato non e' piu libero (UC35/UC21, booking.notice).
 *  - record-external-event: il gestore detta un'occupazione esterna (UC16, qualunque chiamata gestore).
 *  - get-calendar: il gestore chiede com'e' il calendario in una data (sola lettura, Trello #96): solo lo STATO per campo e fascia, mai dati dei giocatori.
 *  - answer-move-request: la controparte accetta o rifiuta lo spostamento (solo chiamate `move.fallback_call`; richiesta e ruolo dall'outbox).
 * Auth come record-structure-response: Bearer TELNYX_TOOLS_SECRET + header x-call-token. Ogni tool gira
 * nell'operazione della chiamata e chiama lo stesso comando di dominio delle API.
 */
import express, { type Request, type Response, type Router } from "express";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { brand, env } from "../../config/env";
import { db, schema } from "../../db/client";
import { ensureOperationFor } from "../../channels/call-ops";
import { bearerMatches } from "../../channels/secrets";
import { formatSlot } from "../../channels/templates";
import { extendHangupGrace, HANGUP_GRACE_MS, scheduleHangup } from "../../channels/voice-hangup";
import { getCallToken, getVoiceContext, setVoiceContext, storeCallResult, type CallToken } from "../../channels/voice-context";
import { domainCommands, type Actor } from "../../domain/commands";
import { answerMoveRequest, MOVE_NOTE_MAX } from "../../domain/change-requests";
import { otherDetailsMissing } from "../../domain/conflict";
import { addBookingNote } from "../../domain/notes";
import { recordExternalEvent } from "../../domain/external";
import { fieldsCalendar } from "../../domain/calendar";
import { voiceCalendar } from "../../channels/voice-calendar";
import { matchByName, norm } from "../../domain/names";
import { addDays, localToUtc, parseHHMM, parseYMD } from "../../domain/time";
import { runInOperation, type OperationContext } from "../../metering";

export { matchByName, norm };

type Obj = Record<string, unknown>;

export interface ToolCall {
  callControlId: string;
  /** Tipo di notifica della chiamata (booking.notice, check.fallback_call) se in uscita. */
  kind: string | null;
  bookingId: string | null;
  userId: string | null;
  structureIds: string[];
  operation: OperationContext;
  /** Chiamata `move.fallback_call`: la richiesta e chi risponde, letti dall'outbox (mai dall'input del tool). */
  requestId: string | null;
  recipientRole: "gestore" | "player" | null;
}

const raw = express.raw({ type: "application/json", limit: "64kb" });

/** Contesto della chiamata: outbox (chiamate in uscita) oppure identita del chiamante (in ingresso). */
async function resolveCall(call: CallToken): Promise<ToolCall> {
  const ctx = (await getVoiceContext(call.callControlId)) ?? {};
  const outboxId = ctx.outboxId ?? call.outboxId;
  let kind: string | null = ctx.kind ?? null;
  let bookingId: string | null = null;
  let userId: string | null = ctx.gestoreUserId ?? null;
  let structureIds: string[] = ctx.structureIds ?? [];
  let requestId: string | null = null;
  let recipientRole: ToolCall["recipientRole"] = null;

  if (outboxId) {
    const [row] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, outboxId)).limit(1);
    if (row) {
      kind = row.kind;
      const payloadBooking = (row.payload as { bookingId?: unknown } | null)?.bookingId;
      bookingId = row.bookingId ?? (typeof payloadBooking === "string" ? payloadBooking : null);
      userId = row.userId ?? userId;
      if (row.structureId) structureIds = [row.structureId];
      if (row.kind === "move.fallback_call") {
        const p = (row.payload ?? {}) as Obj;
        requestId = typeof p.requestId === "string" ? p.requestId : null;
        recipientRole = p.recipientRole === "player" ? "player" : p.recipientRole === "gestore" ? "gestore" : null;
      }
    }
  }

  let operation: OperationContext;
  if (ctx.operationId && ctx.operationType) {
    operation = { operationId: ctx.operationId, type: ctx.operationType as OperationContext["type"] };
  } else {
    operation = await ensureOperationFor({ outboxId, channel: "voice", actorRole: recipientRole ?? "gestore" });
    await setVoiceContext(call.callControlId, { operationId: operation.operationId, operationType: operation.type });
  }
  return { callControlId: call.callControlId, kind, bookingId, userId, structureIds, operation, requestId, recipientRole };
}

/** Auth + token + corpo JSON. Risponde da solo in caso di errore e ritorna null. */
async function begin(req: Request, res: Response): Promise<{ call: ToolCall; input: Obj } | null> {
  if (!bearerMatches(req.get("authorization"), env.TELNYX_TOOLS_SECRET)) {
    res.sendStatus(401);
    return null;
  }
  const token = req.get("x-call-token");
  if (!token) {
    res.sendStatus(400);
    return null;
  }
  const stored = await getCallToken(token);
  if (!stored) {
    res.status(404).json({ ok: false, error: "CALL_NOT_FOUND" });
    return null;
  }
  let input: unknown;
  try {
    input = JSON.parse((req.body as Buffer).toString("utf8") || "{}");
  } catch {
    res.status(400).json({ ok: false, error: "INVALID_JSON" });
    return null;
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    res.status(422).json({ ok: false, error: "INVALID_PARAMETERS" });
    return null;
  }
  // un tool dopo l'esito (es. un'occupazione dettata a fine chiamata) rinvia il riaggancio di sicurezza
  await extendHangupGrace(stored.callControlId);
  return { call: await resolveCall(stored), input: input as Obj };
}

const invalid = (res: Response) => res.status(422).json({ ok: false, error: "INVALID_PARAMETERS" });
const speak = (res: Response, ok: boolean, message: string, extra: Obj = {}) => res.json({ ok, message, ...extra });
/** Chi parla: il destinatario della chiamata di spostamento (gestore o giocatore, S7), altrimenti il gestore. */
const actorOf = (c: ToolCall): Actor => ({ userId: c.userId, role: c.recipientRole ?? "gestore", channel: "voice" });

async function auditTool(c: ToolCall, type: string, entityType: string, entityId: string | null, payload: Obj): Promise<void> {
  await db.insert(schema.eventsAudit).values({
    type,
    entityType,
    entityId,
    actorUserId: c.userId,
    actorRole: c.recipientRole ?? "gestore",
    payload: { callControlId: c.callControlId, ...payload },
    operationId: c.operation.operationId,
  });
}

/* ───────────────────────── Variabili dinamiche ───────────────────────── */

/**
 * ONE resolution for a field named by voice or typed: the name is looked up among ALL the active fields of the
 * structure first; it counts only if the unique hit is inside `pool` (the fields somebody still wants). A unique hit
 * outside the pool is an `outsider`: a real field nobody asked about, never to be recorded as free.
 */
export async function resolveNamedField<T extends { fieldId: string }>(
  structureId: string,
  pool: T[],
  spoken: string | undefined,
): Promise<{ named: Array<{ id: string; name: string }>; hit?: T; outsider: boolean }> {
  if (!spoken?.trim()) return { named: [], outsider: false };
  const active = await db
    .select({ id: schema.fields.id, name: schema.fields.name })
    .from(schema.fields)
    .where(and(eq(schema.fields.structureId, structureId), eq(schema.fields.status, "active")));
  const named = matchByName(active, spoken);
  const hit = named.length === 1 ? pool.find((p) => p.fieldId === named[0]!.id) : undefined;
  return { named, hit, outsider: named.length === 1 && !hit };
}

export { checkPoolOf, structureVariables } from "../../channels/voice-variables";

/* ───────────────────────── report-conflict ───────────────────────── */

const REASONS = ["already_busy", "closure", "other"] as const;

async function reportConflictTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { reason, details } = input;
  // `blocking` arriva anche come testo («true»/«false»): mai annullare senza un true esplicito
  const rawBlocking = input.blocking;
  const blocking: boolean | undefined = typeof rawBlocking === "boolean" ? rawBlocking : rawBlocking === "true" ? true : rawBlocking === "false" ? false : undefined;
  if (!REASONS.includes(reason as (typeof REASONS)[number]) || (details != null && (typeof details !== "string" || details.length > 1000)) || (rawBlocking != null && blocking === undefined)) return invalid(res);

  if (call.kind !== "booking.notice" || !call.bookingId) {
    return res.status(409).json({ ok: false, error: "NOT_A_BOOKING_NOTICE_CALL", message: "Questa chiamata non riguarda una prenotazione da segnalare." });
  }
  // «Altro» senza motivo: il giocatore lo leggerà, quindi l'assistente lo chiede a voce e non si chiama il dominio
  if (otherDetailsMissing(reason as string, typeof details === "string" ? details : undefined)) {
    return speak(res, false, "Qual è il motivo? E si può giocare lo stesso?", { needs_clarification: true });
  }
  // «Altro»: bloccante annulla subito, non bloccante è un avviso sulla prenotazione. Se non si sa, si chiede (nessuna scrittura)
  // Alla seconda risposta mancante non si insiste: avviso (la prenotazione resta valida), mai un annullamento senza `blocking: true`.
  let askedTwice = false;
  if (reason === "other" && blocking === undefined) {
    const asks = ((await getVoiceContext(call.callControlId))?.blockingAsks ?? 0) + 1;
    await setVoiceContext(call.callControlId, { blockingAsks: asks });
    if (asks < 2) return speak(res, false, "Si può giocare lo stesso, oppure impedisce di giocare?", { needs_clarification: true });
    askedTwice = true;
  }
  const [booking] = await db.select({ id: schema.bookings.id, code: schema.bookings.code, structureId: schema.bookings.structureId }).from(schema.bookings).where(eq(schema.bookings.id, call.bookingId)).limit(1);
  if (!booking || (call.structureIds.length > 0 && !call.structureIds.includes(booking.structureId))) {
    return res.status(404).json({ ok: false, error: "BOOKING_NOT_FOUND", message: "Non trovo la prenotazione." });
  }

  if (reason === "other" && (blocking === false || askedTwice)) {
    // non impedisce di giocare: avviso sulla prenotazione, la prenotazione resta valida e decide il giocatore
    const noted = await runInOperation(call.operation, async () => {
      const r = await addBookingNote({ bookingId: booking.id, text: Array.from(String(details).trim()).slice(0, 300).join(""), actor: actorOf(call), idempotencyKey: `voice:${call.callControlId}:note` });
      await auditTool(call, "voice.tool.report_conflict", "booking", booking.id, { reason, blocking: blocking ?? null, fallback: askedTwice, status: r.status });
      return r;
    });
    if (noted.status === "applied") await scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
    if (noted.status === "applied" || noted.status === "duplicate") {
      return speak(res, true, askedTwice ? "Ho avvisato il giocatore, la prenotazione resta valida. Se impedisce di giocare puoi annullarla dalla chat o dall'app." : "Va bene, avviso il giocatore. La prenotazione resta valida.", { duplicate: noted.status === "duplicate" });
    }
    return speak(res, false, "Non riesco a registrare l'avviso per questa prenotazione.", { error: String((noted as { reason?: string }).reason ?? noted.status).toUpperCase() });
  }

  const result = await runInOperation(call.operation, async () => {
    const r = await domainCommands.reportConflict({
      bookingId: booking.id,
      reason: reason as (typeof REASONS)[number],
      details: typeof details === "string" && details.trim() ? details.trim() : undefined,
      actor: actorOf(call),
      idempotencyKey: `voice:${call.callControlId}:conflict`,
    });
    await auditTool(call, "voice.tool.report_conflict", "booking", booking.id, { reason, status: r.status });
    return r;
  });

  if (result.status === "applied") await scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
  if (result.status === "applied" || result.status === "duplicate") {
    return speak(res, true, "Fatto: la prenotazione è annullata e il giocatore riceve il motivo.", { duplicate: result.status === "duplicate" });
  }
  return speak(res, false, "Non riesco a registrare la segnalazione per questa prenotazione.", { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
}

/* ───────────────────────── record-external-event ───────────────────────── */

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const pad = (s: string) => (s.length === 4 ? `0${s}` : s);

function intervalOf(date: string, from: string, to: string, tz: string): { start: Date; end: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !HHMM.test(from) || !HHMM.test(to)) return null;
  const d = parseYMD(date);
  const probe = new Date(Date.UTC(d.year, d.month - 1, d.day));
  if (probe.getUTCFullYear() !== d.year || probe.getUTCMonth() + 1 !== d.month || probe.getUTCDate() !== d.day) return null;
  const f = parseHHMM(from);
  const t = parseHHMM(to);
  const fm = f.hour * 60 + f.minute;
  const tm = t.hour * 60 + t.minute;
  if (fm === tm) return null;
  const endDay = tm < fm ? addDays(d, 1) : d; // 23:00-01:00 attraversa la mezzanotte
  return {
    start: localToUtc(d.year, d.month, d.day, f.hour, f.minute, tz),
    end: localToUtc(endDay.year, endDay.month, endDay.day, t.hour, t.minute, tz),
  };
}

async function recordExternalEventTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { field_name, field_id, date, from, to, note, kind: rawKind } = input;
  const optStr = (v: unknown, max: number) => v == null || (typeof v === "string" && v.length <= max);
  if (typeof date !== "string" || typeof from !== "string" || typeof to !== "string" || !optStr(field_name, 200) || !optStr(field_id, 64) || !optStr(note, 1000)) return invalid(res);
  // «occupato» (default) o «chiuso» (D38): il gestore che dice «il campo e' chiuso» non e' un campo occupato da altri
  if (rawKind != null && rawKind !== "" && rawKind !== "busy" && rawKind !== "closed") return invalid(res);
  const kind: "busy" | "closed" = rawKind === "closed" ? "closed" : "busy";
  // la chiamata di spostamento al giocatore (S7) non porta gli strumenti del gestore
  if (call.recipientRole === "player") {
    return res.status(409).json({ ok: false, error: "NOT_A_GESTORE_CALL", message: "Questa chiamata non riguarda la struttura." });
  }
  if (call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }

  const fields = await db
    .select({ id: schema.fields.id, name: schema.fields.name, structureId: schema.fields.structureId, tz: schema.structures.timezone })
    .from(schema.fields)
    .innerJoin(schema.structures, eq(schema.structures.id, schema.fields.structureId))
    .where(and(inArray(schema.fields.structureId, call.structureIds), eq(schema.fields.status, "active")));

  let match: (typeof fields)[number] | undefined;
  if (typeof field_id === "string" && field_id) {
    match = fields.find((f) => f.id === field_id);
  } else if (typeof field_name === "string" && field_name.trim()) {
    const hits = matchByName(fields, field_name);
    if (hits.length > 1) {
      return speak(res, false, `Quale campo intendi? ${hits.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: hits.map((f) => f.name) });
    }
    match = hits[0];
  } else if (fields.length === 1) {
    match = fields[0];
  } else {
    return speak(res, false, `Quale campo intendi? ${fields.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: fields.map((f) => f.name) });
  }
  if (!match) {
    return speak(res, false, `Non trovo quel campo. I campi sono: ${fields.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: fields.map((f) => f.name) });
  }

  const iv = intervalOf(date, pad(from), pad(to), match.tz);
  if (!iv) return invalid(res);

  const result = await runInOperation(call.operation, async () => {
    const r = await recordExternalEvent({
      structureId: match.structureId,
      fieldId: match.id,
      from: iv.start,
      to: iv.end,
      kind,
      note: typeof note === "string" && note.trim() ? note.trim() : undefined,
      actor: actorOf(call),
      idempotencyKey: `voice:${call.callControlId}:ext:${date}T${pad(from)}-${pad(to)}:${match.id}`,
    });
    await auditTool(call, "voice.tool.record_external_event", "field", match.id, { date, from, to, kind, status: r.status });
    return r;
  });

  if (result.status === "applied" || result.status === "duplicate") {
    // una ripetizione con un altro `kind` non cambia l'evento gia' registrato: si dice quello che c'e' davvero
    let storedKind = kind;
    if (result.status === "duplicate") {
      const [ev] = await db
        .select({ kind: schema.externalEvents.kind })
        .from(schema.externalEvents)
        .where(and(eq(schema.externalEvents.fieldId, match.id), eq(schema.externalEvents.startAt, iv.start), eq(schema.externalEvents.endAt, iv.end), eq(schema.externalEvents.source, "gestore"), isNull(schema.externalEvents.releasedAt)))
        .orderBy(desc(schema.externalEvents.createdAt))
        .limit(1);
      if (ev) storedKind = ev.kind;
    }
    const base = `Perfetto, ho segnato ${match.name} ${storedKind === "closed" ? "chiuso" : "occupato"} ${formatSlot(iv.start, iv.end)}.`;
    const conflicts = result.conflictBookingIds?.length ? ` In quell'orario c'era una prenotazione: ${brand.agentNameMid} avvisa il giocatore.` : "";
    return speak(res, true, base + conflicts, { duplicate: result.status === "duplicate", conflicts: result.conflictBookingIds?.length ?? 0 });
  }
  return speak(res, false, "Non riesco a registrare questa occupazione.", { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
}

/* ───────────────────────── get-calendar ───────────────────────── */

async function getCalendarTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { date, from_time, to_time, field_name } = input;
  const optTime = (v: unknown) => v == null || v === "" || (typeof v === "string" && HHMM.test(v));
  if (typeof date !== "string" || !optTime(from_time) || !optTime(to_time) || !(field_name == null || (typeof field_name === "string" && field_name.length <= 200))) return invalid(res);
  const fromT = typeof from_time === "string" && from_time ? pad(from_time) : "00:00";
  const toT = typeof to_time === "string" && to_time ? pad(to_time) : "23:59";
  if (!intervalOf(date, fromT, toT, "Europe/Rome")) return invalid(res);
  if (call.recipientRole === "player") {
    return res.status(409).json({ ok: false, error: "NOT_A_GESTORE_CALL", message: "Questa chiamata non riguarda la struttura." });
  }
  if (call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }

  const fields = await db
    .select({ id: schema.fields.id, name: schema.fields.name, structureId: schema.fields.structureId, tz: schema.structures.timezone, structureName: schema.structures.name })
    .from(schema.fields)
    .innerJoin(schema.structures, eq(schema.structures.id, schema.fields.structureId))
    .where(and(inArray(schema.fields.structureId, call.structureIds), eq(schema.fields.status, "active")))
    .orderBy(asc(schema.structures.name), asc(schema.fields.name));
  // a gestore with more than one structure: the field is said with its structure («Olimpia Campo A»), as in recent_actions (D38),
  // so two fields with the same name can be told apart, by ear and in the clarification
  if (new Set(fields.map((f) => f.structureId)).size > 1) for (const f of fields) f.name = `${f.structureName} ${f.name}`;

  // a read over all the fields is fine: without a name every field is read (unlike record-external-event, which writes)
  let chosen = fields;
  if (typeof field_name === "string" && field_name.trim()) {
    const hits = matchByName(fields, field_name);
    if (hits.length > 1) {
      return speak(res, false, `Quale campo intendi? ${hits.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: hits.map((f) => f.name) });
    }
    if (hits.length === 0) {
      return speak(res, false, `Non trovo quel campo. I campi sono: ${fields.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: fields.map((f) => f.name) });
    }
    chosen = hits;
  }
  if (chosen.length === 0) return speak(res, false, "Non ci sono campi attivi in questa struttura.", { fields: [] });

  const tzOf = new Map(chosen.map((f) => [f.id, f.tz]));
  const rangeOf = (f: { id: string }) => {
    const iv = intervalOf(date, fromT, toT, tzOf.get(f.id)!)!;
    return { from: iv.start, to: iv.end };
  };
  const day = parseYMD(date);
  // the asked calendar day, the same in every timezone
  const dayLabel = new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(Date.UTC(day.year, day.month - 1, day.day, 12)));

  const result = await runInOperation(call.operation, async () => {
    const cals = await fieldsCalendar(chosen, rangeOf);
    // nothing of the answer goes in the audit: only what was asked
    await auditTool(call, "voice.tool.get_calendar", chosen.length === 1 ? "field" : "structure", chosen.length === 1 ? chosen[0]!.id : call.structureIds[0]!, {
      date,
      from: fromT,
      to: toT,
      ...(chosen.length === 1 ? { fieldId: chosen[0]!.id } : {}),
    });
    return voiceCalendar(dayLabel, cals.map((c) => ({ name: c.field.name, timezone: c.timezone, slots: c.slots })));
  });
  return speak(res, true, result.message, { fields: result.fields });
}

/* ───────────────────────── answer-move-request ───────────────────────── */

async function answerMoveRequestTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { answer, reason } = input;
  if ((answer !== "accept" && answer !== "decline") || (reason != null && typeof reason !== "string")) return invalid(res);
  // solo la chiamata di ripiego di una richiesta di spostamento: la richiesta e chi risponde vengono dall'outbox, mai dall'input
  if (call.kind !== "move.fallback_call" || !call.requestId || !call.recipientRole) {
    return res.status(409).json({ ok: false, error: "NOT_A_MOVE_REQUEST_CALL", message: "Questa chiamata non riguarda una richiesta di spostamento." });
  }
  const requestId = call.requestId;
  const [cr] = await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, requestId)).limit(1);
  if (!cr) return res.status(404).json({ ok: false, error: "REQUEST_NOT_FOUND", message: "Non trovo la richiesta." });
  const slot = formatSlot(cr.fromStartAt, cr.fromEndAt);
  const newSlot = formatSlot(cr.toStartAt, cr.toEndAt);
  const token = req.get("x-call-token")!;
  const notAvailable = () => speak(res, false, `Quell'orario non è più libero: la prenotazione resta ${slot}.`, { error: "NOT_AVAILABLE" });
  // the request is closed after a not_available accept, so a repeat would read «not pending»: the outcome kept on the call token is replayed
  if (((await getCallToken(token))?.result as { moveStatus?: string } | null)?.moveStatus === "not_available") {
    await scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
    return notAvailable();
  }

  const result = await runInOperation(call.operation, async () => {
    const r = await answerMoveRequest({
      requestId,
      answer,
      // il motivo lo legge il richiedente: tagliato al massimo, mai un rifiuto per lunghezza
      reason: typeof reason === "string" ? Array.from(reason.trim()).slice(0, MOVE_NOTE_MAX).join("") : undefined,
      actor: actorOf(call),
      idempotencyKey: `voice:${call.callControlId}:move`,
    });
    await auditTool(call, "voice.tool.answer_move_request", "booking", cr.bookingId, { requestId, answer, status: r.status });
    return r;
  });

  // la ripetizione dello stesso tool ripete la stessa risposta: l'esito vero e' sulla richiesta
  let status: string = result.status;
  if (status === "duplicate") {
    const [now] = await db.select({ status: schema.changeRequests.status }).from(schema.changeRequests).where(eq(schema.changeRequests.id, requestId)).limit(1);
    status = now?.status === "accepted" ? "accepted" : now?.status === "declined" ? "declined" : "not_pending";
  }
  // whatever the outcome the call has nothing left to do: safety hangup in every case
  await scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
  if (status === "not_available") await storeCallResult(token, { moveStatus: "not_available" });
  const duplicate = result.status === "duplicate";
  switch (status) {
    case "accepted": {
      // a move to another field says which one (only the gestore proposes that, so it is the player who hears it)
      let where = "";
      if (cr.toFieldId !== cr.fromFieldId) {
        const [tf] = await db.select({ name: schema.fields.name }).from(schema.fields).where(eq(schema.fields.id, cr.toFieldId)).limit(1);
        if (tf?.name) where = `, ${/^campo\b/i.test(tf.name) ? `sul ${tf.name}` : `sul campo ${tf.name}`}`;
      }
      return speak(res, true, `Perfetto, la prenotazione è spostata a ${newSlot}${where}.`, { duplicate });
    }
    case "declined":
      return speak(res, true, `Va bene, la prenotazione resta ${slot}.`, { duplicate });
    case "not_available":
      return notAvailable();
    case "not_pending":
    case "expired":
      return speak(res, false, "Questa richiesta non è più in attesa.", { error: "NOT_PENDING" });
    default:
      return speak(res, false, "Non riesco a registrare la risposta.", { error: status.toUpperCase() });
  }
}

export function registerAssistantTools(router: Router): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      console.error("[assistant] tool failed:", (e as Error).message);
      if (!res.headersSent) res.status(500).json({ ok: false, error: "COMMAND_FAILED" });
    });
  };
  router.post("/tools/report-conflict", raw, wrap(reportConflictTool));
  router.post("/tools/record-external-event", raw, wrap(recordExternalEventTool));
  router.post("/tools/get-calendar", raw, wrap(getCalendarTool));
  router.post("/tools/answer-move-request", raw, wrap(answerMoveRequestTool));
}
