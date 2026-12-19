/**
 * Adattatore temporaneo: stesso comportamento di legacy/services/ai-orchestrator.js (nessun tool),
 * ma con prompt dal brand, conversazione persistita in `conversations` e consumi misurati.
 */
import { brand, env, features } from "../config/env";
import { db, schema } from "../db/client";
import { loadMemory, personKey, saveMemoryConversation } from "../agent/memory";
import { createConversation, createResponse } from "../metering/providers/openai";
import type { InboundText, InboundTextResult } from "./inbound";
import { inConversation } from "./ops";

const tails = new Map<string, Promise<unknown>>();

function instructions(): string {
  return [
    `Sei ${brand.agentNameMid}, l'assistente di ${brand.serviceName}, un servizio per la prenotazione di campi sportivi.`,
    "Questa è una demo. Rispondi in italiano, in modo breve e naturale.",
    "Interpreta ciò che vuole l'utente e porta avanti la conversazione facendo una domanda utile per arrivare a una prenotazione.",
    "Per ora NON puoi realmente verificare disponibilità e NON puoi confermare prenotazioni.",
  ].join("\n");
}

async function conversationFor(m: InboundText): Promise<string> {
  // la memoria è una per persona e ruolo (D76), condivisa con l'agente vero
  const role = m.user.role === "gestore" ? "gestore" : "player";
  const memory = await loadMemory(m.user.id, role, { drop: true });
  await db
    .insert(schema.conversations)
    .values({ channel: m.channel, externalKey: m.externalKey, userId: m.user.id, role: m.user.role })
    .onConflictDoUpdate({ target: [schema.conversations.channel, schema.conversations.externalKey], set: { lastActivityAt: new Date() } });
  if (memory.openaiConversationId) return memory.openaiConversationId;
  const openaiId = await createConversation({ channel: m.channel, userId: m.user.id, conversationId: `${m.channel}:${m.externalKey}` });
  await saveMemoryConversation(null, m.user.id, role, openaiId);
  return openaiId;
}

export function legacyAgentReply(m: InboundText): Promise<InboundTextResult> {
  const key = personKey(m.user.id);
  const run = async (): Promise<InboundTextResult> => {
    if (!features.providers.openai) return { text: null };
    return inConversation({ userId: m.user.id, actorRole: m.user.role, channel: m.channel }, async () => {
      const conv = await conversationFor(m);
      const response = await createResponse({
        model: env.OPENAI_DELEGATION_MODEL,
        instructions: instructions(),
        conversation: conv,
        input: [{ role: "user", content: m.text }],
      });
      return { text: response.output_text ?? "" };
    });
  };
  const prev = tails.get(key) ?? Promise.resolve();
  const current = prev.catch(() => undefined).then(run);
  const settled = current.then(() => undefined, () => undefined);
  tails.set(key, settled);
  void settled.then(() => {
    if (tails.get(key) === settled) tails.delete(key);
  });
  return current;
}
