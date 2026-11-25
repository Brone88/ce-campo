/**
 * Voce Telnyx.
 *  - POST /webhooks/telnyx/voice/inbound: eventi Call Control di ENTRAMBE le direzioni (stesso URL della Voice App).
 *    incoming + call.initiated: gate whitelist -> answer con assistente / reject.
 *    call.answered di una chiamata nostra (outboxId nel client_state): avvia l'assistente (ai_assistant_start).
 *    call.hangup: durata connessa -> usage + domainCommands.recordCallOutcome.
 *  - POST /webhooks/telnyx/assistant/init: variabili dinamiche del Telnyx AI Assistant (brand da env).
 *  - POST /webhooks/telnyx/assistant/tools/record-structure-response: risposta della struttura -> answerCheck.
 */
import express, { Router } from "express";
import { and, eq, isNotNull } from "drizzle-orm";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";
import { claimEvent } from "../../channels/events";
import { bookingNoticeFor } from "../../channels/booking-notice";
import { requestBookingNotice } from "../../domain/arbitration";
import { ensureOperationFor } from "../../channels/call-ops";
import { normalizePhone } from "../../channels/phone";
import { bearerMatches } from "../../channels/secrets";
import { verifyTelnyxRequest } from "../../channels/telnyx-signature";
import { HANGUP_GRACE_MS, maxCallMs, scheduleHangup } from "../../channels/voice-hangup";
import { identifyGestoreCaller } from "../../channels/voice-identity";
import { clearActiveCall, getCallToken, isChatConversation, getVoiceContext, markActiveCall, setVoiceContext, storeCallResult } from "../../channels/voice-context";
import { domainCommands } from "../../domain/commands";
import { checkPoolOf, matchByName, registerAssistantTools, resolveNamedField } from "./telnyx-tools";
import { prepareAssistantVariables } from "../../channels/voice-variables";
import { chatAssistantInit } from "../../channels/chat-assistant";
export { prepareAssistantVariables };
import { runInOperation } from "../../metering";
import { endVoiceSession, ensureVoiceSession, markVoiceBlocked, openOutboundSession, scheduleVoiceCounts } from "../../agent/sessions";
import { answerCallWithAssistant, hangupCall, recordCallHangup, rejectCall, startAssistant, decodeClientState } from "../../metering/providers/telnyx";
import { ProviderError } from "../../metering/providers/errors";

export const telnyxVoiceRouter: Router = Router();
export const telnyxAssistantRouter: Router = Router();

/* ───────────────────────── Whitelist (chiamate in ingresso) ───────────────────────── */

export function envWhitelist(): Set<string> {
  return new Set((env.TELNYX_INBOUND_WHITELIST ?? "").split(",").map((s) => normalizePhone(s)).filter((x): x is string => !!x));
}

/** Contatti struttura: telefono di contatto della struttura e telefono verificato dei gestori. */
export async function isKnownStructureContact(phone: string): Promise<boolean> {
  const [s] = await db.select({ id: schema.structures.id }).from(schema.structures).where(eq(schema.structures.contactPhoneE164, phone)).limit(1);
  if (s) return true;
  const [u] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.phoneE164, phone), eq(schema.users.role, "gestore"), isNotNull(schema.users.phoneVerifiedAt)))
    .limit(1);
  return !!u;
}

export async function isAuthorizedCaller(caller: string | null): Promise<boolean> {
  if (!caller) return false;
  if (envWhitelist().has(caller)) return true;
  return isKnownStructureContact(caller);
}

/* ───────────────────────── Eventi di chiamata ───────────────────────── */

type CallPayload = {
  call_control_id?: string;
  call_session_id?: string;
  connection_id?: string;
  direction?: string;
  from?: string;
  to?: string;
  client_state?: string;
  start_time?: string;
  end_time?: string;
  hangup_cause?: string;
};

