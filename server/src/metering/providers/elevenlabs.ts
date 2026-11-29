/**
 * Consumi dell'agente ElevenLabs (Trello #98, docs/07). Nessuna chiamata a api.elevenlabs.io: i dati arrivano dal webhook
 * post-chiamata (`routes/webhooks/elevenlabs.ts`), che li porta con i costi reali in USD.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { recordUsage, toEurMicros } from "../index";

export const ELEVENLABS_COST_SOURCE = "elevenlabs-webhook";

/** Un evento con costo reale noto: `recordUsage` lo crea (idempotente), poi `actual_*` si scrive come fa la riconciliazione Telnyx. */
async function recordWithActual(input: Parameters<typeof recordUsage>[0], usd: number | undefined): Promise<void> {
  await recordUsage({ ...input, ...(usd === undefined ? { missingIfNoPrice: "provider_not_exposed" } : { zeroCostIfNoPrice: true }) });
  if (usd === undefined) return;
  const nativeMicros = Math.round(usd * 1e6);
  const e = schema.usageEvents;
  await db
    .update(e)
    .set({ actualNativeMicros: nativeMicros, actualCurrency: "USD", actualCostMicros: Math.round(toEurMicros(nativeMicros, "USD")), actualSource: ELEVENLABS_COST_SOURCE, reconciledAt: new Date() })
    .where(and(eq(e.provider, "elevenlabs_voice"), eq(e.metric, input.metric), eq(e.providerRef, input.providerRef!)));
}

/**
 * `post_call_transcription`: i minuti dell'agente (`call_seconds`, costo `metadata.cost_fiat`) e la parte LLM (`llm_cost`,
 * `metadata.charging.llm_price`), entrambi in USD reali. Da chiamare dentro l'operazione della chiamata. Un importo assente
 * lascia l'evento `missing` (mai 0). `providerRef` = id della conversazione.
 */
export async function recordElevenLabsCall(p: { conversationId: string; durationSecs: number; costUsd?: number; llmUsd?: number; sessionId?: string }): Promise<void> {
  await recordWithActual({ provider: "elevenlabs_voice", metric: "call_seconds", quantity: Math.max(0, p.durationSecs), unit: "second", model: "agent", providerRef: p.conversationId, sessionId: p.sessionId }, p.costUsd);
  if (p.llmUsd !== undefined) {
    await recordWithActual({ provider: "elevenlabs_voice", metric: "llm_cost", quantity: 1, unit: "call", model: "agent", providerRef: p.conversationId, sessionId: p.sessionId }, p.llmUsd);
  }
}
