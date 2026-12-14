/**
 * Voce Telnyx.
 *  - POST /webhooks/telnyx/voice/inbound: eventi Call Control di ENTRAMBE le direzioni (stesso URL della Voice App).
 *    incoming + call.initiated: gate whitelist -> answer con assistente / reject.
 *    call.answered di una chiamata nostra (outboxId nel client_state): avvia l'assistente (ai_assistant_start).
 *    Manutenzione dei gestori (Trello #130): il chiamante autorizzato trova la chiamata risposta senza assistente ne' agente;
 *    a `call.answered` si dice il testo fisso (speak) e a `call.speak.ended` si chiude.
 *    call.hangup: durata connessa -> usage + domainCommands.recordCallOutcome.
 *    Motore `elevenlabs` (VOICE_ENGINE, Trello #98): al posto dell'assistente Telnyx la chiamata viene trasferita via SIP
 *    all'agente ElevenLabs. La gamba B del trasferimento (client_state `bridgeOf`) manda gli stessi eventi: qui non passano
 *    da onInitiated/onAnswered/onHangup, solo da `onBridgeLegEvent`.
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
import { ensureOperationFor, operationOfCall } from "../../channels/call-ops";
import { normalizePhone } from "../../channels/phone";
import { bearerMatches } from "../../channels/secrets";
import { verifyTelnyxRequest } from "../../channels/telnyx-signature";
import { CONFIRM_GRACE_MS, extendHangupGrace, HANGUP_GRACE_MS, maxCallMs, scheduleHangup } from "../../channels/voice-hangup";
import { flagOf, pendingOverwriteFor, VOICE_OVERWRITE } from "../../channels/voice-overwrite";
import { identifyGestoreCaller } from "../../channels/voice-identity";
import { clearActiveCall, getCallToken, getVoiceContext, markActiveCall, setVoiceContext, storeCallResult, updateCallResult } from "../../channels/voice-context";
import { maintenanceCopy, planCopy } from "../../agent/copy";
import { gestoreServiceExpired } from "../../domain/plans";
import { domainCommands } from "../../domain/commands";
import { isMaintenance } from "../../domain/maintenance";
import { checkPoolOf, HHMM, intervalOf, matchByName, pad, registerAssistantTools, resolveNamedField } from "./telnyx-tools";
import { previewCheckNo } from "../../domain/answer";
import { freeIsFull, recordCheckAlternative, resolveFreeInterval, type AlternativeResult } from "../../domain/checkAlternative";
import { liveCandidates } from "../../domain/slots";
import { prepareAssistantVariables } from "../../channels/voice-variables";
import { formatLabel } from "../../channels/templates";
export { prepareAssistantVariables };
import { runInOperation, type OperationContext } from "../../metering";
import { endVoiceSession, ensureVoiceSession, markVoiceBlocked, openOutboundSession, scheduleVoiceCounts, voiceSessionIdOf } from "../../agent/sessions";
import { answerCall, answerCallWithAssistant, hangupCall, recordBridgeLegHangup, recordCallHangup, rejectCall, speakText, startAssistant, transferToAgent, decodeClientState } from "../../metering/providers/telnyx";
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
  const elevenlabs = env.VOICE_ENGINE === "elevenlabs";
  const authorized =
    !!env.TELNYX_API_KEY && !!(elevenlabs ? env.ELEVENLABS_SIP_URI : env.TELNYX_ASSISTANT_ID) && !!caller && !!destination && destination === normalizePhone(env.TELNYX_INBOUND_NUMBER) && (await isAuthorizedCaller(caller));
  console.log("[voice] inbound", { authorized, callerLast4: caller?.slice(-4) ?? "UNKNOWN" });
  const op = await ensureOperationFor({ channel: "voice", actorRole: "gestore" });
  const who = authorized && caller ? await identifyGestoreCaller(caller) : { userId: null, structureIds: [] };
  const inMaintenance = authorized && isMaintenance("gestore");
  // servizio del gestore scaduto (Trello #115): stesso percorso del testo fisso, con il suo messaggio
  const expired = authorized && !inMaintenance && !!who.userId && (await gestoreServiceExpired(who.userId));
  const maintenance = inMaintenance || expired;
  // sessione vocale (docs/07, #72): solo le chiamate che rispondiamo (una rifiutata non costa e non e' una sessione)
  if (authorized) {
    await ensureVoiceSession({ callControlId: callId, telnyxSessionId: p.call_session_id, direction: "inbound", userId: who.userId, role: "gestore", structureId: who.structureIds[0] ?? null }).catch((e) =>
      console.error("[voice] session create failed:", (e as Error).message),
    );
  }
  await setVoiceContext(callId, { direction: "incoming", operationId: op.operationId, operationType: op.type, gestoreUserId: who.userId, structureIds: who.structureIds, peerPhone: authorized && caller ? caller : undefined, ...(inMaintenance ? { maintenance: true } : {}), ...(expired ? { expired: true } : {}) });
  let variables: Record<string, string> | undefined;
  if (authorized && caller && !maintenance) {
    await markActiveCall(caller, callId);
    // variabili pronte prima di rispondere: /init diventa una sola lettura, ben dentro i 1500 ms
    variables = await prepareAssistantVariables(callId).catch((e) => {
      console.error("[voice] prepareAssistantVariables (inbound) failed:", (e as Error).message);
      return undefined;
    });
  }
  let answered = false;
  try {
    await runInOperation(op, async () => {
      if (!authorized) return rejectCall(callId);
      if (maintenance) {
        // niente assistente, agente ne' variabili: si risponde e da onAnswered si dice il testo fisso
        await answerCall(callId);
        answered = true;
        return;
      }
      if (!elevenlabs) return answerCallWithAssistant(callId);
      // motore elevenlabs: senza token non c'e' modo di legare la chiamata al suo contesto (mai l'agente con i default)
      if (!variables?.call_token) throw new Error("inbound call without call token");
      // solo la risposta: il trasferimento parte da onAnswered, quando Telnyx conferma che la chiamata e' risposta
      await answerCall(callId);
      answered = true;
    });
  } catch (e) {
    // l'assistente non e' partito: la chiamata non e' stata risposta da noi
    if (authorized) await markVoiceBlocked(callId, "voice_start_failed").catch(() => undefined);
    if (authorized && (elevenlabs || maintenance)) {
      await runInOperation(op, () => (answered ? hangupCall(callId) : rejectCall(callId))).catch((err) => console.error("[voice] close after failed answer:", (err as Error).message));
    }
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

/**
 * Trasferimento SIP all'agente ElevenLabs con un nuovo tentativo se l'errore e' transitorio. Ritorna l'errore che ha
 * fatto fallire il trasferimento (rifiuto, oppure due errori transitori di fila), null se e' partito.
 */