export async function onInitiated(p: CallPayload): Promise<void> {
  const callId = p.call_control_id!;
  if (p.direction !== "incoming") {
    // chiamata in uscita: la gestiamo noi; qui si completa solo la sessione (creata alla composizione) con l'id di sessione Telnyx
    const outboxId = outboxIdOfCall(p);
    if (outboxId) await openOutboundSession(callId, outboxId, p.call_session_id).catch((e) => console.error("[voice] outbound session failed:", (e as Error).message));
    return;
  }
  if (p.connection_id !== env.TELNYX_VOICE_APP_ID) {
    console.warn("[voice] ignored call for another connection");
    return;
  }
  const caller = normalizePhone(p.from);
  const destination = normalizePhone(p.to);
  const authorized =
    !!env.TELNYX_API_KEY && !!env.TELNYX_ASSISTANT_ID && !!caller && !!destination && destination === normalizePhone(env.TELNYX_INBOUND_NUMBER) && (await isAuthorizedCaller(caller));
  console.log("[voice] inbound", { authorized, callerLast4: caller?.slice(-4) ?? "UNKNOWN" });
  const op = await ensureOperationFor({ channel: "voice", actorRole: "gestore" });
  const who = authorized && caller ? await identifyGestoreCaller(caller) : { userId: null, structureIds: [] };
  // sessione vocale (docs/07, #72): solo le chiamate che rispondiamo (una rifiutata non costa e non e' una sessione)
  if (authorized) {
    await ensureVoiceSession({ callControlId: callId, telnyxSessionId: p.call_session_id, direction: "inbound", userId: who.userId, role: "gestore", structureId: who.structureIds[0] ?? null }).catch((e) =>
      console.error("[voice] session create failed:", (e as Error).message),
    );
  }
  await setVoiceContext(callId, { direction: "incoming", operationId: op.operationId, operationType: op.type, gestoreUserId: who.userId, structureIds: who.structureIds, peerPhone: authorized && caller ? caller : undefined });
  if (authorized && caller) {
    await markActiveCall(caller, callId);
    // variabili pronte prima di rispondere: /init diventa una sola lettura, ben dentro i 1500 ms
    await prepareAssistantVariables(callId).catch((e) => console.error("[voice] prepareAssistantVariables (inbound) failed:", (e as Error).message));
  }
  try {
    await runInOperation(op, () => (authorized ? answerCallWithAssistant(callId) : rejectCall(callId)));
  } catch (e) {
    // l'assistente non e' partito: la chiamata non e' stata risposta da noi
    if (authorized) await markVoiceBlocked(callId, "voice_start_failed").catch(() => undefined);
    throw e;
  }
}

/**
 * Telnyx manda `direction` solo su call.initiated: su call.answered e call.hangup manca. Le chiamate in uscita
 * le facciamo solo noi e portano sempre `outboxId` nel client_state, che Telnyx ripete su ogni evento.
 */
export function outboxIdOfCall(p: Pick<CallPayload, "client_state">): string | undefined {
  const id = decodeClientState(p.client_state)?.outboxId;
  return id ? String(id) : undefined;
}

/** Tipo di notifica della chiamata in uscita (`check.fallback_call`, `booking.notice`) dal client_state. */
function kindOfCall(p: Pick<CallPayload, "client_state">): string | undefined {
  const kind = decodeClientState(p.client_state)?.kind;
  return kind ? String(kind) : undefined;
}

