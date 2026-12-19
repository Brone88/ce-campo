/**
 * Client OpenAI misurato (docs/07 §3): Responses, Conversations, trascrizione.
 * Nessuna chiamata a OpenAI fuori da qui.
 */
import OpenAI from "openai";
import { env } from "../../config/env";
import { recordUsage } from "../index";
import { ProviderError } from "./errors";

let client: OpenAI | null = null;
/** Sostituibile nei test. */
export function setOpenAIClient(c: OpenAI | null) {
  client = c;
}
function getClient(): OpenAI {
  if (client) return client;
  if (!env.OPENAI_API_KEY) throw new ProviderError("OpenAI not configured", "openai", false, "not_configured");
  client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return client;
}

/** Opzioni per singola richiesta dell'SDK (timeout, retry). */
export type RequestOptions = { timeout?: number; maxRetries?: number; signal?: AbortSignal };

interface ResponseUsageLike {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens_details?: { reasoning_tokens?: number };
}

/**
 * input_tokens = input - cached; output_tokens = output - reasoning: cached e reasoning sono
 * sottoinsiemi nel payload OpenAI e hanno tariffa propria (docs/07 §2.2).
 */
export async function recordResponseUsage(
  response: { id: string; usage?: ResponseUsageLike | null },
  model: string,
): Promise<void> {
  const u = response.usage;
  if (!u) {
    await recordUsage({
      provider: "openai",
      metric: "input_tokens",
      quantity: 0,
      unit: "token",
      model,
      providerRef: response.id,
      missing: true,
      missingReason: "provider_not_exposed",
    });
    return;
  }
  const input = u.input_tokens ?? 0;
  const cached = u.input_tokens_details?.cached_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  const reasoning = u.output_tokens_details?.reasoning_tokens ?? 0;
  const rows: [string, number][] = [
    ["input_tokens", Math.max(0, input - cached)],
    ["cached_input_tokens", cached],
    ["output_tokens", Math.max(0, output - reasoning)],
    ["reasoning_tokens", reasoning],
  ];
  for (const [metric, quantity] of rows) {
    await recordUsage({ provider: "openai", metric, quantity, unit: "token", model, providerRef: response.id, zeroCostIfNoPrice: quantity === 0 });
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ResponsesParams = Record<string, any> & { model: string };

export async function createResponse(params: ResponsesParams, options?: RequestOptions) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = (await getClient().responses.create(params as any, options)) as any;
  await recordResponseUsage(response, params.model);
  return response as { id: string; output?: any[]; output_text?: string; usage?: ResponseUsageLike };
}

/**
 * Cancella la conversazione lato OpenAI. Vero se non c'è più (cancellata ora o già assente, 404): solo allora chi la tiene può
 * dimenticarne l'id. Mai un'eccezione: un errore non deve bloccare il reset, e l'id resta da riprovare.
 */
export async function deleteConversation(id: string): Promise<boolean> {
  try {
    await getClient().conversations.delete(id, { timeout: 5000, maxRetries: 0 });
    return true;
  } catch (e) {
    if ((e as { status?: number }).status === 404) return true;
    console.error("[openai] conversation delete failed:", (e as Error).message);
    return false;
  }
}

export async function createConversation(metadata: Record<string, string>, options?: RequestOptions): Promise<string> {
  const conversation = await getClient().conversations.create({ metadata }, options);
  await recordUsage({
    provider: "openai",
    metric: "conversation_create",
    quantity: 1,
    unit: "call",
    providerRef: conversation.id,
    zeroCostIfNoPrice: true,
  });
  return conversation.id;
}

/** Elemento da aggiungere a una conversazione: un messaggio (anche di sistema) o l'esito di uno strumento rimasto senza risposta. */
export type ConversationItem = { role: "user" | "assistant" | "system"; text: string } | { type: "function_call_output"; callId: string; output: string };

/**
 * Aggiunge elementi a una conversazione esistente senza far girare il modello:
 * serve a raccontargli i turni eseguiti in modo deterministico.
 */
export async function addConversationItems(conversationId: string, items: ConversationItem[], options?: RequestOptions): Promise<void> {
  const list = await getClient().conversations.items.create(conversationId, {
    items: items.map((i) =>
      "callId" in i
        ? { type: "function_call_output" as const, call_id: i.callId, output: i.output }
        : { type: "message" as const, role: i.role, content: i.text },
    ),
  } as never, options);
  await recordUsage({
    provider: "openai",
    metric: "conversation_items_create",
    quantity: 1,
    unit: "call",
    providerRef: `items:${conversationId}:${list?.first_id ?? list?.data?.[0]?.id ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`}`,
    zeroCostIfNoPrice: true,
  });
}

/** Trascrizione: secondi di audio (`usage.type=duration`) oppure token. L'audio non si conserva. */
export async function transcribeAudio(file: File, model: string = env.OPENAI_TRANSCRIBE_MODEL) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = (await getClient().audio.transcriptions.create({ file, model } as any)) as any;
  const ref = `transcribe_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const usage = result?.usage;
  if (usage?.type === "duration" && typeof usage.seconds === "number") {
    await recordUsage({ provider: "openai", metric: "audio_seconds", quantity: usage.seconds, unit: "second", model, providerRef: ref });
  } else if (usage?.type === "tokens") {
    await recordResponseUsage(
      { id: ref, usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens } },
      model,
    );
  } else {
    await recordUsage({
      provider: "openai",
      metric: "audio_seconds",
      quantity: 0,
      unit: "second",
      model,
      providerRef: ref,
      missing: true,
      missingReason: "provider_not_exposed",
    });
  }
  return { text: String(result?.text ?? "") };
}
