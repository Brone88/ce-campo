/**
 * Variabili dinamiche dell'assistente vocale (Trello #68): calcolate prima della risposta e passate nel comando
 * `ai_assistant_start`, così la chiamata non dipende dal webhook `/init` e dal suo timeout di 1500 ms.
 */
import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { liveCandidates, wantedCandidates } from "../domain/slots";
import { baseVoiceVariables, todayForVoice } from "./templates";
import { getVoiceContext, saveCallToken, setVoiceContext } from "./voice-context";

/**
 * The fields a check call is about: the wanted candidates, or the live ones when nobody wants any (the same pool
 * `answerCheck` uses). Null when the check is not open.
 */
export async function checkPoolOf(checkId: string) {
  const [check] = await db.select().from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId)).limit(1);
  if (!check || check.status !== "CHECKING") return null;
  return db.transaction(async (tx) => {
    const live = await liveCandidates(tx, check);
    const wanted = await wantedCandidates(tx, check, live);
    return { check, live, pool: wanted.length > 0 ? wanted : live };
  });
}

/** Da dove si ricava la struttura: la notifica della chiamata in uscita, oppure le strutture del chiamante. */
export interface VoiceSource {
  outboxId?: string;
  structureIds?: string[];
}

/** Campi (solo nomi) della struttura della chiamata, per il match dei nomi. Nessun dato di giocatori. */
export async function structureVariables(src: VoiceSource, existing: Record<string, string>): Promise<Record<string, string>> {
  let ids = src.structureIds ?? [];
  let checkId: string | undefined;
  if (src.outboxId) {
    const [row] = await db
      .select({ s: schema.notificationsOutbox.structureId, p: schema.notificationsOutbox.payload })
      .from(schema.notificationsOutbox)
      .where(eq(schema.notificationsOutbox.id, src.outboxId))
      .limit(1);
    if (row?.s) ids = [row.s];
    checkId = (row?.p as { checkId?: string } | null)?.checkId;
  }
  if (ids.length === 0) return {};
  const structures = await db.select({ id: schema.structures.id, name: schema.structures.name }).from(schema.structures).where(inArray(schema.structures.id, ids));
  const fields = await db
    .select({ name: schema.fields.name })
    .from(schema.fields)
    .where(and(inArray(schema.fields.structureId, ids), eq(schema.fields.status, "active")));
  // a check call lists the wanted candidates of its check only (wanted, else live): never every field of every format
  const checkPool = checkId ? ((await checkPoolOf(checkId))?.pool.map((c) => c.name) ?? []) : undefined;
  const out: Record<string, string> = { fields_list: (checkPool ?? fields.map((f) => f.name)).join(", ") };
  if (!existing.structure_name && structures.length === 1) out.structure_name = structures[0]!.name;
  return out;
}

/**
 * Variabili complete tranne il token (che si lega al `call_control_id`): si calcolano anche PRIMA di comporre il numero.
 * Un errore sull'elenco campi non blocca: i template portano già i dati essenziali.
 */
export async function buildAssistantVariables(variables: Record<string, string>, src: VoiceSource): Promise<Record<string, string>> {
  let extra: Record<string, string> = {};
  try {
    extra = await structureVariables(src, variables);
  } catch (e) {
    console.error("[voice] structureVariables failed:", (e as Error).message);
  }
  return { ...variables, ...extra, today: todayForVoice() };
}

/** Lega le variabili già pronte alla chiamata: crea il token e le salva nel contesto (una scrittura dopo la composizione). */
export async function bindAssistantVariables(callControlId: string, outboxId: string | undefined, prepared: Record<string, string>): Promise<Record<string, string>> {
  const callToken = randomBytes(32).toString("hex");
  await saveCallToken(callToken, { callControlId, outboxId, result: null });
  const all = { ...prepared, call_token: callToken };
  await setVoiceContext(callControlId, { assistantVariables: all });
  return all;
}

/**
 * Variabili dinamiche complete della chiamata (con `call_token` e `today`), salvate nel contesto.
 * Chiamate in uscita: il dispatcher le calcola PRIMA di comporre il numero e le lega alla chiamata subito dopo; alla
 * risposta `onAnswered` le rilegge e le passa ad `ai_assistant_start`. Chiamate in ingresso: le prepara `onInitiated`
 * prima di rispondere. `/init` le rilegge e basta, così risponde subito e con lo stesso token. Qui si calcolano solo
 * se mancano. Una chiamata in uscita senza le sue variabili è un errore (mai i default «inbound» su una chiamata nostra).
 */
export async function prepareAssistantVariables(callControlId: string, outboxId?: string): Promise<Record<string, string>> {
  const ctx = await getVoiceContext(callControlId);
  if (ctx?.assistantVariables) return ctx.assistantVariables;
  const callOutboxId = ctx?.outboxId ?? outboxId;
  if (callOutboxId && !ctx?.variables) throw new Error("outbound call without voice variables");
  const variables = ctx?.variables ?? baseVoiceVariables("inbound");
  const prepared = await buildAssistantVariables(variables, { outboxId: callOutboxId, structureIds: ctx?.structureIds });
  return bindAssistantVariables(callControlId, callOutboxId, prepared);
}