export async function onAnswered(p: CallPayload): Promise<void> {
  const t0 = Date.now();
  const callId = p.call_control_id!;
  const ctx = await getVoiceContext(callId);
  const outboxId = outboxIdOfCall(p) ?? ctx?.outboxId;
  await setVoiceContext(callId, { answeredAt: new Date().toISOString(), direction: outboxId ? "outgoing" : "incoming" });
  if (!outboxId) return;
  // durata massima per modalità (copre anche l'avviso «tutto ok», che non chiama tool): pianificata subito, in
  // parallelo all'avvio, così vale anche se l'avvio fallisce
  const maxDuration = scheduleHangup(callId, "max_duration", maxCallMs(ctx?.variables?.call_mode, ctx?.kind ?? kindOfCall(p)), ctx?.peerPhone);
  const op = await ensureOperationFor({ outboxId, channel: "voice", actorRole: "system" });
  /** Chiusura nostra: l'esito resta «senza risposta», così la verifica può ripartire. */
  const abort = async (why: string, e: unknown) => {
    console.error(`[voice] ${why}, hanging up:`, (e as Error).message);
    await setVoiceContext(callId, { startFailed: true }).catch(() => undefined);
    await markVoiceBlocked(callId, "voice_start_failed").catch(() => undefined);
    await runInOperation(op, () => hangupCall(callId)).catch((err) => console.error("[voice] hangup after failed start:", (err as Error).message));
  };
  try {
    // variabili preparate dal dispatcher mentre squillava: qui di norma è una sola lettura
    let variables: Record<string, string>;
    try {
      variables = await prepareAssistantVariables(callId, outboxId);
    } catch (e) {
      // senza i dati della chiamata l'assistente partirebbe coi default («Come posso aiutarti?»): meglio chiudere
      return await abort("outbound call without variables", e);
    }
    try {
      await runInOperation(op, () => startAssistant(callId, variables));
    } catch (e) {
      // errore transitorio: si ripete uguale; comando rifiutato: si riprova senza variabili (le prende /init)
      const transient = e instanceof ProviderError && e.retryable;
      console.error(`[voice] ai_assistant_start failed (${transient ? "transient" : "rejected"}), retrying:`, (e as Error).message);
      try {
        await runInOperation(op, () => startAssistant(callId, transient ? variables : undefined));
      } catch (e2) {
        return await abort("ai_assistant_start failed twice", e2);
      }
    }
    console.log("[voice] assistant started", { ms: Date.now() - t0 });
  } finally {
    await maxDuration;
  }
}

export async function onHangup(p: CallPayload): Promise<void> {
  const callId = p.call_control_id!;
  const ctx = await getVoiceContext(callId);
  const outboxId = ctx?.outboxId ?? outboxIdOfCall(p);
  const end = p.end_time ? Date.parse(p.end_time) : Date.now();
  const answeredAt = ctx?.answeredAt ? Date.parse(ctx.answeredAt) : NaN;
  const seconds = Number.isFinite(answeredAt) && Number.isFinite(end) ? Math.max(0, Math.round((end - answeredAt) / 1000)) : 0;
  const direction = outboxId ? "outbound" : "inbound";
  // Senza contesto: l'altro capo e' `to` se l'abbiamo chiamato noi, `from` altrimenti. clearActiveCall tocca solo la riga di questa chiamata.
  const peer = ctx?.peerPhone ?? normalizePhone(outboxId ? p.to : p.from);
  if (peer) await clearActiveCall(peer, callId).catch((e) => console.error("[voice] clearActiveCall failed:", (e as Error).message));
  await setVoiceContext(callId, { endedAt: new Date(end).toISOString() }).catch((e) => console.error("[voice] endedAt failed:", (e as Error).message));

  // sessione: chiusa con la durata di conversazione; i messaggi si contano dalla trascrizione di Telnyx, dopo la risposta al webhook
  try {
    if (await endVoiceSession(callId, { talkSeconds: seconds, endedAt: new Date(end), telnyxSessionId: p.call_session_id })) {
      if (seconds > 0) scheduleVoiceCounts(callId);
    }
  } catch (e) {
    console.error("[voice] session close failed:", (e as Error).message);
  }

  const op = await ensureOperationFor({ outboxId, channel: "voice", actorRole: outboxId ? "system" : "gestore" });
  // la sessione si chiude comunque: un errore dei consumi non deve lasciarla aperta
  try {
    await runInOperation(op, () => recordCallHangup(callId, seconds, direction, p.call_session_id));
  } catch (e) {
    console.error("[voice] recordCallHangup failed:", (e as Error).message);
  }
  if (outboxId) {
    try {
      // chiusa da noi perché l'assistente non è partito: per il dominio è una chiamata senza risposta (si riprova)
      const answered = seconds > 0 && !ctx?.startFailed;
      await domainCommands.recordCallOutcome({ outboxId, outcome: answered ? "answered" : "no_answer", providerRef: callId });
    } catch (e) {
      console.error("[voice] recordCallOutcome failed:", (e as Error).message);
    }
  }
}