async function transferWithRetry(op: OperationContext, callId: string, callToken: string, from: string | undefined): Promise<{ why: string; error: unknown } | null> {
  const transfer = () => transferToAgent(callId, { callToken, from, bridgeOf: callId });
  try {
    await runInOperation(op, transfer);
    return null;
  } catch (e) {
    if (!(e instanceof ProviderError && e.retryable)) return { why: "SIP transfer rejected", error: e };
    console.error("[voice] SIP transfer failed (transient), retrying:", (e as Error).message);
    try {
      await runInOperation(op, transfer);
      return null;
    } catch (e2) {
      return { why: "SIP transfer failed twice", error: e2 };
    }
  }
}

export async function onAnswered(p: CallPayload): Promise<void> {
  const t0 = Date.now();
  const callId = p.call_control_id!;
  const ctx = await getVoiceContext(callId);
  const outboxId = outboxIdOfCall(p) ?? ctx?.outboxId;
  await setVoiceContext(callId, { answeredAt: new Date().toISOString(), direction: outboxId ? "outgoing" : "incoming" });
  if (!outboxId && (ctx?.maintenance || ctx?.expired)) {
    // manutenzione dei gestori: testo fisso, poi `call.speak.ended` chiude. Se il comando fallisce si chiude subito
    const op: OperationContext = ctx.operationId && ctx.operationType ? { operationId: ctx.operationId, type: ctx.operationType as OperationContext["type"] } : await ensureOperationFor({ channel: "voice", actorRole: "gestore" });
    try {
      await runInOperation(op, () => speakText(callId, ctx.maintenance ? maintenanceCopy().voice : planCopy().gestoreExpiredVoice));
    } catch (e) {
      console.error("[voice] maintenance speak failed, hanging up:", (e as Error).message);
      await runInOperation(op, () => hangupCall(callId)).catch((err) => console.error("[voice] hangup after failed speak:", (err as Error).message));
    }
    return;
  }
  if (!outboxId) {
    // chiamata in ingresso, motore elevenlabs: risposta confermata, ora il trasferimento all'agente
    const token = ctx?.assistantVariables?.call_token;
    if (env.VOICE_ENGINE !== "elevenlabs" || ctx?.direction !== "incoming" || !token) return;
    const op: OperationContext = ctx.operationId && ctx.operationType ? { operationId: ctx.operationId, type: ctx.operationType as OperationContext["type"] } : await ensureOperationFor({ channel: "voice", actorRole: "gestore" });
    const failure = await transferWithRetry(op, callId, token, ctx.peerPhone);
    if (failure) {
      // nessun esito di dominio: la chiamata e' del gestore, la chiudiamo e la sessione risulta bloccata
      console.error(`[voice] ${failure.why}, hanging up:`, (failure.error as Error).message);
      await markVoiceBlocked(callId, "voice_start_failed").catch(() => undefined);
      await runInOperation(op, () => hangupCall(callId)).catch((err) => console.error("[voice] hangup after failed transfer:", (err as Error).message));
      return;
    }
    console.log("[voice] transferred to elevenlabs", { ms: Date.now() - t0 });
    return;
  }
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
    if (env.VOICE_ENGINE === "elevenlabs") {
      // trasferimento SIP all'agente ElevenLabs: le variabili le prende `/webhooks/elevenlabs/init` dal token nell'header SIP
      const failure = await transferWithRetry(op, callId, variables.call_token!, ctx?.peerPhone ?? normalizePhone(p.to) ?? undefined);
      if (failure) return await abort(failure.why, failure.error);
      console.log("[voice] transferred to elevenlabs", { ms: Date.now() - t0 });
      return;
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

/** `call.speak.ended` del testo di manutenzione: la chiamata si chiude. Altri `speak` non ne facciamo. */
export async function onSpeakEnded(p: CallPayload): Promise<void> {
  const callId = p.call_control_id!;
  const ctx = await getVoiceContext(callId);
  if (!ctx?.maintenance && !ctx?.expired) return;
  await hangupCall(callId);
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

/**
 * Eventi della gamba B (il ponte SIP verso ElevenLabs). `call.answered` salva l'istante di risposta nel contesto della B;
 * `call.hangup` ne registra i secondi connessi (`recordBridgeLegHangup`). A OGNI chiusura della B la A, se non e' finita, si
 * chiude (Telnyx puo' non farlo da solo; `hangupCall` tollera una chiamata gia' chiusa). Partenza fallita (sessione bloccata,
 * esito «senza risposta», contatori 0/0) solo se la B non ha mai risposto E `/init` non e' mai andato a buon fine
 * (nessun `elevenConversationId`): una B chiusa dopo un `/init` riuscito e' una conversazione finita o caduta, non una partenza mancata.
 */
export async function onBridgeLegEvent(type: string, p: CallPayload, legA: string): Promise<void> {
  const legB = p.call_control_id!;
  if (type === "call.answered") {
    await setVoiceContext(legB, { answeredAt: new Date().toISOString() });
    return;
  }
  if (type !== "call.hangup") return;
  const ctxB = await getVoiceContext(legB);
  const end = p.end_time ? Date.parse(p.end_time) : Date.now();
  const answeredAt = ctxB?.answeredAt ? Date.parse(ctxB.answeredAt) : NaN;
  const seconds = Number.isFinite(answeredAt) && Number.isFinite(end) ? Math.max(0, Math.round((end - answeredAt) / 1000)) : 0;
  const op = await operationOfCall(legA);
  if (op) {
    await runInOperation(op, async () => recordBridgeLegHangup(legB, seconds, await voiceSessionIdOf(legA))).catch((e) => console.error("[voice] recordBridgeLegHangup failed:", (e as Error).message));
  }
  const ctxA = await getVoiceContext(legA);
  if (!ctxA || ctxA.endedAt) return;
  const failedStart = !Number.isFinite(answeredAt) && !ctxA.elevenConversationId;
  if (failedStart) {
    console.error("[voice] SIP leg to elevenlabs ended without answer, hanging up the call", { cause: p.hangup_cause });
    await setVoiceContext(legA, { startFailed: true }).catch(() => undefined);
    await markVoiceBlocked(legA, "voice_start_failed").catch(() => undefined);
    await db.update(schema.agentSessions).set({ messagesIn: 0, messagesOut: 0 }).where(eq(schema.agentSessions.callControlId, legA)).catch(() => undefined);
  }
  await hangupCall(legA).catch((e) => console.error("[voice] hangup after SIP leg ended:", (e as Error).message));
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
  // gamba B del trasferimento verso ElevenLabs: mai le procedure della chiamata (whitelist, avvio, esito)
  const bridgeOf = decodeClientState(payload.client_state)?.bridgeOf;
  const handler = bridgeOf
    ? (p: CallPayload) => onBridgeLegEvent(type, p, String(bridgeOf))
    : type === "call.initiated"
      ? onInitiated
      : type === "call.answered"
        ? onAnswered
        : type === "call.speak.ended"
          ? onSpeakEnded
          : type === "call.hangup"
            ? onHangup
            : null;
  if (!handler) return;
  void (async () => {
    // Dedupe per id evento, oppure per (tipo, chiamata) se manca.
    if (!(await claimEvent("telnyx-voice", event.data?.id ?? `${type}:${payload.call_control_id}`, type))) return;
    await handler(payload);
  })().catch((e) => console.error(`[voice] ${type} failed:`, (e as Error).message));
});

/* ───────────────────────── Assistente: init + tool ───────────────────────── */

telnyxAssistantRouter.post("/init", express.raw({ type: "application/json", limit: "64kb" }), async (req, res) => {
  if (!env.TELNYX_PUBLIC_KEY || !env.TELNYX_ASSISTANT_ID) return res.sendStatus(503);
  if (!verifyTelnyxRequest(req)) return res.sendStatus(403);
  let event: { data?: { event_type?: string; payload?: { assistant_id?: string; telnyx_conversation_channel?: string; call_control_id?: string } } };
  try {
    event = JSON.parse((req.body as Buffer).toString("utf8"));
  } catch {
    return res.sendStatus(400);
  }
  if (event.data?.event_type !== "assistant.initialization") return res.sendStatus(400);
  const p = event.data.payload;
  if (p?.assistant_id !== env.TELNYX_ASSISTANT_ID || p.telnyx_conversation_channel !== "phone_call" || !p.call_control_id) {
    return res.sendStatus(403);
  }
  const t0 = Date.now();
  try {
    const dynamic_variables = await prepareAssistantVariables(p.call_control_id);
    console.log("[assistant] init", { ms: Date.now() - t0 });
    return res.json({ dynamic_variables });
  } catch (e) {
    console.error("[assistant] init failed:", (e as Error).message);
    return res.sendStatus(500);
  }
});

registerAssistantTools(telnyxAssistantRouter);

const AVAILABILITY = ["available", "unavailable", "unknown"] as const;

/* ───────────── «No» con un altro orario libero (Trello #99) ───────────── */

const FREE_COPY = {
  field: (options: string[], from: string, to: string) => `Su quale campo è libero dalle ${from} alle ${to}? ${options.join(", ")}, oppure tutti?`,
  halfHour: "Gli orari vanno all'ora esatta o alla mezza. Da che ora a che ora è libero?",
  unclear: "Non ho capito l'orario. Da che ora a che ora è libero?",
  overlapBusy: "L'orario libero si sovrappone a quello occupato. Da che ora a che ora è libero?",
  covers: (from: string, to: string, reqFrom: string, reqTo: string) => `Dalle ${from} alle ${to} comprende l'orario che ti ho chiesto. Allora dalle ${reqFrom} alle ${reqTo} è libero, sì o no?`,
};
const ask = (message: string, options?: string[]) => ({ ok: false, needs_clarification: true, message, ...(options ? { options } : {}) });

interface FreeResolved {
  fieldIds: string[];
  /** The names said back to the gestore; "all" for every field of the format. */
  fields: string[] | "all";
  from: Date;
  to: Date;
  fromText: string;
  toText: string;
  footballType: number;
}

/**
 * Whether the call carries a free interval. A field name or «tutti i campi» WITHOUT the times is ignored (treated as no free
 * slot: the field name goes nowhere), never answered with a request for times the gestore did not give.
 */
const hasFreeParams = (i: Record<string, unknown>) => [i.free_from, i.free_to].some((v) => v != null && v !== "");

/**
 * The free interval of a «no» (Trello #99) turned into what `answerCheck` needs, or the clarification to read out.
 * The interval is on the check's day in the structure's timezone and must not touch the busy interval or cover the requested slot.
 */
async function resolveFree(checkId: string, input: Record<string, unknown>, busy?: { from: Date; to: Date }): Promise<{ free: FreeResolved } | { reply: Record<string, unknown> }> {
  const [chk] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId));
  const [st] = chk ? await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, chk.structureId)) : [];
  if (!chk || !st) return { reply: ask(FREE_COPY.unclear) };
  const { free_from: ff, free_to: ft } = input;
  const given = (v: unknown): v is string => typeof v === "string" && v !== "";
  if (!given(ff) || !given(ft) || !HHMM.test(ff) || !HHMM.test(ft)) return { reply: ask(FREE_COPY.unclear) };
  const iv = resolveFreeInterval({ check: chk, tz: st.tz, fromText: ff, toText: ft, busy });
  if (!iv.ok) {
    if (iv.code === "half_hour") return { reply: ask(FREE_COPY.halfHour) };
    if (iv.code === "overlaps_busy") return { reply: ask(FREE_COPY.overlapBusy) };
    if (iv.code === "covers_slot") {
      const hm = new Intl.DateTimeFormat("it-IT", { timeZone: st.tz, hour: "2-digit", minute: "2-digit" });
      return { reply: ask(FREE_COPY.covers(pad(ff), pad(ft), hm.format(chk.startAt), hm.format(chk.endAt))) };
    }
    return { reply: ask(FREE_COPY.unclear) };
  }
  const { fromText, toText } = iv;
  const active = await db
    .select({ id: schema.fields.id, name: schema.fields.name, footballType: schema.fields.footballType })
    .from(schema.fields)
    .where(and(eq(schema.fields.structureId, chk.structureId), eq(schema.fields.status, "active")));
  const sameFormat = active.filter((f) => f.footballType === chk.footballType);
  const common = { from: iv.from, to: iv.to, fromText, toText, footballType: chk.footballType };
  if (flagOf(input.free_all_fields) === true) {
    if (sameFormat.length > 0) return { free: { ...common, fieldIds: sameFormat.map((f) => f.id), fields: "all" } };
  } else if (given(input.free_field_name)) {
    const r = await resolveNamedField(chk.structureId, active.map((f) => ({ fieldId: f.id, name: f.name })), input.free_field_name);
    if (r.hit) return { free: { ...common, fieldIds: [r.hit.fieldId], fields: [r.hit.name] } };
  } else if (sameFormat.length === 1) {
    return { free: { ...common, fieldIds: [sameFormat[0]!.id], fields: [sameFormat[0]!.name] } };
  }
  const options = [...sameFormat.map((f) => f.name), "tutti"];
  return { reply: ask(FREE_COPY.field(options.slice(0, -1), fromText, toText), options) };
}

