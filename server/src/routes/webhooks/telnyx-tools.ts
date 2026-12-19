/**
 * Tool webhook del Telnyx AI Assistant (D17), sotto /webhooks/telnyx/assistant/tools/:
 *  - report-conflict: il gestore dice che lo slot prenotato non e' piu libero (UC35/UC21, booking.notice) oppure, in una chiamata in ingresso,
 *    segnala un problema o annulla una prenotazione gia trovata con find-booking e confermata a voce (Trello #101).
 *  - find-booking: il gestore indica una prenotazione con giorno, ora e campo (sola lettura, Trello #101): il backend la risolve tra le prenotazioni
 *    delle sue strutture e la voce la nomina solo con campo, giorno e ora, mai codice, nome o telefono del giocatore.
 *  - record-external-event: il gestore detta un'occupazione esterna (UC16, qualunque chiamata gestore).
 *  - open-slots: il gestore dice che un campo e' libero, aperto o prenotabile in una fascia («Segna aperto», Trello #103): la prima chiamata non scrive
 *    mai e chiede conferma; con `confirm` (e il codice dell'elenco) toglie chiusure e occupazioni e annulla le prenotazioni elencate.
 *  - get-calendar: il gestore chiede com'e' il calendario in una data (sola lettura, Trello #96): solo lo STATO per campo e fascia, mai dati dei giocatori.
 *  - answer-move-request: la controparte accetta o rifiuta lo spostamento (chiamate `move.fallback_call`: richiesta e ruolo dall'outbox; in ogni altra chiamata
 *    con un gestore la richiesta in attesa si risolve dalla struttura e accettare chiede conferma a voce, Trello #136).
 * Auth come record-structure-response: Bearer TELNYX_TOOLS_SECRET + header x-call-token. Ogni tool gira
 * nell'operazione della chiamata e chiama lo stesso comando di dominio delle API.
 */
