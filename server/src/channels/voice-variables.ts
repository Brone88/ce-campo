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

/** Campi (solo nomi) della struttura della chiamata, per il match dei nomi. Nessun dato di giocatori. */
export async function structureVariables(callControlId: string, existing: Record<string, string>): Promise<Record<string, string>> {
  const ctx = await getVoiceContext(callControlId);
  let ids = ctx?.structureIds ?? [];
  if (ctx?.outboxId) {
    const [row] = await db.select({ s: schema.notificationsOutbox.structureId }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, ctx.outboxId)).limit(1);
    if (row?.s) ids = [row.s];
  }
  if (ids.length === 0) return {};
  const structures = await db.select({ id: schema.structures.id, name: schema.structures.name }).from(schema.structures).where(inArray(schema.structures.id, ids));
  const fields = await db
    .select({ name: schema.fields.name })
    .from(schema.fields)
    .where(and(inArray(schema.fields.structureId, ids), eq(schema.fields.status, "active")));
  // a check call lists the wanted candidates of its check only (wanted, else live): never every field of every format
  let checkPool: string[] | undefined;
  if (ctx?.outboxId) {
    const [ob] = await db.select({ p: schema.notificationsOutbox.payload }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, ctx.outboxId)).limit(1);
    const checkId = (ob?.p as { checkId?: string } | null)?.checkId;
    if (checkId) checkPool = (await checkPoolOf(checkId))?.pool.map((c) => c.name) ?? [];
  }
  const out: Record<string, string> = { fields_list: (checkPool ?? fields.map((f) => f.name)).join(", ") };
  if (!existing.structure_name && structures.length === 1) out.structure_name = structures[0]!.name;
  return out;
}

/**
 * Variabili dinamiche complete della chiamata (con `call_token` e `today`), calcolate una volta e salvate nel contesto.
 * Chiamate in uscita: le prepara il dispatcher subito dopo la composizione, mentre squilla; alla risposta `onAnswered`
 * le rilegge con una query e le passa ad `ai_assistant_start`. Chiamate in ingresso: le prepara `onInitiated` prima
 * di rispondere. `/init` le rilegge e basta, così risponde subito e con lo stesso token.
 * Una chiamata in uscita senza le sue variabili è un errore (mai i default «inbound» su una chiamata nostra).
 */
export async function prepareAssistantVariables(callControlId: string, outboxId?: string): Promise<Record<string, string>> {
  const ctx = await getVoiceContext(callControlId);
  if (ctx?.assistantVariables) return ctx.assistantVariables;
  const callOutboxId = ctx?.outboxId ?? outboxId;
  if (callOutboxId && !ctx?.variables) throw new Error("outbound call without voice variables");
  const variables = ctx?.variables ?? baseVoiceVariables("inbound");
  let extra: Record<string, string> = {};
  try {
    extra = await structureVariables(callControlId, variables);
  } catch (e) {
    // i template portano già i dati essenziali: senza l'elenco campi la chiamata resta corretta
    console.error("[voice] structureVariables failed:", (e as Error).message);
  }
  const callToken = randomBytes(32).toString("hex");
  await saveCallToken(callToken, { callControlId, outboxId: callOutboxId, result: null });
  const all = { ...variables, ...extra, today: todayForVoice(), call_token: callToken };
  await setVoiceContext(callControlId, { assistantVariables: all });
  return all;
}