/** What the gestore hears about the interval (without «Risposta registrata.»), and what is kept in the call result. */
async function freeSentence(free: FreeResolved, alt: AlternativeResult | undefined): Promise<{ sentence: string; stored: { fields: string[] | "all"; from: string; to: string; opened: boolean } }> {
  const opened = alt?.opened ?? [];
  const stored = { fields: free.fields, from: free.fromText, to: free.toText, opened: opened.length > 0 };
  const what = free.fields === "all" ? "disponibili tutti i campi da " + (formatLabel({ footballType: free.footballType }) ?? "calcio") : "disponibile il " + free.fields[0];
  if (opened.length === 0) return { sentence: `Dalle ${free.fromText} alle ${free.toText} non c'era nulla da segnare disponibile.`, stored };
  // «tranne gli orari già occupati» only when bookings, busy times or closures cut the interval: what the opening hours and the clock leave out is not
  const full = await freeIsFull(free.fieldIds, free.from, free.to, opened);
  return { sentence: `Ho segnato ${what} dalle ${free.fromText} alle ${free.toText}${full ? "" : ", tranne gli orari già occupati"}.`, stored };
}

const clarifyField = (res: express.Response, options: string[]) =>
  res.json({ ok: false, needs_clarification: true, message: `Quale campo è libero? ${options.join(", ")}.`, options });