import express, { type Request, type Response, type Router } from "express";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { brand, env } from "../../config/env";
import { db, schema } from "../../db/client";
import { ensureOperationFor } from "../../channels/call-ops";
import { bearerMatches } from "../../channels/secrets";
import { formatSlot } from "../../channels/templates";
import { CONFIRM_GRACE_MS, extendHangupGrace, HANGUP_GRACE_MS, scheduleHangup } from "../../channels/voice-hangup";
import { flagOf, pendingOverwriteFor, spokenBooking, VOICE_MOVE_ANSWER, VOICE_OPEN, VOICE_OVERWRITE } from "../../channels/voice-overwrite";
import { getCallToken, getVoiceContext, isCallOver, setVoiceContext, storeCallResult, type CallToken } from "../../channels/voice-context";
import { domainCommands, type Actor } from "../../domain/commands";
import { answerMoveRequest, MOVE_NOTE_MAX } from "../../domain/change-requests";
import { otherDetailsMissing } from "../../domain/conflict";
import { pendingMoveRequestsForStructures } from "../../agent/queries";
import { addBookingNote } from "../../domain/notes";
import { previewExternalEvents, recordExternalEvent } from "../../domain/external";
import { openSlots, previewOpenSlots, type OpenPreview } from "../../domain/delegation";
import { fieldsCalendar } from "../../domain/calendar";
import { spoken as spokenTime, voiceCalendar } from "../../channels/voice-calendar";
import { matchByName, norm } from "../../domain/names";
import { addDays, HHMM, intervalOf, localToUtc, pad, parseHHMM, parseYMD, ymd } from "../../domain/time";
import { runInOperation, type OperationContext } from "../../metering";
import { registerGestoreTools } from "./telnyx-tools-gestore";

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
  /** Riga outbox della chiamata: assente solo nelle chiamate in ingresso. */
  outboxId: string | null;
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
  return { callControlId: call.callControlId, kind, bookingId, userId, structureIds, operation, requestId, outboxId: outboxId ?? null, recipientRole };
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
  if (isCallOver(await getVoiceContext(stored.callControlId))) {
    res.status(409).json({ ok: false, error: "CALL_ENDED" });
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

export { resolveNamedField } from "./voice-check-answer";

export { checkPoolOf, structureVariables } from "../../channels/voice-variables";

/* ───────────────────────── report-conflict ───────────────────────── */

const REASONS = ["already_busy", "closure", "other"] as const;

/** Chiamata con un gestore (in ingresso o in uscita): solo la chiamata di spostamento al giocatore non lo è. */
const isGestoreCall = (c: ToolCall) => c.recipientRole !== "player";
/** La prenotazione scelta con find-booking vale 10 minuti; una ripetizione dello stesso esito, 2. */
const SELECTION_TTL_MS = 10 * 60_000;
const RETRY_WINDOW_MS = 2 * 60_000;
const freshWithin = (at: string | null | undefined, ms: number) => !!at && Date.now() - new Date(at).getTime() <= ms;
const noteHash = (text: string) => createHash("sha1").update(text.trim().toLowerCase().replace(/\s+/g, " ")).digest("hex").slice(0, 8);

async function reportConflictTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { reason, details } = input;
  // `blocking` arriva anche come testo («true»/«false»): mai annullare senza un true esplicito
  const rawBlocking = input.blocking;
  const blocking: boolean | undefined = typeof rawBlocking === "boolean" ? rawBlocking : rawBlocking === "true" ? true : rawBlocking === "false" ? false : undefined;
  if (!REASONS.includes(reason as (typeof REASONS)[number]) || (details != null && (typeof details !== "string" || details.length > 1000)) || (rawBlocking != null && blocking === undefined)) return invalid(res);

  if (!isGestoreCall(call)) {
    return res.status(409).json({ ok: false, error: "NOT_A_GESTORE_CALL", message: "Questa chiamata non riguarda la struttura." });
  }
  // booking_notice: la prenotazione viene dall'outbox, salvo che il gestore ne abbia indicata un'altra con find-booking (vince la scelta).
  // In ogni altra chiamata con un gestore: quella trovata da find-booking e confermata dal gestore (Trello #101, #136)
  const selectionCtx = await getVoiceContext(call.callControlId);
  const selectedId = selectionCtx?.pendingBookingId && freshWithin(selectionCtx.pendingBookingAt, SELECTION_TTL_MS) ? selectionCtx.pendingBookingId : null;
  const isNoticeCall = call.kind === "booking.notice" && !!call.bookingId;
  // ordine: 1) la scelta fresca di find-booking, 2) la ripetizione di un esito appena scritto, 3) l'avviso della chiamata (solo se find-booking non e' mai stato usato), 4) si chiede
  if (!isNoticeCall && call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }
  let notice = false;
  let bookingId: string;
  let retry = false;
  if (selectedId) {
    bookingId = selectedId;
    notice = isNoticeCall && selectedId === call.bookingId;
  } else if (selectionCtx?.lastReportedBookingId && freshWithin(selectionCtx.lastReportedAt, RETRY_WINDOW_MS)) {
    // ripetizione dello stesso esito (il modello richiama il tool): si ripassa dal dominio, che è idempotente
    bookingId = selectionCtx.lastReportedBookingId;
    retry = true;
  } else if (isNoticeCall && !selectionCtx?.findBookingUsedAt) {
    bookingId = call.bookingId!;
    notice = true;
  } else {
    return speak(res, false, "Prima devo trovare la prenotazione. Di che giorno parli?", { error: "BOOKING_NOT_SELECTED", needs_clarification: true });
  }
  const inbound = !notice;
  if (inbound && call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }
  const [booking] = await db
    .select({ id: schema.bookings.id, structureId: schema.bookings.structureId, status: schema.bookings.status, startAt: schema.bookings.startAt })
    .from(schema.bookings)
    .where(eq(schema.bookings.id, bookingId))
    .limit(1);
  if (!booking || (call.structureIds.length > 0 && !call.structureIds.includes(booking.structureId))) {
    return res.status(404).json({ ok: false, error: "BOOKING_NOT_FOUND", message: "Non trovo la prenotazione." });
  }
  // in ingresso niente si scrive per una prenotazione non più da giocare (tranne la ripetizione di un esito già registrato)
  if (inbound && !retry) {
    if (booking.status === "CANCELLED") return speak(res, false, "Questa prenotazione risulta già annullata: non c'è altro da fare.", { error: "BOOKING_NOT_ACTIVE" });
    if (booking.status !== "BOOKED" || booking.startAt.getTime() <= Date.now()) return speak(res, false, "Questa partita è già iniziata: non posso più segnalarla.", { error: "BOOKING_NOT_ACTIVE" });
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
  // in ingresso una chiave per prenotazione (il gestore ne può segnalare più di una nella stessa chiamata); l'avviso porta anche l'impronta del testo,
  // così un secondo avviso diverso sulla stessa prenotazione è un avviso vero. La chiamata prosegue: nessun riaggancio di sicurezza.
  const keySuffix = notice ? "" : `:${booking.id}`;
  const done = async (keepSelection: boolean) => {
    if (notice) return scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
    await setVoiceContext(call.callControlId, {
      blockingAsks: 0,
      lastReportedBookingId: booking.id,
      lastReportedAt: new Date().toISOString(),
      ...(keepSelection ? {} : { pendingBookingId: null, pendingBookingAt: null }),
    });
  };

  if (reason === "other" && (blocking === false || askedTwice)) {
    // non impedisce di giocare: avviso sulla prenotazione, la prenotazione resta valida e decide il giocatore
    const text = Array.from(String(details).trim()).slice(0, 300).join("");
    const noteKey = `voice:${call.callControlId}:note${keySuffix}${notice ? "" : `:${noteHash(text)}`}`;
    const noted = await runInOperation(call.operation, async () => {
      const r = await addBookingNote({ bookingId: booking.id, text, actor: actorOf(call), idempotencyKey: noteKey });
      await auditTool(call, "voice.tool.report_conflict", "booking", booking.id, { reason, blocking: blocking ?? null, fallback: askedTwice, status: r.status });
      return r;
    });
    if (noted.status === "applied" || noted.status === "duplicate") {
      // dopo il secondo «non so» la prenotazione resta selezionata: «dimmelo e la annullo» deve poter valere per la stessa prenotazione
      if (noted.status === "applied" || !notice) await done(askedTwice);
      const msg = askedTwice
        ? notice
          ? "Ho avvisato il giocatore, la prenotazione resta valida. Se impedisce di giocare puoi annullarla dalla chat o dall'app."
          : "Ho avvisato il giocatore, la prenotazione resta valida. Se impedisce di giocare dimmelo e la annullo."
        : "Va bene, avviso il giocatore. La prenotazione resta valida.";
      return speak(res, true, msg, { duplicate: noted.status === "duplicate" });
    }
    return speak(res, false, "Non riesco a registrare l'avviso per questa prenotazione.", { error: String((noted as { reason?: string }).reason ?? noted.status).toUpperCase() });
  }

  const result = await runInOperation(call.operation, async () => {
    const r = await domainCommands.reportConflict({
      bookingId: booking.id,
      reason: reason as (typeof REASONS)[number],
      details: typeof details === "string" && details.trim() ? details.trim() : undefined,
      actor: actorOf(call),
      idempotencyKey: `voice:${call.callControlId}:conflict${keySuffix}`,
    });
    await auditTool(call, "voice.tool.report_conflict", "booking", booking.id, { reason, status: r.status });
    return r;
  });

  if (result.status === "applied" || result.status === "duplicate") {
    if (result.status === "applied" || !notice) await done(false);
    return speak(res, true, "Fatto: la prenotazione è annullata e il giocatore riceve il motivo.", { duplicate: result.status === "duplicate" });
  }
  return speak(res, false, "Non riesco a registrare la segnalazione per questa prenotazione.", { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
}

/* ───────────────────────── record-external-event ───────────────────────── */

export { HHMM, intervalOf, pad };

type WriteField = { id: string; name: string; structureId: string; tz: string };

/**
 * Il campo dettato dal gestore per i tool che scrivono (record-external-event, open-slots): per id, per nome (anche parziale) o l'unico.
 * Risponde da solo (domanda di chiarimento) e ritorna null quando non c'e' un campo solo.
 */
async function resolveWriteField(call: ToolCall, res: Response, field_name: unknown, field_id: unknown): Promise<WriteField | null> {
  const fields = await db
    .select({ id: schema.fields.id, name: schema.fields.name, structureId: schema.fields.structureId, tz: schema.structures.timezone })
    .from(schema.fields)
    .innerJoin(schema.structures, eq(schema.structures.id, schema.fields.structureId))
    .where(and(inArray(schema.fields.structureId, call.structureIds), eq(schema.fields.status, "active")));

  let match: WriteField | undefined;
  if (typeof field_id === "string" && field_id) {
    match = fields.find((f) => f.id === field_id);
  } else if (typeof field_name === "string" && field_name.trim()) {
    const hits = matchByName(fields, field_name);
    if (hits.length > 1) {
      speak(res, false, `Quale campo intendi? ${hits.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: hits.map((f) => f.name) });
      return null;
    }
    match = hits[0];
  } else if (fields.length === 1) {
    match = fields[0];
  } else {
    speak(res, false, `Quale campo intendi? ${fields.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: fields.map((f) => f.name) });
    return null;
  }
  if (!match) {
    speak(res, false, `Non trovo quel campo. I campi sono: ${fields.map((f) => f.name).join(", ")}.`, { needs_clarification: true, options: fields.map((f) => f.name) });
    return null;
  }
  return match;
}

async function recordExternalEventTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { field_name, field_id, date, from, to, note, kind: rawKind } = input;
  // `confirm` e `skip_booked` (Trello #103) anche come testo; `skip_booked` implica `confirm`; il resto e' un parametro non valido
  const confirmFlag = flagOf(input.confirm);
  const skipFlag = flagOf(input.skip_booked);
  if (confirmFlag === undefined || skipFlag === undefined) return invalid(res);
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

  const match = await resolveWriteField(call, res, field_name, field_id);
  if (!match) return;

  const iv = intervalOf(date, pad(from), pad(to), match.tz);
  if (!iv) return invalid(res);

  // la domanda di conferma vale solo per gli stessi dati, entro 10 minuti: altrimenti `confirm` e `skip_booked` contano come una prima chiamata
  const overwriteKey = `ext:${match.id}:${iv.start.toISOString()}:${iv.end.toISOString()}:${kind}`;
  const pending = confirmFlag || skipFlag ? pendingOverwriteFor(await getVoiceContext(call.callControlId), overwriteKey) : null;
  const notBefore = async () => (await getVoiceContext(call.callControlId))?.hangupNotBefore;

  const write = (token?: string, skip = false, again = "") => runInOperation(call.operation, async () => {
    const r = await recordExternalEvent({
      structureId: match.structureId,
      fieldId: match.id,
      from: iv.start,
      to: iv.end,
      kind,
      note: typeof note === "string" && note.trim() ? note.trim() : undefined,
      requirePreview: true,
      ...(token ? { previewToken: token, skipBooked: skip } : {}),
      actor: actorOf(call),
      // la scrittura parziale ha la sua chiave: «sì, ma lascia le prenotazioni» e poi «sì, annulla» sono due scritture diverse
      idempotencyKey: `voice:${call.callControlId}:ext:${date}T${pad(from)}-${pad(to)}:${match.id}${skip ? ":skip" : ""}${again}`,
    });
    await auditTool(call, "voice.tool.record_external_event", "field", match.id, {
      date,
      from,
      to,
      kind,
      status: r.status,
      ...(r.status === "applied" && token ? { confirmed: true, skipped: r.skippedBookingIds?.length ?? 0, cancelled: r.conflictBookingIds?.length ?? 0 } : {}),
    });
    return r;
  });
  // la scrittura parziale vale solo se la domanda e' davvero aperta: senza, `skip_booked` non cambia chiave ne' risposta
  const skip = Boolean(pending) && skipFlag;
  let result = await write(pending?.token, skip);

  // una chiave gia' usata nella stessa chiamata risponde «duplicate» anche se l'evento e' stato liberato nel frattempo (occupa, apri, occupa):
  // senza un evento vivo su quell'intervallo non e' un duplicato, si scrive di nuovo con una chiave nuova
  if (result.status === "duplicate") {
    const [live] = await db
      .select({ id: schema.externalEvents.id })
      .from(schema.externalEvents)
      .where(and(eq(schema.externalEvents.fieldId, match.id), lt(schema.externalEvents.startAt, iv.end), gt(schema.externalEvents.endAt, iv.start), eq(schema.externalEvents.source, "gestore"), isNull(schema.externalEvents.releasedAt)))
      .limit(1);
    if (!live) result = await write(pending?.token, skip, `:r${Date.now()}`);
  }

  const reasonOf = (r: typeof result) => (r as { reason?: string }).reason;
  if (result.status === "rejected" && (reasonOf(result) === "preview_required" || reasonOf(result) === "preview_changed")) {
    // nulla e' scritto e la chiave resta libera: si elencano le prenotazioni e si aspetta la risposta del gestore
    const pv = await previewExternalEvents({ structureId: match.structureId, fieldId: match.id, ranges: [{ from: iv.start, to: iv.end }], kind, actor: actorOf(call) });
    if (pv.status !== "applied") return speak(res, false, "Non riesco a registrare questa occupazione.", { error: "PREVIEW_FAILED" });
    const list = pv.bookings ?? [];
    if (list.length === 0) {
      // le prenotazioni sono sparite nel frattempo: niente da annullare, si scrive con il codice dell'elenco vuoto
      result = await write(pv.previewToken, false);
    } else {
      await setVoiceContext(call.callControlId, { pendingOverwrite: { key: overwriteKey, token: pv.previewToken!, at: new Date().toISOString(), bookings: list.length } });
      if (await notBefore()) await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
      return speak(res, false, VOICE_OVERWRITE.question(list, match.tz, Boolean(pending)), { needs_confirmation: true, bookings: list.length, can_skip_booked: pv.leftAfterSkip === true });
    }
  }
  const reason = reasonOf(result);
  if (result.status === "rejected" && reason === "nothing_left") {
    // tolte le prenotazioni non resta nulla: la domanda resta aperta, il gestore puo ancora dire sì o no
    if (await notBefore()) await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
    return speak(res, false, VOICE_OVERWRITE.nothingLeft(pending?.bookings ?? 1), { needs_confirmation: true });
  }

  if (result.status === "applied" || result.status === "duplicate") {
    // la domanda resta aperta dopo una scrittura parziale: il gestore puo ancora dire «annulla anche quelle»
    if (result.status === "applied" && pending && !skip) await setVoiceContext(call.callControlId, { pendingOverwrite: null });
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
    const what = `${match.name} ${storedKind === "closed" ? "chiuso" : "occupato"} ${formatSlot(iv.start, iv.end)}`;
    // una ripetizione della scrittura parziale e un duplicato: non porta l'elenco, vale quello della domanda
    const kept = result.skippedBookingIds?.length || (result.status === "duplicate" && skip ? pending?.bookings ?? 1 : 0);
    const cancelled = result.conflictBookingIds?.length ?? 0;
    const message = kept > 0 ? VOICE_OVERWRITE.partial(what, kept) : `Perfetto, ho segnato ${what}.${cancelled > 0 ? VOICE_OVERWRITE.cancelledTail(cancelled) : ""}`;
    return speak(res, true, message, { duplicate: result.status === "duplicate", conflicts: cancelled, ...(kept > 0 ? { skipped: kept } : {}) });
  }
  return speak(res, false, "Non riesco a registrare questa occupazione.", { error: String((result as { reason?: string }).reason ?? result.status).toUpperCase() });
}

/* ───────────────────────── open-slots ───────────────────────── */

async function openSlotsTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { field_name, field_id, date, from, to } = input;
  const confirmFlag = flagOf(input.confirm);
  const skipFlag = flagOf(input.skip_booked);
  if (confirmFlag === undefined || skipFlag === undefined) return invalid(res);
  const optStr = (v: unknown, max: number) => v == null || (typeof v === "string" && v.length <= max);
  if (typeof date !== "string" || typeof from !== "string" || typeof to !== "string" || !optStr(field_name, 200) || !optStr(field_id, 64)) return invalid(res);
  // ricorrenza settimanale (Trello #136): `weekdays` interi 1-7, `period_to` facoltativo qui (se manca si chiede)
  const { weekdays, period_to } = input;
  // `weekdays: []` e' come assente (giorno singolo): il modello puo' mandare l'elenco vuoto
  const weekdaysOk = weekdays == null || (Array.isArray(weekdays) && weekdays.length <= 7 && weekdays.every((d) => Number.isInteger(d) && d >= 1 && d <= 7));
  if (!weekdaysOk || !(period_to == null || period_to === "" || typeof period_to === "string")) return invalid(res);
  if (call.recipientRole === "player") {
    return res.status(409).json({ ok: false, error: "NOT_A_GESTORE_CALL", message: "Questa chiamata non riguarda la struttura." });
  }
  if (call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }
  const match = await resolveWriteField(call, res, field_name, field_id);
  if (!match) return;
  if (Array.isArray(weekdays) && weekdays.length > 0) return openRecurringTool(res, call, match, { date, from, to, weekdays: weekdays as number[], periodTo: typeof period_to === "string" ? period_to : "", confirmed: confirmFlag });
  // «tutto il giorno» arriva come 00:00-23:59: la fine e' la mezzanotte (Trello #123, gli orari si segnano alla mezz'ora)
  const raw = intervalOf(date, pad(from), pad(to), match.tz);
  const iv = raw && pad(to) === "23:59" ? { start: raw.start, end: new Date(raw.end.getTime() + 60_000) } : raw;
  if (!iv) return invalid(res);

  const spec = { kind: "multiple" as const, fieldId: match.id, from: iv.start, to: iv.end };
  // la domanda di conferma vale solo per gli stessi dati, entro 10 minuti: altrimenti `confirm` e `skip_booked` contano come una prima chiamata
  const key = `open:${match.id}:${iv.start.toISOString()}:${iv.end.toISOString()}`;
  const pending = confirmFlag || skipFlag ? pendingOverwriteFor(await getVoiceContext(call.callControlId), key) : null;
  const notBefore = async () => (await getVoiceContext(call.callControlId))?.hangupNotBefore;
  const skip = Boolean(pending) && skipFlag;
  const bounds = (pv: { slots: OpenPreview["slots"] }) => {
    const inc = pv.slots.filter((x) => x.status === "included");
    return { first: new Date(Math.min(...inc.map((x) => x.startAt.getTime()))), last: new Date(Math.max(...inc.map((x) => x.endAt.getTime()))) };
  };

  // senza una domanda valida non si scrive mai: si elencano le prenotazioni (se ci sono) e si aspetta il sì del gestore
  const ask = async (changed: boolean) => {
    const pv = await previewOpenSlots(match.structureId, spec, { overwrite: true, withBookings: true });
    if ("error" in pv) return pv.error === "not_half_hour" ? speak(res, false, VOICE_OPEN.notHalfHour, { needs_clarification: true }) : speak(res, false, VOICE_OPEN.failed, { error: pv.error.toUpperCase() });
    if (pv.slots.length === 0) return speak(res, false, VOICE_OPEN.noGrid, { needs_clarification: true });
    if (pv.included === 0) return speak(res, true, VOICE_OPEN.none, { nothing_to_open: true });
    const list = pv.bookingList ?? [];
    await setVoiceContext(call.callControlId, { pendingOverwrite: { key, token: pv.previewToken!, at: new Date().toISOString(), bookings: list.length } });
    if (await notBefore()) await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
    const { first, last } = bounds(pv);
    const message = list.length > 0 ? VOICE_OVERWRITE.question(list, match.tz, changed) : VOICE_OPEN.question(`${match.name} ${formatSlot(first, last)}`);
    return speak(res, false, message, { needs_confirmation: true, bookings: list.length, can_skip_booked: list.length > 0 && pv.leftAfterSkip === true });
  };
  if (!pending) return ask(false);

  const result = await runInOperation(call.operation, async () => {
    const r = await openSlots(match.structureId, spec, actorOf(call), {
      overwrite: true,
      previewToken: pending.token,
      skipBooked: skip,
      // la scrittura parziale ha la sua chiave: «sì, ma lascia le prenotazioni» e poi «sì, annulla» sono due scritture diverse
      idempotencyKey: `voice:${call.callControlId}:open:${date}T${pad(from)}-${pad(to)}:${match.id}:${pending.at}${skip ? ":skip" : ""}`,
    });
    await auditTool(call, "voice.tool.open_slots", "field", match.id, {
      date,
      from,
      to,
      status: r.status,
      ...(r.status === "applied" ? { confirmed: true, skipped: r.skippedBookingIds?.length ?? 0, cancelled: r.cancelledBookingIds.length } : {}),
    });
    return r;
  });

  if (result.status === "rejected") {
    if (result.reason === "preview_required" || result.reason === "preview_changed") return ask(true);
    if (result.reason === "nothing_to_open") {
      if (skip) {
        // tolte le prenotazioni non resta nulla: la domanda resta aperta, il gestore puo ancora dire sì o no
        if (await notBefore()) await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
        return speak(res, false, VOICE_OVERWRITE.nothingLeft(pending.bookings ?? 1), { needs_confirmation: true });
      }
      await setVoiceContext(call.callControlId, { pendingOverwrite: null });
      return speak(res, true, VOICE_OPEN.none, { nothing_to_open: true });
    }
    return speak(res, false, VOICE_OPEN.failed, { error: result.reason.toUpperCase() });
  }
  // la domanda resta aperta dopo una scrittura parziale: il gestore puo ancora dire «annulla anche quelle»
  if (result.status === "applied" && !skip) await setVoiceContext(call.callControlId, { pendingOverwrite: null });
  const { first, last } = bounds(result.preview);
  const slot = formatSlot(first, last);
  const kept = result.skippedBookingIds?.length || (result.status === "duplicate" && skip ? pending.bookings ?? 1 : 0);
  const cancelled = result.cancelledBookingIds.length;
  const message = kept > 0 ? VOICE_OVERWRITE.partial(`${match.name} disponibile ${slot}`, kept) : `${VOICE_OPEN.done(match.name, slot)}${cancelled > 0 ? VOICE_OVERWRITE.cancelledTail(cancelled) : ""}`;
  return speak(res, true, message, { duplicate: result.status === "duplicate", conflicts: cancelled, ...(kept > 0 ? { skipped: kept } : {}) });
}

/* ───────────────────────── open-slots: ricorrenza settimanale (Trello #136) ───────────────────────── */

const WEEKDAY_NAMES = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
/** «giovedì», «martedì e giovedì», «lunedì, martedì e giovedì». */
const spokenWeekdays = (days: number[]) => {
  const names = days.map((d) => WEEKDAY_NAMES[d - 1]!);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`;
};
/** «31 marzo» (senza anno: l'anno si dice solo oltre quello in corso) per una data YYYY-MM-DD. */
const spokenDay = (ymdText: string, withYear: boolean) => {
  const p = parseYMD(ymdText);
  return new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", day: "numeric", month: "long", ...(withYear ? { year: "numeric" as const } : {}) }).format(new Date(Date.UTC(p.year, p.month - 1, p.day, 12)));
};

/** La domanda aperta di una ricorrenza vale solo per gli stessi dati, entro 10 minuti. */
const pendingFresh = (p: { key: string; at: string } | null | undefined, key: string) => !!p && p.key === key && freshWithin(p.at, SELECTION_TTL_MS);

async function openRecurringTool(
  res: Response,
  call: ToolCall,
  match: WriteField,
  a: { date: string; from: string; to: string; weekdays: number[]; periodTo: string; confirmed: boolean },
) {
  const clarify = (message: string) => speak(res, false, message, { needs_clarification: true });
  const weekdays = [...new Set(a.weekdays)].sort((x, y) => x - y);
  const fromT = pad(a.from);
  // «tutto il giorno» (23:59) vale fino alla mezzanotte
  const toT = pad(a.to) === "23:59" ? "00:00" : pad(a.to);
  if (!intervalOf(a.date, "00:00", "23:59", match.tz) || !HHMM.test(a.from) || !HHMM.test(a.to)) return invalid(res);
  if (!a.periodTo.trim()) return clarify(VOICE_OPEN.missingEnd);
  if (!intervalOf(a.periodTo, "00:00", "23:59", match.tz)) return invalid(res);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: match.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (a.periodTo < a.date || a.periodTo < today) return clarify(VOICE_OPEN.endInPast);
  const maxDay = ymd(addDays(parseYMD(a.date), 400));
  const tooLong = () => clarify(VOICE_OPEN.periodTooLong(spokenDay(maxDay, true)));
  if (a.periodTo > maxDay) return tooLong();

  const spec = { kind: "recurring" as const, fieldId: match.id, weekdays, fromTime: fromT, toTime: toT, periodFrom: a.date, periodTo: a.periodTo };
  // la ricorrenza non sovrascrive mai (come in chat): salta le mezz'ore chiuse, occupate o prenotate
  const pv = await previewOpenSlots(match.structureId, spec, { overwrite: false });
  if ("error" in pv) {
    if (pv.error === "not_half_hour") return clarify(VOICE_OPEN.notHalfHour);
    if (pv.error === "period_too_long") return tooLong();
    return speak(res, false, VOICE_OPEN.failed, { error: pv.error.toUpperCase() });
  }
  if (pv.included === 0) return speak(res, true, VOICE_OPEN.recurringNone, { nothing_to_open: true });

  const dayParts = parseYMD(a.date);
  const clockAt = (t: string) => {
    const hm = parseHHMM(t);
    return localToUtc(dayParts.year, dayParts.month, dayParts.day, hm.hour, hm.minute, match.tz);
  };
  const fromSaid = spokenTime(clockAt(fromT), match.tz);
  const toSaid = toT === "00:00" ? "24" : spokenTime(clockAt(toT), match.tz, true);
  const days = spokenWeekdays(weekdays);
  const until = spokenDay(a.periodTo, a.periodTo.slice(0, 4) !== today.slice(0, 4));
  const key = `open-rec:${match.id}:${weekdays.join(",")}:${fromT}-${toT}:${a.date}:${a.periodTo}`;
  const vc = await getVoiceContext(call.callControlId);
  if (!(a.confirmed && pendingFresh(vc?.pendingRecurring, key))) {
    await setVoiceContext(call.callControlId, { pendingRecurring: { key, at: new Date().toISOString() } });
    if (vc?.hangupNotBefore) await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
    return speak(res, false, VOICE_OPEN.recurringQuestion(match.name, days, fromSaid, toSaid, until, pv.excluded), { needs_confirmation: true, bookings: 0, skipped: pv.excluded });
  }

  const at = vc!.pendingRecurring!.at;
  const result = await runInOperation(call.operation, async () => {
    const r = await openSlots(match.structureId, spec, actorOf(call), { overwrite: false, idempotencyKey: `voice:${call.callControlId}:open-rec:${createHash("sha1").update(`${key}:${at}`).digest("hex").slice(0, 16)}` });
    await auditTool(call, "voice.tool.open_slots", "field", match.id, { date: a.date, from: a.from, to: a.to, weekdays, periodTo: a.periodTo, recurring: true, status: r.status, ...(r.status === "applied" ? { confirmed: true } : {}) });
    return r;
  });
  if (result.status === "rejected") {
    if (result.reason === "nothing_to_open") {
      await setVoiceContext(call.callControlId, { pendingRecurring: null });
      return speak(res, true, VOICE_OPEN.recurringNone, { nothing_to_open: true });
    }
    return speak(res, false, VOICE_OPEN.failed, { error: result.reason.toUpperCase() });
  }
  await setVoiceContext(call.callControlId, { pendingRecurring: null });
  await extendHangupGrace(call.callControlId);
  return speak(res, true, VOICE_OPEN.recurringDone(match.name, days, fromSaid, toSaid, until, result.preview.excluded), { duplicate: result.status === "duplicate" });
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

/* ───────────────────────── find-booking ───────────────────────── */

const MAX_LISTED = 5;

/** The booking is named only by field, day and time: never the code, the player's name or phone (Trello #101). */
async function findBookingTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  // whatever happens next, an old selection must not stay armed
  // e dopo find-booking l'avviso della chiamata non fa piu da ripiego (il gestore parla di un'altra prenotazione)
  await setVoiceContext(call.callControlId, { pendingBookingId: null, pendingBookingAt: null, findBookingUsedAt: new Date().toISOString() });
  const { date, from_time, field_name } = input;
  if (typeof date !== "string" || !(from_time == null || from_time === "" || (typeof from_time === "string" && HHMM.test(from_time))) || !(field_name == null || (typeof field_name === "string" && field_name.length <= 200))) return invalid(res);
  if (!intervalOf(date, "00:00", "23:59", "Europe/Rome")) return invalid(res);
  const fromT = typeof from_time === "string" && from_time ? pad(from_time) : null;
  if (call.recipientRole === "player") {
    return res.status(409).json({ ok: false, error: "NOT_A_GESTORE_CALL", message: "Questa chiamata non riguarda la struttura." });
  }
  if (call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }

  // all the fields of the caller's structures (an inactive field can still have a booking to play); the lists said aloud name the active ones only
  const fields = await db
    .select({ id: schema.fields.id, name: schema.fields.name, status: schema.fields.status, structureId: schema.fields.structureId, tz: schema.structures.timezone, structureName: schema.structures.name })
    .from(schema.fields)
    .innerJoin(schema.structures, eq(schema.structures.id, schema.fields.structureId))
    .where(inArray(schema.fields.structureId, call.structureIds))
    .orderBy(asc(schema.structures.name), asc(schema.fields.name));
  if (new Set(fields.map((f) => f.structureId)).size > 1) for (const f of fields) f.name = `${f.structureName} ${f.name}`;
  const activeNames = fields.filter((f) => f.status === "active").map((f) => f.name);

  const ask = (message: string, options?: string[]) => speak(res, false, message, { needs_clarification: true, ...(options ? { options } : {}) });
  if (fields.length === 0) return ask("Non ci sono campi attivi in questa struttura.");

  let chosen = fields;
  const named = typeof field_name === "string" && field_name.trim() !== "";
  if (named) {
    const hits = matchByName(fields, field_name as string);
    if (hits.length > 1) return ask(`Quale campo intendi? ${hits.map((f) => f.name).join(", ")}.`, hits.map((f) => f.name));
    if (hits.length === 0) return ask(`Non trovo quel campo. I campi sono: ${activeNames.join(", ")}.`, activeNames);
    chosen = hits;
  }

  const day = parseYMD(date);
  const next = addDays(day, 1);
  const dayName = (d: Date, tz: string) => new Intl.DateTimeFormat("it-IT", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(d);
  const dayLabel = dayName(new Date(Date.UTC(day.year, day.month - 1, day.day, 12)), "UTC");
  const Day = dayLabel.charAt(0).toUpperCase() + dayLabel.slice(1);
  const now = new Date();
  const dayStart = (tz: string) => localToUtc(day.year, day.month, day.day, 0, 0, tz);
  const dayEnd = (tz: string) => localToUtc(next.year, next.month, next.day, 0, 0, tz);
  const tzs = [...new Set(fields.map((f) => f.tz))];
  if (tzs.every((tz) => dayEnd(tz).getTime() <= now.getTime())) return ask("Posso cercare solo le prenotazioni ancora da giocare. Di che giorno parli?");

  const { ofDay, matches } = await runInOperation(call.operation, async () => {
    // started games are out (`startAt > now`); the rest is bounded to the asked day in every structure's timezone
    const lo = new Date(Math.min(...tzs.map((tz) => dayStart(tz).getTime())));
    const hi = new Date(Math.max(...tzs.map((tz) => dayEnd(tz).getTime())));
    const rows = await db
      .select({ id: schema.bookings.id, fieldId: schema.bookings.fieldId, startAt: schema.bookings.startAt, endAt: schema.bookings.endAt })
      .from(schema.bookings)
      .where(and(eq(schema.bookings.status, "BOOKED"), gt(schema.bookings.startAt, now), lt(schema.bookings.startAt, hi), gt(schema.bookings.endAt, lo), inArray(schema.bookings.fieldId, fields.map((f) => f.id))))
      .orderBy(asc(schema.bookings.startAt));
    const fieldOf = new Map(fields.map((f) => [f.id, f]));
    const withLabel = (b: (typeof rows)[number]) => {
      const f = fieldOf.get(b.fieldId)!;
      const range = `dalle ${spokenTime(b.startAt, f.tz)} alle ${spokenTime(b.endAt, f.tz, true)}`;
      // the booking's own day, in its timezone (a booking can start the evening before the asked day)
      return { ...b, tz: f.tz, fieldName: f.name, range, ownDay: dayName(b.startAt, f.tz), label: `${f.name} ${range}` };
    };
    // the bookings overlapping the local day [00:00, next 00:00) of their structure, over ALL the caller's fields
    const ofDay = rows
      .filter((b) => {
        const tz = fieldOf.get(b.fieldId)!.tz;
        return b.startAt.getTime() < dayEnd(tz).getTime() && b.endAt.getTime() > dayStart(tz).getTime();
      })
      .map(withLabel);
    const chosenIds = new Set(chosen.map((f) => f.id));
    const candidates = ofDay.filter((b) => chosenIds.has(b.fieldId));
    const matches = fromT
      ? candidates.filter((b) => {
          const t = parseHHMM(fromT);
          const at = localToUtc(day.year, day.month, day.day, t.hour, t.minute, b.tz).getTime();
          return b.startAt.getTime() <= at && at < b.endAt.getTime();
        })
      : candidates;
    // nothing of the answer goes in the audit: only what was asked and how many were found
    const one = named && chosen.length === 1 ? chosen[0]! : null;
    await auditTool(call, "voice.tool.find_booking", one ? "field" : "structure", one ? one.id : call.structureIds[0]!, {
      date,
      from: fromT,
      ...(one ? { fieldId: one.id } : {}),
      matches: matches.length,
    });
    return { ofDay, matches };
  });

  const select = (id: string) => setVoiceContext(call.callControlId, { pendingBookingId: id, pendingBookingAt: new Date().toISOString(), blockingAsks: 0 });
  const list = (xs: Array<{ label: string }>) => xs.map((b) => b.label).join(", ");
  if (matches.length === 1) {
    const m = matches[0]!;
    await select(m.id);
    return speak(res, true, `Ho trovato una prenotazione: ${m.fieldName}, ${m.ownDay} ${m.range}. È questa?`);
  }
  if (matches.length > 1) {
    if (matches.length > MAX_LISTED) return ask(`${Day} ci sono ${matches.length} prenotazioni. Dimmi il campo e l'orario.`);
    return ask(`${Day} ho più prenotazioni: ${list(matches)}. Quale intendi?`, matches.map((b) => b.label));
  }
  if (ofDay.length === 0) {
    return ask(`${Day} non trovo prenotazioni fatte con ${brand.serviceName}. Vuoi controllare un altro giorno?`);
  }
  // nothing matches the narrowed search: the day's bookings over all the fields are offered
  const filtro = fromT && named ? "con quel campo e quell'orario" : fromT ? "con quell'orario" : "su quel campo";
  if (ofDay.length > MAX_LISTED) return ask(`Non trovo una prenotazione ${filtro}. ${Day} ci sono ${ofDay.length} prenotazioni. Dimmi il campo e l'orario.`);
  if (ofDay.length === 1) {
    // the read-back names field, day and time in full: a yes to it selects that booking
    const o = ofDay[0]!;
    await select(o.id);
    return ask(`Non trovo una prenotazione ${filtro}. ${Day} c'è solo: ${o.label}. È questa?`, [o.label]);
  }
  return ask(`Non trovo una prenotazione ${filtro}. ${Day} ci sono: ${list(ofDay)}. Quale intendi?`, ofDay.map((b) => b.label));
}

/* ───────────────────────── answer-move-request ───────────────────────── */

/**
 * answer-move-request fuori dalla chiamata di spostamento (Trello #136): il gestore risponde a una richiesta del giocatore in attesa.
 * La richiesta è quella scelta con find-booking, o indicata con `date`/`from_time` (giorno e ora attuali della prenotazione), altrimenti l'unica
 * in attesa; accettare chiede prima conferma a voce (`confirmed: true` alla domanda). La chiamata prosegue.
 */
async function answerMoveOutsideCall(res: Response, call: ToolCall, input: Obj, answer: "accept" | "decline", confirmed = false) {
  const { date, from_time } = input;
  if (!(date == null || date === "" || (typeof date === "string" && !!intervalOf(date, "00:00", "23:59", "Europe/Rome"))) || !(from_time == null || from_time === "" || (typeof from_time === "string" && HHMM.test(from_time)))) return invalid(res);
  if (call.structureIds.length === 0) {
    return res.status(403).json({ ok: false, error: "STRUCTURE_NOT_RECOGNIZED", message: "Non riesco a collegare questa chiamata a una struttura." });
  }
  const pending = await pendingMoveRequestsForStructures(call.structureIds);
  if (pending.size === 0) return speak(res, false, VOICE_MOVE_ANSWER.none, { error: "NO_PENDING_REQUEST" });
  const rows = await db
    .select({ cr: schema.changeRequests, fieldName: schema.fields.name, tz: schema.structures.timezone })
    .from(schema.changeRequests)
    .innerJoin(schema.fields, eq(schema.fields.id, schema.changeRequests.fromFieldId))
    .innerJoin(schema.structures, eq(schema.structures.id, schema.changeRequests.structureId))
    .where(inArray(schema.changeRequests.id, [...pending.values()].map((p) => p.id)))
    .orderBy(asc(schema.changeRequests.fromStartAt));
  if (rows.length === 0) return speak(res, false, VOICE_MOVE_ANSWER.none, { error: "NO_PENDING_REQUEST" });
  const vc = await getVoiceContext(call.callControlId);
  const selectedBooking = vc?.pendingBookingId && freshWithin(vc.pendingBookingAt, SELECTION_TTL_MS) ? vc.pendingBookingId : null;
  const wantTime = typeof from_time === "string" && from_time ? pad(from_time) : null;
  const dayOfStart = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const timeOfStart = (d: Date, tz: string) => new Intl.DateTimeFormat("it-IT", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  let candidates = rows;
  let explicit = true;
  const hasDate = typeof date === "string" && !!date;
  if (selectedBooking && rows.some((r) => r.cr.bookingId === selectedBooking)) {
    candidates = rows.filter((r) => r.cr.bookingId === selectedBooking);
  } else if (selectedBooking && !hasDate) {
    // la prenotazione scelta non ha richieste: mai ripiegare su quelle di un'altra
    const others = rows.slice(0, 3).map((r) => `${spokenBooking({ fieldName: r.fieldName, startAt: r.cr.fromStartAt, endAt: r.cr.fromEndAt }, r.tz)}, nuovo orario ${formatSlot(r.cr.toStartAt, r.cr.toEndAt)}`);
    return speak(res, false, VOICE_MOVE_ANSWER.noneForSelected(others), { needs_clarification: true });
  } else if (hasDate) {
    candidates = rows.filter((r) => dayOfStart(r.cr.fromStartAt, r.tz) === date && (!wantTime || timeOfStart(r.cr.fromStartAt, r.tz) === wantTime));
    if (candidates.length === 0) return speak(res, false, VOICE_MOVE_ANSWER.none, { error: "NO_PENDING_REQUEST" });
  } else {
    explicit = false;
  }
  if (candidates.length > 1) {
    const items = candidates.map((r) => spokenBooking({ fieldName: r.fieldName, startAt: r.cr.fromStartAt, endAt: r.cr.fromEndAt }, r.tz));
    return speak(res, false, VOICE_MOVE_ANSWER.several(items), { needs_clarification: true });
  }
  const chosen = candidates[0]!;
  const cr = chosen.cr;
  const requestId = cr.id;
  const slot = formatSlot(cr.fromStartAt, cr.fromEndAt);
  const newSlot = formatSlot(cr.toStartAt, cr.toEndAt);

  if (answer === "accept" || !explicit) {
    const pa = vc?.pendingMoveAnswer;
    const ok = confirmed === true && !!pa && pa.requestId === requestId && freshWithin(pa.at, SELECTION_TTL_MS);
    if (!ok) {
      let newField: string | undefined;
      if (cr.toFieldId !== cr.fromFieldId) {
        const [tf] = await db.select({ name: schema.fields.name }).from(schema.fields).where(eq(schema.fields.id, cr.toFieldId)).limit(1);
        newField = tf?.name;
      }
      await setVoiceContext(call.callControlId, { pendingMoveAnswer: { requestId, at: new Date().toISOString() } });
      const ask = answer === "accept" ? VOICE_MOVE_ANSWER.confirm : VOICE_MOVE_ANSWER.confirmDecline;
      return speak(res, false, ask(`${chosen.fieldName}, ${slot}`, newSlot, newField), { needs_confirmation: true });
    }
  }

  const result = await runInOperation(call.operation, async () => {
    const r = await answerMoveRequest({
      requestId,
      answer,
      reason: typeof input.reason === "string" ? Array.from(input.reason.trim()).slice(0, MOVE_NOTE_MAX).join("") : undefined,
      actor: actorOf(call),
      idempotencyKey: `voice:${call.callControlId}:move:${requestId}`,
    });
    await auditTool(call, "voice.tool.answer_move_request", "booking", cr.bookingId, { requestId, answer, status: r.status, outsideMoveCall: true });
    return r;
  });
  let status: string = result.status;
  if (status === "duplicate") {
    const [now] = await db.select({ status: schema.changeRequests.status }).from(schema.changeRequests).where(eq(schema.changeRequests.id, requestId)).limit(1);
    status = now?.status === "accepted" ? "accepted" : now?.status === "declined" ? "declined" : "not_pending";
  }
  await setVoiceContext(call.callControlId, { pendingMoveAnswer: null, pendingBookingId: null, pendingBookingAt: null });
  await extendHangupGrace(call.callControlId);
  const duplicate = result.status === "duplicate";
  switch (status) {
    case "accepted":
      return speak(res, true, `Fatto: la prenotazione è spostata a ${newSlot} e il giocatore viene avvisato.`, { duplicate });
    case "declined":
      return speak(res, true, `Va bene, rifiuto lo spostamento: la prenotazione resta ${slot}.`, { duplicate });
    case "not_available":
      return speak(res, false, `Quell'orario non è più libero: la prenotazione resta ${slot}.`, { error: "NOT_AVAILABLE" });
    case "not_pending":
    case "expired":
      return speak(res, false, "Questa richiesta non è più in attesa.", { error: "NOT_PENDING" });
    default:
      return speak(res, false, "Non riesco a registrare la risposta.", { error: status.toUpperCase() });
  }
}

async function answerMoveRequestTool(req: Request, res: Response) {
  const ctx = await begin(req, res);
  if (!ctx) return;
  const { call, input } = ctx;
  const { answer, reason } = input;
  // `confirmed` arriva anche come testo («true»/«false»), come `blocking`
  const rawConfirmed = input.confirmed;
  const confirmed: boolean | undefined = typeof rawConfirmed === "boolean" ? rawConfirmed : rawConfirmed === "true" ? true : rawConfirmed === "false" ? false : undefined;
  if ((answer !== "accept" && answer !== "decline") || (reason != null && typeof reason !== "string") || (rawConfirmed != null && confirmed === undefined)) return invalid(res);
  // fuori dalla chiamata di spostamento (in ingresso o in un'altra chiamata al gestore): la richiesta in attesa si risolve dalla struttura (Trello #136)
  if ((call.kind !== "move.fallback_call" || !call.requestId || !call.recipientRole) && isGestoreCall(call)) {
    return answerMoveOutsideCall(res, call, input, answer, confirmed);
  }
  // la chiamata di ripiego di una richiesta di spostamento: la richiesta e chi risponde vengono dall'outbox, mai dall'input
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

  // Trello #111: il rifiuto di una proposta del gestore che annulla la prenotazione vuole il «sì» del giocatore alla domanda, `confirmed: true`
  if (answer === "decline" && confirmed !== true && cr.status === "pending" && cr.requestedBy === "gestore" && cr.onDecline === "cancel") {
    await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
    return speak(res, false, "Se rifiuti, la prenotazione viene annullata. Confermi?", { needs_confirmation: true });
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
    await auditTool(call, "voice.tool.answer_move_request", "booking", cr.bookingId, { requestId, answer, status: r.status, ...(r.cancelled ? { cancelled: true } : {}) });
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
    case "declined": {
      // il rifiuto ha annullato la prenotazione (proposta del gestore con `cancel`); sulla ripetizione lo dice la prenotazione
      let cancelled = result.cancelled === true;
      if (!cancelled && duplicate && cr.requestedBy === "gestore" && cr.onDecline === "cancel") {
        const [bk] = await db.select({ status: schema.bookings.status }).from(schema.bookings).where(eq(schema.bookings.id, cr.bookingId)).limit(1);
        cancelled = bk?.status === "CANCELLED";
      }
      if (cancelled) return speak(res, true, `Ok, la prenotazione di ${slot} è annullata.`, { duplicate, cancelled: true });
      return speak(res, true, `Va bene, la prenotazione resta ${slot}.`, { duplicate });
    }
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
  router.post("/tools/open-slots", raw, wrap(openSlotsTool));
  router.post("/tools/get-calendar", raw, wrap(getCalendarTool));
  router.post("/tools/find-booking", raw, wrap(findBookingTool));
  router.post("/tools/answer-move-request", raw, wrap(answerMoveRequestTool));
  // Trello #136: release-events, structure-notice, request-move, answer-pending-check
  registerGestoreTools(
    router,
    {
      begin,
      speak,
      invalid,
      actorOf,
      auditTool,
      resolveWriteField,
      freshWithin,
      ttlMs: SELECTION_TTL_MS,
      selectedBookingOf: (vc) => (vc?.pendingBookingId && freshWithin(vc.pendingBookingAt, SELECTION_TTL_MS) ? vc.pendingBookingId : null),
    },
    raw,
    wrap,
  );
}
