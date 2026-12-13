/**
 * Client Telnyx misurato: WhatsApp (messages) e voce (Call Control). docs/07 §3.
 * Nessuna chiamata a api.telnyx.com fuori da qui e da telnyx-verify.ts.
 */
import { randomUUID } from "node:crypto";
import { env } from "../../config/env";
import { recordUsage } from "../index";
import { ProviderError } from "./errors";

const BASE = "https://api.telnyx.com/v2";

/** La richiesta verso Telnyx con l'errore completo. */
async function telnyxRequest(method: "GET" | "POST" | "PATCH", path: string, body: unknown, timeoutMs: number): Promise<{ data?: any; meta?: Record<string, any> }> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${env.TELNYX_API_KEY}`, "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ProviderError(`Telnyx ${path} network error: ${(e as Error).message}`, "telnyx", true);
  }
  const json = (await res.json().catch(() => ({}))) as { data?: any; meta?: Record<string, any>; errors?: { code?: string; title?: string; detail?: string; meta?: unknown }[] };
  if (!res.ok) {
    const err = json.errors?.[0];
    // Motivo completo (code, title, detail, poi meta): last_error dell'outbox e' tagliato a 500 caratteri.
    const meta = err?.meta === undefined ? "" : (JSON.stringify(err.meta) ?? "").slice(0, 200);
    const reason = [err?.code ?? "unknown", err?.title, err?.detail, meta].filter(Boolean).join(" - ");
    throw new ProviderError(
      `Telnyx ${path} ${res.status}: ${reason}`,
      "telnyx",
      res.status === 429 || res.status >= 500,
      String(err?.code ?? res.status),
    );
  }
  return json;
}

/** Esportata per i test: la POST misurata verso Telnyx con l'errore completo. */
export const telnyxPost = (path: string, body: unknown, timeoutMs = 15_000) => telnyxRequest("POST", path, body, timeoutMs);

/* ───────────────────────── Detail records (costi reali, docs/07 §3) ───────────────────────── */

export type DetailRecordType = "messaging" | "call-control" | "ai-voice-assistant" | "verify";

/** Il filtro per data cambia da tipo a tipo: il campo sbagliato e' un 400 («Field 'created_at' is not valid for record_type…»). */
const DATE_FIELD: Record<DetailRecordType, "created_at" | "started_at"> = {
  messaging: "created_at",
  "call-control": "started_at",
  "ai-voice-assistant": "created_at",
  verify: "created_at",
};
/** Telnyx limita la pagina a 50 record (un page[size] maggiore viene ignorato). */
export const DETAIL_RECORDS_PAGE_SIZE = 50;
/** Tetto di sicurezza alle pagine lette per tipo in un giro. */
const DETAIL_RECORDS_MAX_PAGES = 200;

/** Tutti i detail records di un tipo creati da `since`, seguendo `meta.total_pages`. */
export async function listDetailRecords(recordType: DetailRecordType, since: Date): Promise<{ records: Record<string, any>[]; truncated: boolean }> {
  const out: Record<string, any>[] = [];
  for (let page = 1; page <= DETAIL_RECORDS_MAX_PAGES; page++) {
    const qs = new URLSearchParams({
      "filter[record_type]": recordType,
      [`filter[${DATE_FIELD[recordType]}][gte]`]: since.toISOString(),
      "page[size]": String(DETAIL_RECORDS_PAGE_SIZE),
      "page[number]": String(page),
    });
    const json = await telnyxRequest("GET", `/detail_records?${qs}`, undefined, 30_000);
    out.push(...(Array.isArray(json.data) ? json.data : []));
    if (page >= Number(json.meta?.total_pages ?? 0)) return { records: out, truncated: false };
  }
  // tetto di pagine raggiunto con altre pagine ancora da leggere: il chiamante lo segnala come errore
  return { records: out, truncated: true };
}

/**
 * Messaggi della conversazione dell'assistente vocale di una chiamata (solo ruolo e testo: il chiamante non li conserva).
 * La conversazione si trova dai metadati (`GET /ai/conversations?metadata->call_control_id=eq.<id>`, verificato su staging);
 * poi `GET /ai/conversations/{id}/messages`. Null se la conversazione non c'e' ancora o Telnyx non risponde.
 */
export async function listAssistantMessages(callControlId: string): Promise<{ role: string; text: string | null }[] | null> {
  const found = await telnyxRequest("GET", `/ai/conversations?${new URLSearchParams({ "metadata->call_control_id": `eq.${callControlId}` })}`, undefined, 15_000);
  const conversationId = Array.isArray(found.data) ? found.data[0]?.id : undefined;
  if (!conversationId) return null;
  const out: { role: string; text: string | null }[] = [];
  // `page[size]` / `page[number]` e `meta.total_pages` (verificati su staging)
  for (let page = 1; page <= 50; page++) {
    const qs = new URLSearchParams({ "page[size]": "100", "page[number]": String(page) });
    const json = await telnyxRequest("GET", `/ai/conversations/${encodeURIComponent(String(conversationId))}/messages?${qs}`, undefined, 15_000);
    if (!Array.isArray(json.data)) return page === 1 ? null : out;
    for (const m of json.data as { role?: string; text?: string | null }[]) out.push({ role: String(m.role ?? ""), text: typeof m.text === "string" ? m.text : null });
    if (page >= Number(json.meta?.total_pages ?? 1)) break;
  }
  return out;
}

/** Imposta il limite di chiamate in contemporanea del profilo vocale in uscita (Admin → Impostazioni). */
export async function setOutboundConcurrentCallLimit(profileId: string, limit: number): Promise<void> {
  await telnyxRequest("PATCH", `/outbound_voice_profiles/${encodeURIComponent(profileId)}`, { concurrent_call_limit: limit }, 15_000);
}

/* ───────────────────────── WhatsApp ───────────────────────── */

export interface WhatsAppButton {
  id: string;
  /** Massimo 20 caratteri (limite WhatsApp). */
  title: string;
}

export type WhatsAppKind = "session" | "template";

export function whatsappFromNumber(): string | undefined {
  return env.TELNYX_WHATSAPP_NUMBER ?? env.TELNYX_CALLER_NUMBER;
}

async function sendWhatsApp(
  to: string,
  whatsappMessage: Record<string, unknown>,
  kind: WhatsAppKind,
): Promise<{ providerRef: string }> {
  const json = await telnyxPost("/messages/whatsapp", {
    from: whatsappFromNumber(),
    to,
    type: "WHATSAPP",
    messaging_profile_id: env.TELNYX_WHATSAPP_MESSAGING_PROFILE_ID,
    whatsapp_message: whatsappMessage,
  });
  const ref = String(json.data?.id ?? `wa_${randomUUID()}`);
  await recordUsage({ provider: "telnyx_whatsapp", metric: "message_out", quantity: 1, unit: "message", model: kind, providerRef: ref });
  return { providerRef: ref };
}

export function sendWhatsAppText(to: string, text: string) {
  return sendWhatsApp(to, { type: "text", text: { body: text, preview_url: false } }, "session");
}

/** Messaggio di sessione con bottoni di risposta (max 3). */
export function sendWhatsAppButtons(to: string, body: string, buttons: WhatsAppButton[]) {
  const msg = {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: body },
      action: { buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) },
    },
  };
  return sendWhatsApp(to, msg, "session");
}

/** Parametro di testo di un template: Meta rifiuta vuoti, a-capo, tab e piu' di 4 spazi consecutivi. */
export const templateParam = (v: string): string => v.replace(/\s+/g, " ").trim() || "—";

export interface WhatsAppTemplate {
  name: string;
  language: string;
  bodyParams: string[];
  /** Payload dei bottoni di risposta rapida, per indice. */
  quickReplies: string[];
}

/** Template approvato (messaggio avviato dall'azienda, valido anche fuori dalle 24h): registrato con `model: "template"`. */
export function sendWhatsAppTemplate(to: string, t: WhatsAppTemplate) {
  const components: Record<string, unknown>[] = [];
  if (t.bodyParams.length) {
    components.push({ type: "body", parameters: t.bodyParams.map((x) => ({ type: "text", text: templateParam(x) })) });
  }
  t.quickReplies.forEach((payload, i) =>
    components.push({ type: "button", sub_type: "quick_reply", index: i, parameters: [{ type: "payload", payload }] }),
  );
  return sendWhatsApp(to, { type: "template", template: { name: t.name, language: { policy: "deterministic", code: t.language }, components } }, "template");
}

/** Messaggio di sessione con lista di scelta (oltre 3 opzioni; max 10 righe, titolo riga max 24 caratteri). */
export function sendWhatsAppList(to: string, body: string, buttonText: string, rows: WhatsAppButton[]) {
  const msg = {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: body },
      action: {
        button: buttonText.slice(0, 20),
        sections: [{ title: "Campi", rows: rows.slice(0, 10).map((r) => ({ id: r.id, title: r.title.slice(0, 24) })) }],
      },
    },
  };
  return sendWhatsApp(to, msg, "session");
}

export async function recordWhatsAppInbound(messageId: string, kind: string): Promise<void> {
  await recordUsage({ provider: "telnyx_whatsapp", metric: "message_in", quantity: 1, unit: "message", model: kind, providerRef: `in:${messageId}`, zeroCostIfNoPrice: true });
}

/* ───────────────────────── Voce (Call Control) ───────────────────────── */

export function encodeClientState(state: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(state), "utf8").toString("base64");
}
export function decodeClientState(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const v = JSON.parse(Buffer.from(value, "base64").toString("utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Chiamata in uscita verso un gestore (fallback verifica / avviso prenotazione). */
export async function dialCall(
  to: string,
  clientState: Record<string, unknown>,
): Promise<{ callControlId: string }> {
  const json = await telnyxPost("/calls", {
    connection_id: env.TELNYX_VOICE_APP_ID,
    to,
    from: env.TELNYX_CALLER_NUMBER,
    client_state: encodeClientState(clientState),
    command_id: randomUUID(),
  });
  const id = String(json.data?.call_control_id ?? "");
  if (!id) throw new ProviderError("Telnyx dial: missing call_control_id", "telnyx_voice", false);
  await recordUsage({ provider: "telnyx_voice", metric: "call_attempt", quantity: 1, unit: "call", providerRef: id, zeroCostIfNoPrice: true });
  return { callControlId: id };
}

/** Risponde a una chiamata in ingresso collegando l'assistente. */
export async function answerCallWithAssistant(callControlId: string): Promise<void> {
  await telnyxPost(`/calls/${encodeURIComponent(callControlId)}/actions/answer`, {
    assistant: { id: env.TELNYX_ASSISTANT_ID },
    command_id: randomUUID(),
  }, 8000);
  await recordUsage({ provider: "telnyx_voice", metric: "call_attempt", quantity: 1, unit: "call", providerRef: callControlId, zeroCostIfNoPrice: true });
}

/**
 * Risponde a una chiamata in ingresso SENZA collegare l'assistente Telnyx (motore `elevenlabs`, Trello #98): subito dopo
 * la si trasferisce all'agente ElevenLabs (`transferToAgent`). Registra lo stesso `call_attempt` di `answerCallWithAssistant`.
 */
export async function answerCall(callControlId: string): Promise<void> {
  await telnyxPost(`/calls/${encodeURIComponent(callControlId)}/actions/answer`, { command_id: randomUUID() }, 8000);
  await recordUsage({ provider: "telnyx_voice", metric: "call_attempt", quantity: 1, unit: "call", providerRef: callControlId, zeroCostIfNoPrice: true });
}

/** Manutenzione (Trello #130): dice un testo fisso sulla chiamata (TTS); `call.speak.ended` segnala la fine. */
export async function speakText(callControlId: string, text: string): Promise<void> {
  await telnyxPost(`/calls/${encodeURIComponent(callControlId)}/actions/speak`, { payload: text, voice: "female", language: "it-IT", command_id: randomUUID() }, 8000);
}

export async function rejectCall(callControlId: string): Promise<void> {
  await telnyxPost(`/calls/${encodeURIComponent(callControlId)}/actions/reject`, { cause: "CALL_REJECTED", command_id: randomUUID() }, 8000);
}

/**
 * Chiamata in uscita risposta: avvia l'assistente (ai_assistant_start). Le variabili dinamiche viaggiano nel comando
 * (secondo l'API reference «request values taking precedence» sui default del portale; da confermare su staging):
 * la chiamata non dipende più solo dal webhook `/init` e dal suo timeout di 1500 ms (Trello #68: un `/init` lento ha fatto partire una verifica con «Come posso aiutarti?» e dati inventati).
 */
export async function startAssistant(callControlId: string, dynamicVariables?: Record<string, string>): Promise<void> {
  await telnyxPost(`/calls/${encodeURIComponent(callControlId)}/actions/ai_assistant_start`, {
    assistant: { id: env.TELNYX_ASSISTANT_ID, ...(dynamicVariables ? { dynamic_variables: dynamicVariables } : {}) },
    command_id: randomUUID(),
  }, 8000);
}

/**
 * Motore `elevenlabs` (Trello #98): trasferisce la chiamata all'agente ElevenLabs via SIP (`POST .../actions/transfer`).
 * Telnyx crea la gamba B, che manda i propri eventi allo stesso webhook con `client_state = { bridgeOf }` (la gamba A resta
 * la chiamata «vera»: whitelist, esito, riaggancio di sicurezza e durata restano sulla A). `X-Call-Token` porta il token
 * della chiamata: `/webhooks/elevenlabs/init` lo legge da `sip_headers` per trovare le variabili. Se il comando fallisce la
 * chiamata originale resta attiva. Stessa semantica di errore di `startAssistant` (ProviderError, ritentabile su rete/429/5xx).
 */
/** Protocollo SIP dal parametro `;transport=` dell'URI (tcp, tls, udp); senza, TCP. */
export function sipTransportOf(uri: string | undefined): "UDP" | "TCP" | "TLS" {
  const t = /;transport=(\w+)/i.exec(uri ?? "")?.[1]?.toLowerCase();
  return t === "tls" ? "TLS" : t === "udp" ? "UDP" : "TCP";
}

export async function transferToAgent(callControlId: string, opts: { callToken: string; from?: string; bridgeOf?: string }): Promise<void> {
  await telnyxPost(
    `/calls/${encodeURIComponent(callControlId)}/actions/transfer`,
    {
      to: env.ELEVENLABS_SIP_URI,
      ...(opts.from ? { from: opts.from } : {}),
      sip_transport_protocol: sipTransportOf(env.ELEVENLABS_SIP_URI),
      timeout_secs: 10,
      custom_headers: [{ name: "X-Call-Token", value: opts.callToken }],
      ...(env.ELEVENLABS_SIP_USERNAME && env.ELEVENLABS_SIP_PASSWORD ? { sip_auth_username: env.ELEVENLABS_SIP_USERNAME, sip_auth_password: env.ELEVENLABS_SIP_PASSWORD } : {}),
      target_leg_client_state: encodeClientState({ bridgeOf: opts.bridgeOf ?? callControlId }),
      command_id: randomUUID(),
    },
    8000,
  );
}

/**
 * Gamba B (SIP verso ElevenLabs) terminata: i suoi secondi connessi si registrano a parte, così i minuti del ponte SIP si
 * vedono nei consumi. Non e' `call_seconds`: il costo reale Telnyx (detail record `call-control`) somma gia' le gambe della
 * sessione sull'evento `call_seconds` della gamba A (reconcile-telnyx.ts), e un secondo evento con quel nome sarebbe
 * contato due volte e potrebbe prendere il posto della A nell'abbinamento per `providerSessionRef`. Quindi: metrica propria
 * `sip_leg_seconds`, modello `sip_bridge`, `providerRef` = id della gamba B, niente `providerSessionRef`, costo 0 (nessuna voce
 * di listino: informativo). La sessione dell'utente e' quella della gamba A (`bridgeOf`).
 */
export async function recordBridgeLegHangup(legBId: string, seconds: number, sessionId?: string): Promise<void> {
  await recordUsage({ provider: "telnyx_voice", metric: "sip_leg_seconds", quantity: Math.max(0, seconds), unit: "second", model: "sip_bridge", providerRef: legBId, zeroCostIfNoPrice: true, sessionId });
}

/**
 * Chiude la chiamata (rete di sicurezza se l'assistente non riaggancia da solo). Un errore non ritentabile
 * (chiamata già terminata o sconosciuta: 404 / 422 / 90018, con o senza codice Telnyx) non è un errore:
 * si registra e basta. Rete e 429/5xx risalgono, così il job viene ritentato.
 */
export async function hangupCall(callControlId: string): Promise<void> {
  try {
    await telnyxPost(`/calls/${encodeURIComponent(callControlId)}/actions/hangup`, { command_id: randomUUID() }, 8000);
  } catch (e) {
    if (e instanceof ProviderError && !e.retryable) {
      console.log("[voice] hangup: call already ended", { code: e.code });
      return;
    }
    throw e;
  }
}

/**
 * Durata connessa dall'evento call.hangup. Tentativo senza risposta = 0 secondi (evento, non assenza).
 * Il costo dell'AI assistant non e' esposto nei webhook: stimato a minuto dal listino (voci `telnyx-api`),
 * `missing` (mai 0) se manca il prezzo; il costo reale arriva dalla riconciliazione (docs/07 §3).
 */
export async function recordCallHangup(callControlId: string, seconds: number, direction: string, sessionId?: string): Promise<void> {
  await recordUsage({ provider: "telnyx_voice", metric: "call_seconds", quantity: Math.max(0, seconds), unit: "second", model: direction, providerRef: callControlId, providerSessionRef: sessionId });
  // motore elevenlabs: nessun AI assistant Telnyx, il costo dell'agente arriva dal webhook post-chiamata (provider elevenlabs_voice)
  if (seconds > 0 && env.VOICE_ENGINE !== "elevenlabs") {
    await recordUsage({
      provider: "telnyx_voice",
      metric: "ai_assistant_cost",
      quantity: seconds,
      unit: "second",
      providerRef: callControlId,
      missingIfNoPrice: "provider_not_exposed",
    });
  }
}