telnyxVoiceRouter.post("/inbound", express.raw({ type: "application/json", limit: "64kb" }), (req, res) => {
  if (!verifyTelnyxRequest(req)) return res.sendStatus(403);
  let event: { data?: { id?: string; event_type?: string; payload?: CallPayload } };
  try {
    event = JSON.parse((req.body as Buffer).toString("utf8"));
  } catch {
    return res.sendStatus(400);
  }
  const type = event.data?.event_type;
  const payload = event.data?.payload;
  res.sendStatus(200);
  if (!payload?.call_control_id || !type) return;
  const handler = type === "call.initiated" ? onInitiated : type === "call.answered" ? onAnswered : type === "call.hangup" ? onHangup : null;
  if (!handler) return;
  void (async () => {
    // Dedupe per id evento, oppure per (tipo, chiamata) se manca.
    if (!(await claimEvent("telnyx-voice", event.data?.id ?? `${type}:${payload.call_control_id}`, type))) return;
    await handler(payload);
  })().catch((e) => console.error(`[voice] ${type} failed:`, (e as Error).message));
});

/* ───────────────────────── Assistente: init + tool ───────────────────────── */

type InitPayload = { assistant_id?: string; telnyx_conversation_channel?: string; call_control_id?: string; telnyx_end_user_target?: string };

/** Una riga per richiesta a /init: canale, assistente, presenza di call_control_id, esito e SOLO i nomi dei campi del payload. */
function logInit(p: InitPayload | undefined, status: number): void {
  console.log("[assistant] init request", {
    channel: p?.telnyx_conversation_channel ?? null,
    assistantId: p?.assistant_id ?? null,
    hasCallControlId: !!p?.call_control_id,
    endUserLast4: p?.telnyx_end_user_target ? String(p.telnyx_end_user_target).slice(-4) : null,
    status,
    keys: p ? Object.keys(p) : [],
  });
}

telnyxAssistantRouter.post("/init", express.raw({ type: "application/json", limit: "64kb" }), async (req, res) => {
  if (!env.TELNYX_PUBLIC_KEY || !env.TELNYX_ASSISTANT_ID) return res.sendStatus(503);
  if (!verifyTelnyxRequest(req)) return res.sendStatus(403);
  let event: { data?: { event_type?: string; payload?: InitPayload } };
  try {
    event = JSON.parse((req.body as Buffer).toString("utf8"));
  } catch {
    return res.sendStatus(400);
  }
  if (event.data?.event_type !== "assistant.initialization") return res.sendStatus(400);
  const p = event.data.payload;
  const done = (status: number) => logInit(p, status);
  // spike WhatsApp (Trello #93 fase 3): solo con l'assistente di prova configurato
  if (env.TELNYX_SPIKE_ASSISTANT_ID && p?.telnyx_conversation_channel === "whatsapp_chat" && p.assistant_id === env.TELNYX_SPIKE_ASSISTANT_ID) {
    const target = normalizePhone(p.telnyx_end_user_target);
    if (!target) {
      done(400);
      return res.sendStatus(400);
    }
    try {
      const t0 = Date.now();
      const body = await chatAssistantInit(p.assistant_id, target);
      console.log(`[assistant] chat init ms=${Date.now() - t0}`);
      done(200);
      return res.json(body);
    } catch (e) {
      console.error("[assistant] chat init failed:", (e as Error).name); // il messaggio di drizzle contiene i parametri (numero)
      done(500);
      return res.sendStatus(500);
    }
  }
  if (p?.assistant_id !== env.TELNYX_ASSISTANT_ID || p.telnyx_conversation_channel !== "phone_call" || !p.call_control_id) {
    done(403);
    return res.sendStatus(403);
  }
  const t0 = Date.now();
  try {
    const dynamic_variables = await prepareAssistantVariables(p.call_control_id);
    console.log("[assistant] init", { ms: Date.now() - t0 });
    done(200);
    return res.json({ dynamic_variables });
  } catch (e) {
    console.error("[assistant] init failed:", (e as Error).message);
    done(500);
    return res.sendStatus(500);
  }
});

