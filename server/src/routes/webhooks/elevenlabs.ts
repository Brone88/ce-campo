/**
 * Voce ElevenLabs (Trello #98, docs/elevenlabs-agent.md). Motore `VOICE_ENGINE=elevenlabs`: la chiamata resta su Telnyx Call
 * Control e viene trasferita via SIP all'agente ElevenLabs; i tool sono gli stessi di Telnyx (telnyx-tools.ts).
 *  - POST /webhooks/elevenlabs/init: webhook di inizializzazione della conversazione (chiamate SIP in ingresso): risponde con
 *    le variabili dinamiche della chiamata. Un errore fa fallire la chiamata (SIP 502): voluto per le chiamate sconosciute.
 *  - POST /webhooks/elevenlabs/post-call: webhook post-chiamata firmato (HMAC): consumi reali e contatori dei messaggi.
 */
import express, { Router } from "express";
import { env } from "../../config/env";
import { operationOfCall } from "../../channels/call-ops";
import { claimEvent } from "../../channels/events";
import { verifyElevenLabsRequest } from "../../channels/elevenlabs-signature";
import { bearerMatches } from "../../channels/secrets";
import { getCallToken, getVoiceContext, isLineHeldByOtherCall, setVoiceContext } from "../../channels/voice-context";
import { hangupCall } from "../../metering/providers/telnyx";
import { runInOperation } from "../../metering";
import { recordElevenLabsCall } from "../../metering/providers/elevenlabs";
import { voiceSessionIdOf, writeVoiceMessageCounts } from "../../agent/sessions";

export const elevenlabsRouter: Router = Router();

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Valore di un header SIP da `sip_headers`. La forma non e' documentata: si accettano una mappa nome -> valore e un elenco
 * di `{ name, value }` (o `{ key, value }`, o stringhe `Nome: valore`), con il nome senza distinzione di maiuscole.
 */
export function sipHeader(sipHeaders: unknown, name: string): string | undefined {
  const want = name.toLowerCase();
  const asString = (v: unknown): string | undefined => {
    const x = Array.isArray(v) ? v[0] : v;
    return typeof x === "string" && x.trim() ? x.trim() : undefined;
  };
  if (Array.isArray(sipHeaders)) {
    for (const h of sipHeaders) {
      if (typeof h === "string") {
        const i = h.indexOf(":");
        if (i > 0 && h.slice(0, i).trim().toLowerCase() === want) return asString(h.slice(i + 1));
      } else if (isObj(h)) {
        const n = h.name ?? h.key;
        if (typeof n === "string" && n.toLowerCase() === want) return asString(h.value);
      }
    }
    return undefined;
  }
  if (isObj(sipHeaders)) {
    for (const [k, v] of Object.entries(sipHeaders)) if (k.toLowerCase() === want) return asString(v);
  }
  return undefined;
}

/** Solo i NOMI degli header SIP (mai i valori: c'e' il token), per vedere su staging com'e' fatto `sip_headers`. */
function sipHeaderNames(sipHeaders: unknown): string[] {
  if (Array.isArray(sipHeaders)) {
    return sipHeaders.map((h) => (typeof h === "string" ? h.split(":")[0]!.trim() : isObj(h) ? String(h.name ?? h.key ?? "?") : "?"));
  }
  return isObj(sipHeaders) ? Object.keys(sipHeaders) : [];
}