telnyxAssistantRouter.post("/tools/record-structure-response", express.raw({ type: "application/json", limit: "64kb" }), async (req, res) => {
  if (!bearerMatches(req.get("authorization"), env.TELNYX_TOOLS_SECRET)) return res.sendStatus(401);
  const token = req.get("x-call-token");
  if (!token) return res.sendStatus(400);
  const call = await getCallToken(token);
  if (!call) return res.status(404).json({ ok: false, error: "CALL_NOT_FOUND" });
  let input: Record<string, unknown>;
  try {
    input = JSON.parse((req.body as Buffer).toString("utf8")) ?? {};
  } catch {
    return res.status(400).json({ ok: false, error: "INVALID_JSON" });
  }
  const { availability, price_eur, alternative, notes, field_name, busy_from, busy_to } = input;
  const freeAll = flagOf(input.free_all_fields);
  // `confirm` e `skip_booked` (Trello #103) anche come testo; `skip_booked` implica `confirm`; il resto e' un parametro non valido
  const confirmFlag = flagOf(input.confirm);
  const skipFlag = flagOf(input.skip_booked);
  // «no» con motivo (Trello #106): `reason` closure/other (maintenance e' il valore vecchio di other) e `note` (il motivo che i giocatori leggono). Campi facoltativi:
  // un motivo sconosciuto si ignora e la nota si tronca, mai un rifiuto della risposta durante la chiamata
  const voiceReason = input.reason === "closure" || input.reason === "other" || input.reason === "maintenance" ? (input.reason as "closure" | "other" | "maintenance") : undefined;
  const voiceNote = typeof input.note === "string" ? input.note.trim().slice(0, 300).trim() : "";
  const valid =
    confirmFlag !== undefined &&
    skipFlag !== undefined &&
    (busy_from == null || busy_from === "" || (typeof busy_from === "string" && HHMM.test(busy_from))) &&
    (busy_to == null || busy_to === "" || (typeof busy_to === "string" && HHMM.test(busy_to))) &&
    // l'intervallo occupato ha sempre i due estremi
    !((busy_from == null || busy_from === "") !== (busy_to == null || busy_to === "")) &&
    (field_name == null || (typeof field_name === "string" && field_name.length <= 200)) &&
    freeAll !== undefined &&
    [input.free_from, input.free_to].every((v) => v == null || typeof v === "string") &&
    (input.free_field_name == null || (typeof input.free_field_name === "string" && input.free_field_name.length <= 200)) &&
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
    const recorded = call.result as { availability?: string; fieldName?: string; bookedMessage?: string; freeSlot?: unknown };
    // the «no» was recorded bare and the gestore then said when another time is free (Trello #99): the interval is added once
    if (recorded.availability === "unavailable" && availability === "unavailable" && !recorded.freeSlot && call.outboxId && hasFreeParams(input)) {
      try {
        const [row] = await db.select({ payload: schema.notificationsOutbox.payload }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, call.outboxId)).limit(1);
        const checkId = (row?.payload as { checkId?: string } | null)?.checkId;
        if (checkId) {
          const r = await resolveFree(checkId, input);
          // the bare «no» scheduled the hangup: the gestore is still being asked, the call stays open
          if ("reply" in r) {
            await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
            return res.json(r.reply);
          }
          const op = await ensureOperationFor({ outboxId: call.outboxId, channel: "voice", actorRole: "system" });
          const out = await runInOperation(op, () =>
            recordCheckAlternative({
              checkId,
              freeSlot: { fieldIds: r.free.fieldIds, from: r.free.from, to: r.free.to },
              actor: { userId: null, role: "system", channel: "voice" },
              idempotencyKey: `voice:${call.callControlId}:alt`,
            }),
          );
          if (out.status === "rejected" && out.reason === "invalid_free_interval") {
            await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
            return res.json(ask(FREE_COPY.unclear));
          }
          if (out.status === "applied") {
            const f = await freeSentence(r.free, out.alternative);
            const message = `Risposta registrata. ${f.sentence}`;
            await updateCallResult(token, { ...recorded, bookedMessage: message, freeSlot: f.stored });
            await extendHangupGrace(call.callControlId);
            return res.json({ ok: true, message });
          }
          if (out.status === "duplicate") return res.json({ ok: true, duplicate: true, message: recorded.bookedMessage ?? "Risultato già registrato" });
          return res.json({ ok: false, message: "Verifica non più attiva." });
        }
      } catch (e) {
        console.error("[assistant] late free interval failed:", (e as Error).message);
        return res.status(500).json({ ok: false, error: "COMMAND_FAILED" });
      }
    }
    const sameField =
      !(typeof field_name === "string" && field_name.trim() && recorded.fieldName) || matchByName([{ name: recorded.fieldName }], field_name).length === 1;
    if ((recorded.availability !== undefined && recorded.availability !== availability) || !sameField) {
      return res.json({ ok: false, message: "La risposta è già registrata: per cambiarla usa l'app." });
    }
    // a replay (the first answer may have been lost) gets the booking sentence again
    return res.json({ ok: true, duplicate: true, message: recorded.bookedMessage ?? "Risultato già registrato" });
  }

  let recordedField: string | undefined;
  // la «no» con l'intervallo ha lasciato valide le prenotazioni o le ha annullate: la frase che lo dice (sostituisce quella di sempre)
  let answerTail: string | undefined;
  let intervalIgnored = false;
  // the free interval of the «no» (Trello #99), as recorded in the call result
  let freeStored: Awaited<ReturnType<typeof freeSentence>>["stored"] | undefined;
  let freeMessage: string | undefined;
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
        // «no, occupato» con l'intervallo (Trello #103): solo con `unavailable`, nel giorno della verifica e nel fuso della struttura
        let busy: { from: Date; to: Date } | undefined;
        if (availability === "unavailable" && typeof busy_from === "string" && busy_from && typeof busy_to === "string" && busy_to) {
          const [chk] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId));
          const [st] = chk ? await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, chk.structureId)) : [];
          const iv = chk && st ? intervalOf(new Intl.DateTimeFormat("en-CA", { timeZone: st.tz }).format(chk.startAt), pad(busy_from), pad(busy_to), st.tz) : null;
          if (!iv) return res.json({ ok: false, needs_clarification: true, message: VOICE_OVERWRITE.badInterval });
          busy = { from: iv.start, to: iv.end };
          // piu di un campo ancora in gioco: vale solo lo slot della verifica (come in chat)
          if (chk && (await liveCandidates(db as never, chk)).length > 1) intervalIgnored = true;
        }
        // a free interval said with the «no» (Trello #99): resolved before anything is written
        let free: FreeResolved | undefined;
        if (availability === "unavailable" && hasFreeParams(input)) {
          const r = await resolveFree(checkId, input, busy);
          if ("reply" in r) return res.json(r.reply);
          free = r.free;
        }
        const noKey = `chk:${checkId}${busy ? `:${busy.from.toISOString()}:${busy.to.toISOString()}` : ""}${free ? `:free:${free.from.toISOString()}:${free.to.toISOString()}:${[...free.fieldIds].sort().join(",")}` : ""}`;
        const pending = availability === "unavailable" && (confirmFlag || skipFlag) ? pendingOverwriteFor(await getVoiceContext(call.callControlId), noKey) : null;
        // la conferma («sì», confirm true) puo' non ripetere motivo e nota: valgono quelli della domanda
        const noReason = voiceReason ?? pending?.reason ?? (free ? ("other" as const) : undefined);
        const noNote = voiceReason ? voiceNote : (pending?.note ?? "");
        const answerNo = (token?: string, skip = false) =>
          runInOperation(op, () =>
            domainCommands.answerCheck({
              checkId,
              answer: availability === "available" ? "yes" : "no",
              ...(fieldId ? { fieldId } : {}),
              ...(busy ? { busyFrom: busy.from, busyTo: busy.to } : {}),
              ...(availability === "unavailable" && noReason ? { reason: noReason, ...(noNote ? { note: noNote } : {}) } : {}),
              ...(free ? { freeSlot: { fieldIds: free.fieldIds, from: free.from, to: free.to } } : {}),
              ...(availability === "unavailable" ? { requirePreview: true, ...(token ? { previewToken: token, skipBooked: skip } : {}) } : {}),
              actor: { userId: null, role: "system", channel: "voice" },
              // a retraction after a bare «sì» in the same call is a different command than the «sì»
              idempotencyKey: availability === "available" ? `voice:${call.callControlId}` : `voice:${call.callControlId}:no`,
            }),
          );
        let result = await answerNo(pending?.token, skipFlag);
        // l'intervallo non tocca lo slot della verifica
        if (result.status === "rejected" && result.reason === "invalid_interval") return res.json({ ok: false, needs_clarification: true, message: VOICE_OVERWRITE.badInterval });
        if (result.status === "rejected" && result.reason === "invalid_free_interval") return res.json(ask(FREE_COPY.unclear));
        // l'intervallo copre prenotazioni: nulla e' scritto, il risultato della chiamata non e' registrato e non si aggancia; si elencano e si chiede
        if (result.status === "rejected" && (result.reason === "preview_required" || result.reason === "preview_changed")) {
          const pv = await previewCheckNo({ checkId, busyFrom: busy?.from, busyTo: busy?.to, actor: { userId: null, role: "system", channel: "voice" } });
          const list = pv.bookings ?? [];
          // le prenotazioni sono sparite nel frattempo: niente da annullare, si riprova con il codice dell'elenco vuoto
          if (pv.status === "applied" && list.length === 0) result = await answerNo(pv.previewToken, false);
          else if (pv.status === "applied") {
            const [chk] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId));
            const [st] = chk ? await db.select({ tz: schema.structures.timezone }).from(schema.structures).where(eq(schema.structures.id, chk.structureId)) : [];
            await setVoiceContext(call.callControlId, { pendingOverwrite: { key: noKey, token: pv.previewToken!, at: new Date().toISOString(), bookings: list.length, ...(noReason ? { reason: noReason } : {}), ...(noNote ? { note: noNote } : {}) } });
            if ((await getVoiceContext(call.callControlId))?.hangupNotBefore) await extendHangupGrace(call.callControlId, CONFIRM_GRACE_MS);
            return res.json({ ok: false, needs_confirmation: true, message: VOICE_OVERWRITE.question(list, st?.tz ?? "Europe/Rome", Boolean(pending)) });
          }
          if (result.status === "rejected" && (result.reason === "preview_required" || result.reason === "preview_changed")) return res.json({ ok: false, message: "Verifica non più attiva." });
        }
        if (result.status === "applied" && availability === "unavailable" && pending) {
          await setVoiceContext(call.callControlId, { pendingOverwrite: null });
          // la frase dice quello che e successo, non quello che la domanda elencava
          const kept = result.skippedBookingIds?.length ?? 0;
          const n = result.conflictBookingIds?.length ?? 0;
          if (kept > 0) answerTail = VOICE_OVERWRITE.partialCheck(kept);
          else if (n > 0) answerTail = `Risposta registrata.${VOICE_OVERWRITE.cancelledTail(n)}`;
        }
        // the yes waits for the field (also if the pool changed since the lookup): ask again with the choices
        if (free && result.status === "applied") {
          const f = await freeSentence(free, result.alternative);
          freeStored = f.stored;
          freeMessage = f.sentence;
        }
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
  if (answerTail) bookedMessage = answerTail;
  if (freeMessage) bookedMessage = bookedMessage ? `${bookedMessage} ${freeMessage}` : `Risposta registrata. ${freeMessage}`;
  const stored = await storeCallResult(token, { availability, price_eur: price_eur ?? null, alternative: alternative ?? "", notes: notes ?? "", ...(freeStored ? { freeSlot: freeStored } : {}), ...(recordedField ? { fieldName: recordedField } : {}), ...(bookedMessage ? { bookedMessage } : {}), recordedAt: new Date().toISOString() });
  if (!stored) return res.json({ ok: true, duplicate: true, message: bookedMessage ?? "Risultato già registrato" });
  // esito definitivo registrato: se l'assistente non riaggancia da solo, lo fa il job dopo il saluto
  // solo chiamate in uscita: una chiamata in ingresso non va mai chiusa da noi per un tool usato per sbaglio
  if (call.outboxId) await scheduleHangup(call.callControlId, "outcome", HANGUP_GRACE_MS);
  return res.json({ ok: true, message: bookedMessage ?? "Risposta registrata. Nessuna prenotazione confermata.", ...(intervalIgnored ? { interval_ignored: true } : {}) });
});