registerAssistantTools(telnyxAssistantRouter);

const AVAILABILITY = ["available", "unavailable", "unknown"] as const;

const clarifyField = (res: express.Response, options: string[]) =>
  res.json({ ok: false, needs_clarification: true, message: `Quale campo è libero? ${options.join(", ")}.`, options });

telnyxAssistantRouter.post("/tools/record-structure-response", express.raw({ type: "application/json", limit: "64kb" }), async (req, res) => {
  if (!bearerMatches(req.get("authorization"), env.TELNYX_TOOLS_SECRET)) return res.sendStatus(401);
  const token = req.get("x-call-token");
  if (!token) return res.sendStatus(400);
  const call = await getCallToken(token);
  if (!call) return res.status(404).json({ ok: false, error: "CALL_NOT_FOUND" });
  // chat WhatsApp (spike): nessuna verifica di disponibilita' da registrare, e il token non e' di una chiamata
  if (isChatConversation(call.callControlId)) return res.status(409).json({ ok: false, error: "NOT_A_CHECK_CALL", message: "Questa conversazione non riguarda una verifica di disponibilità." });
  let input: Record<string, unknown>;
  try {
    input = JSON.parse((req.body as Buffer).toString("utf8")) ?? {};
  } catch {
    return res.status(400).json({ ok: false, error: "INVALID_JSON" });
  }
  const { availability, price_eur, alternative, notes, field_name } = input;
  const valid =
    (field_name == null || (typeof field_name === "string" && field_name.length <= 200)) &&
    AVAILABILITY.includes(availability as (typeof AVAILABILITY)[number]) &&
    (price_eur == null || (typeof price_eur === "number" && Number.isFinite(price_eur) && price_eur >= 0 && price_eur <= 1000)) &&
    (alternative == null || (typeof alternative === "string" && alternative.length <= 500)) &&
    (notes == null || (typeof notes === "string" && notes.length <= 1000));
  if (!valid) return res.status(422).json({ ok: false, error: "INVALID_PARAMETERS" });
  // la chiamata di una richiesta di spostamento non e' una verifica: nulla da registrare (il tool giusto e' answer-move-request)
  if (call.outboxId) {
    const [o] = await db.select({ kind: schema.notificationsOutbox.kind }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, call.outboxId)).limit(1);
    if (o?.kind === "move.fallback_call") return res.status(409).json({ ok: false, error: "NOT_A_CHECK_CALL", message: "Questa chiamata non riguarda una verifica di disponibilità." });
  }

  if (call.result) {
    // a repeated call is absorbed; a different answer (or another field) after the result is recorded cannot change it
    const recorded = call.result as { availability?: string; fieldName?: string; bookedMessage?: string };
    const sameField =
      !(typeof field_name === "string" && field_name.trim() && recorded.fieldName) || matchByName([{ name: recorded.fieldName }], field_name).length === 1;
    if ((recorded.availability !== undefined && recorded.availability !== availability) || !sameField) {
      return res.json({ ok: false, message: "La risposta è già registrata: per cambiarla usa l'app." });
    }
    // a replay (the first answer may have been lost) gets the booking sentence again
    return res.json({ ok: true, duplicate: true, message: recorded.bookedMessage ?? "Risultato già registrato" });
  }

  let recordedField: string | undefined;
  // the «sì» booked the slot and no notice call follows: the answer to the call says so
  let bookedMessage: string | undefined;
  // Chiamata di verifica: la risposta passa dallo stesso servizio di dominio delle API.
  if (call.outboxId && availability !== "unknown") {
    try {
      const [row] = await db.select({ payload: schema.notificationsOutbox.payload }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, call.outboxId)).limit(1);
      const checkId = (row?.payload as { checkId?: string } | null)?.checkId;
      if (checkId) {
        // a «sì» on a structure with several wanted fields of the format needs the field: resolved here, BEFORE
        // answerCheck. An unclear name still records the bare yes (the check waits for the field), then asks again
        // WITHOUT storing the call result, so the retry with the name is not blocked
        let fieldId: string | undefined;
        let clarify: string[] | undefined;
        if (availability === "available") {
          const open = await checkPoolOf(checkId);
          if (open) {
            const r = await resolveNamedField(open.check.structureId, open.pool, typeof field_name === "string" ? field_name : undefined);
            if (r.hit) recordedField = r.hit.name;
            if (open.pool.length >= 2) {
              // a real field nobody asked about: ask again BEFORE anything is recorded
              if (r.outsider) return clarifyField(res, open.pool.map((p) => p.name));
              if (r.hit) fieldId = r.hit.fieldId;
              else clarify = open.pool.map((p) => p.name);
            } else if (open.pool.length === 1) {
              // nothing is recorded as free for a wanted field the gestore did not name
              if (r.named.length > 0 && !r.hit) return clarifyField(res, [open.pool[0]!.name]);
              recordedField = open.pool[0]!.name;
              if (open.check.yesAt) fieldId = open.pool[0]!.fieldId;
            }
          }
        }
        const op = await ensureOperationFor({ outboxId: call.outboxId, channel: "voice", actorRole: "system" });
        const result = await runInOperation(op, () =>
          domainCommands.answerCheck({
            checkId,
            answer: availability === "available" ? "yes" : "no",
            ...(fieldId ? { fieldId } : {}),
            actor: { userId: null, role: "system", channel: "voice" },
            // a retraction after a bare «sì» in the same call is a different command than the «sì»
            idempotencyKey: availability === "available" ? `voice:${call.callControlId}` : `voice:${call.callControlId}:no`,
          }),
        );
        // the yes waits for the field (also if the pool changed since the lookup): ask again with the choices
        if (result.needsField) return clarifyField(res, clarify ?? result.needsField.choices.map((c) => c.name));
        // expired, answered elsewhere or nobody left to choose among: never claim the answer was recorded
        if (result.status === "stale" || result.status === "rejected") return res.json({ ok: false, message: "Verifica non più attiva." });
        if (result.booked) {
          // the booking is already committed: a failure here must not turn the call into an error; the regular notice goes out instead
          try {
            bookedMessage = (await bookingNoticeFor(result.booked.bookingId))?.voiceMessage;
            if (!bookedMessage) throw new Error("booking not found");
          } catch (e) {
            console.error("[assistant] booked message failed, queueing the notice:", (e as Error).message);
            await requestBookingNotice(result.booked.bookingId, "reply_failed").catch((e2) => console.error("[assistant] notice fallback failed:", (e2 as Error).message));
          }
        }
      }
    } catch (e) {
      console.error("[assistant] answerCheck failed:", (e as Error).message);
      return res.status(500).json({ ok: false, error: "COMMAND_FAILED" });
    }
  }
  // The result is stored only after the command succeeded: a failed attempt can be retried, a replay
  // is absorbed by answerCheck's own idempotency key.
  const stored = await storeCallResult(token, { availability, price_eur: price_eur ?? null, alternative: alternative ?? "", notes: notes ?? "", ...(recordedField ? { fieldName: recordedField } : {}), ...(bookedMessage ? { bookedMessage } : {}), recordedAt: new Date().toISOString() });
  if (!stored) return res.json({ ok: true, duplicate: true, message: bookedMessage ?? "Risultato già registrato" });
  // esito definitivo registrato: se l'assistente non riaggancia da solo, lo fa il job dopo il saluto
  // solo chiamate in uscita: una chiamata in ingresso non va mai chiusa da noi per un tool usato per sbaglio
  if (call.outboxId) await scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
  return res.json({ ok: true, message: bookedMessage ?? "Risposta registrata. Nessuna prenotazione confermata." });
});