const parseBody = (req: express.Request): Obj | null => {
  if (!Buffer.isBuffer(req.body)) return null;
  try {
    const v = JSON.parse(req.body.toString("utf8"));
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
};

elevenlabsRouter.post("/init", express.raw({ type: () => true, limit: "64kb" }), async (req, res) => {
  const t0 = Date.now();
  if (!env.ELEVENLABS_INIT_SECRET) return res.sendStatus(503);
  if (!bearerMatches(req.get("authorization"), env.ELEVENLABS_INIT_SECRET)) return res.sendStatus(401);
  const body = parseBody(req);
  if (!body) return res.sendStatus(400);
  if (env.ELEVENLABS_AGENT_ID && body.agent_id !== env.ELEVENLABS_AGENT_ID) return res.sendStatus(403);
  try {
    // la chiamata si trova SOLO dal token passato da Telnyx come header SIP: nessun ripiego sul numero del chiamante
    // (chiunque conosca un numero attivo potrebbe leggere le variabili di un'altra chiamata)
    const token = sipHeader(body.sip_headers, "X-Call-Token");
    const callControlId = token ? (await getCallToken(token))?.callControlId : undefined;
    const ctx = callControlId ? await getVoiceContext(callControlId) : null;
    // mai le variabili di default per una chiamata sconosciuta: l'agente partirebbe senza dati (come il #68 di Telnyx)
    if (!callControlId || !ctx?.assistantVariables) {
      console.warn("[elevenlabs] init: call not found", { hasToken: !!token, sipHeaderNames: sipHeaderNames(body.sip_headers) });
      return res.status(404).json({ ok: false, error: "CALL_NOT_FOUND" });
    }
    const conversationId = typeof body.conversation_id === "string" && body.conversation_id ? body.conversation_id : undefined;
    // una chiamata ha una sola conversazione: un secondo /init con un'altra conversazione e' un riuso del token
    if (conversationId && ctx.elevenConversationId && ctx.elevenConversationId !== conversationId) {
      console.warn("[elevenlabs] init: token already used by another conversation");
      return res.status(409).json({ ok: false, error: "CALL_ALREADY_STARTED" });
    }
    if (conversationId) await setVoiceContext(callControlId, { elevenConversationId: conversationId });
    console.log("[elevenlabs] init", { ms: Date.now() - t0, via: "header" });
    return res.json({ type: "conversation_initiation_client_data", dynamic_variables: ctx.assistantVariables });
  } catch (e) {
    console.error("[elevenlabs] init failed:", (e as Error).message);
    return res.sendStatus(500);
  }
});

/** Numero finito >= 0 dal payload (i costi arrivano come numeri), altrimenti undefined. */
const amount = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/**
 * La conversazione è finita (anche con `end_call`), ma ElevenLabs non chiude la linea SIP: su staging (2026-11-29) la
 * gamba B è rimasta aperta finché il gestore non ha riagganciato. Il post-chiamata arriva ~2 s dopo la fine: qui si
 * chiude la gamba A via Call Control (la B cade con lei), solo se è ancora questa conversazione a tenerla. Non lancia mai.
 */
async function closeLegAfterConversation(callControlId: string, conversationId: string): Promise<void> {
  try {
    const ctx = await getVoiceContext(callControlId);
    if (ctx?.endedAt || (ctx?.elevenConversationId && ctx.elevenConversationId !== conversationId)) return;
    if (ctx?.peerPhone && (await isLineHeldByOtherCall(ctx.peerPhone, callControlId))) return;
    await hangupCall(callControlId);
    console.log("[elevenlabs] conversation ended, call closed", { conversationId });
  } catch (e) {
    console.error("[elevenlabs] close after conversation failed:", (e as Error).message);
  }
}

/** `post_call_transcription`: chiude la chiamata se è ancora aperta, consumi dentro l'operazione della chiamata, poi i contatori dei messaggi dalla trascrizione. */
async function onPostCallTranscription(data: Obj): Promise<void> {
  const conversationId = typeof data.conversation_id === "string" ? data.conversation_id : undefined;
  const vars = (data.conversation_initiation_client_data as { dynamic_variables?: Obj } | undefined)?.dynamic_variables;
  const token = typeof vars?.call_token === "string" ? vars.call_token : undefined;
  const call = token ? await getCallToken(token) : null;
  if (!conversationId || !call) {
    console.warn("[elevenlabs] post-call for an unknown call", { hasToken: !!token });
    return;
  }
  const callControlId = call.callControlId;
  await closeLegAfterConversation(callControlId, conversationId);
  const metadata = isObj(data.metadata) ? data.metadata : {};
  const op = await operationOfCall(callControlId);
  if (!op) console.warn("[elevenlabs] post-call: no operation for the call, costs skipped", { conversationId });
  if (op) {
    await runInOperation(op, async () =>
      recordElevenLabsCall({
        conversationId,
        durationSecs: amount(metadata.call_duration_secs) ?? 0,
        // cost_fiat comprende gia' la parte LLM (charging.llm_price): un solo evento
        costUsd: amount(metadata.cost_fiat),
        sessionId: await voiceSessionIdOf(callControlId),
      }),
    );
  }
  // user = ricevuti, agent = inviati (stessa convenzione dei messaggi Telnyx, dove l'agente e' `assistant`); testo mai conservato
  const transcript = Array.isArray(data.transcript) ? data.transcript : [];
  const messages = transcript.filter(isObj).map((m) => ({ role: m.role === "agent" ? "assistant" : String(m.role ?? ""), text: typeof m.message === "string" ? m.message : null }));
  await writeVoiceMessageCounts(callControlId, messages);
}

elevenlabsRouter.post("/post-call", express.raw({ type: () => true, limit: "5mb" }), (req, res) => {
  if (!env.ELEVENLABS_WEBHOOK_SECRET) return res.sendStatus(503);
  if (!verifyElevenLabsRequest(req)) return res.sendStatus(401);
  const event = parseBody(req);
  if (!event) return res.sendStatus(400);
  // risposta subito: ElevenLabs vuole un 200 rapido (senza, ritenta o disattiva il webhook)
  res.sendStatus(200);
  const type = typeof event.type === "string" ? event.type : undefined;
  const data = isObj(event.data) ? event.data : {};
  const conversationId = typeof data.conversation_id === "string" ? data.conversation_id : undefined;
  if (type !== "post_call_transcription" && type !== "call_initiation_failure") return;
  void (async () => {
    if (!(await claimEvent("elevenlabs", `${type}:${conversationId ?? "-"}`, type))) return;
    if (type === "call_initiation_failure") {
      // l'esito «senza risposta» lo da' gia' Call Control (gamba B chiusa senza risposta): qui solo il log
      console.warn("[elevenlabs] call_initiation_failure", { conversationId, reason: data.failure_reason });
      return;
    }
    await onPostCallTranscription(data);
  })().catch((e) => console.error(`[elevenlabs] ${type} failed:`, (e as Error).message));
});
