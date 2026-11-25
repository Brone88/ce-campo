/**
 * Spike WhatsApp (Trello #93, fase 3): variabili dinamiche dell'assistente Telnyx quando risponde in chat a un gestore.
 * Solo letture economiche (nessun LLM): `/init` deve rispondere entro 1 s.
 */
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { findUserByWhatsApp } from "./linking";
import { baseVoiceVariables, todayForVoice } from "./templates";
import { chatConversationKey, saveCallToken, setVoiceContext } from "./voice-context";
import { identifyGestoreCaller, structureIdsOfUser } from "./voice-identity";
import { buildAssistantVariables } from "./voice-variables";

export interface ChatInit {
  dynamic_variables: Record<string, string>;
  memory: { conversation_query: string };
}

/** Il gestore dietro un numero WhatsApp: link attivo, altrimenti telefono verificato o contatto di una struttura (come la voce). */
export async function identifyChatGestore(e164: string): Promise<{ userId: string | null; structureIds: string[] } | null> {
  const linked = await findUserByWhatsApp(e164);
  if (linked) {
    const [u] = await db.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, linked)).limit(1);
    // un numero collegato a un account non gestore non diventa mai gestore (niente ripiego sul telefono)
    if (u?.role !== "gestore") return null;
    return { userId: linked, structureIds: [...(await structureIdsOfUser(linked))] };
  }
  const who = await identifyGestoreCaller(e164);
  return who.userId || who.structureIds.length > 0 ? who : null;
}

export async function chatAssistantInit(assistantId: string, e164: string): Promise<ChatInit> {
  // memoria Telnyx: le ultime conversazioni (chiamate e chat) con questo numero
  const memory = { conversation_query: `metadata->telnyx_end_user_target=eq.${e164}&limit=5&order=last_message_at.desc` };
  const who = await identifyChatGestore(e164);
  if (!who) return { dynamic_variables: { ...baseVoiceVariables("chat_unknown"), today: todayForVoice() }, memory };

  // chiave per inizializzazione (nonce): niente idempotenza o contesto condivisi tra conversazioni diverse con lo stesso numero
  const key = `${chatConversationKey(assistantId, e164)}:${randomBytes(6).toString("hex")}`;
  const prepared = await buildAssistantVariables(baseVoiceVariables("chat"), { structureIds: who.structureIds });
  const callToken = randomBytes(32).toString("hex");
  await saveCallToken(callToken, { callControlId: key, result: null });
  await setVoiceContext(key, { gestoreUserId: who.userId, structureIds: who.structureIds });
  return { dynamic_variables: { ...prepared, call_mode: "chat", call_token: callToken }, memory };
}
