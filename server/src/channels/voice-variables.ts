/**
 * Variabili dinamiche dell'assistente vocale (Trello #68): calcolate prima della risposta e passate nel comando
 * `ai_assistant_start`, così la chiamata non dipende dal webhook `/init` e dal suo timeout di 1500 ms.
 */
import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { liveCandidates, wantedCandidates } from "../domain/slots";
import { brand } from "../config/env";
import { pendingChecks } from "../agent/queries";
import { PLACE_MAX, cleanText } from "../agent/untrusted";
import { spoken } from "./voice-calendar";
import { CHAT_SIDE_CHANNELS, formatForVoice, recentActions } from "./recent-actions";
import { baseVoiceVariables, renderNotification, todayForVoice } from "./templates";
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

/**
 * Campi (solo nomi) della struttura della chiamata, per il match dei nomi. Nessun dato di giocatori.
 * Chiamata di verifica con verifica aperta: `fields_list`, `question` e `opening_line` si ricalcolano qui dal pool fresco
 * (il payload dell'outbox può essere vecchio: la chiamata può attendere ore la sua finestra). Con un solo campo possibile
 * la domanda lo nomina, così un «sì» non richiede altro (Trello #74): in `ask` solo con un solo candidato libero (un «no»
 * segna occupati tutti i liberi, quindi con più campi non se ne nomina nessuno), in `choose_field` con un solo campo voluto.
 */
export async function structureVariables(src: VoiceSource, existing: Record<string, string>): Promise<Record<string, string>> {
  let ids = src.structureIds ?? [];
  let checkId: string | undefined;
  let payload: Record<string, unknown> = {};
  if (src.outboxId) {
    const [row] = await db
      .select({ s: schema.notificationsOutbox.structureId, p: schema.notificationsOutbox.payload })
      .from(schema.notificationsOutbox)
      .where(eq(schema.notificationsOutbox.id, src.outboxId))
      .limit(1);
    if (row?.s) ids = [row.s];
    payload = (row?.p as Record<string, unknown> | null) ?? {};
    checkId = typeof payload.checkId === "string" ? payload.checkId : undefined;
  }
  if (ids.length === 0) return {};
  const structures = await db.select({ id: schema.structures.id, name: schema.structures.name }).from(schema.structures).where(inArray(schema.structures.id, ids));
  const fields = await db
    .select({ name: schema.fields.name })
    .from(schema.fields)
    .where(and(inArray(schema.fields.structureId, ids), eq(schema.fields.status, "active")));
  // a check call lists the wanted candidates of its check only (wanted, else live): never every field of every format
  const open = checkId ? await checkPoolOf(checkId) : null;
  const checkPool = checkId ? (open?.pool.map((c) => c.name) ?? []) : undefined;
  const out: Record<string, string> = { fields_list: (checkPool ?? fields.map((f) => f.name)).map((n) => cleanText(n, PLACE_MAX)).join(", ") };
  if (open) {
    // all the active fields of the check's format, for «su tutti i campi» of a free alternative interval (Trello #99)
    const sameFormat = await db
      .select({ name: schema.fields.name })
      .from(schema.fields)
      .where(and(eq(schema.fields.structureId, open.check.structureId), eq(schema.fields.footballType, open.check.footballType), eq(schema.fields.status, "active")));
    out.format_fields_list = sameFormat.map((f) => cleanText(f.name, PLACE_MAX)).join(", ");
    const phase = open.check.yesAt ? "choose_field" : "ask";
    const only = phase === "ask" ? (open.live.length === 1 ? open.live[0] : undefined) : open.pool.length === 1 ? open.pool[0] : undefined;
    const v = renderNotification(
      "check.fallback_call",
      { ...payload, fieldsList: out.fields_list, phase, ...(only ? { singleField: only.name } : {}) },
      brand,
    ).voiceVariables;
    out.question = v.question!;
    out.opening_line = v.opening_line!;
  }
  if (!existing.structure_name && structures.length === 1) out.structure_name = cleanText(structures[0]!.name, PLACE_MAX);
  return out;
}

/**
 * Variabili complete tranne il token (che si lega al `call_control_id`): si calcolano anche PRIMA di comporre il numero.
 * Un errore sull'elenco campi non blocca: i template portano già i dati essenziali.
 */
export async function buildAssistantVariables(variables: Record<string, string>, src: VoiceSource): Promise<Record<string, string>> {
  // le due letture partono insieme: le azioni recenti non allungano l'attesa
  const structure = structureVariables(src, variables).catch((e: Error) => {
    console.error("[voice] structureVariables failed:", e.message);
    return {} as Record<string, string>;
  });
  const recent = !src.outboxId && src.structureIds?.length ? recentActionsVariable(src.structureIds) : Promise.resolve("");
  const checks = pendingChecksVariable(variables, src);
  const [extra, recentActionsText, pendingChecksText] = await Promise.all([structure, recent, checks]);
  return {
    ...variables,
    ...extra,
    ...(recentActionsText ? { recent_actions: recentActionsText } : {}),
    ...(pendingChecksText ? { pending_checks: pendingChecksText } : {}),
    today: todayForVoice(),
  };
}

const PENDING_CHECKS_TIMEOUT_MS = 400;
const PENDING_CHECKS_MAX = 3;
const TZ = "Europe/Rome";

/** «calcio a 5 sabato 20 dicembre dalle 19 alle 20:30» nel fuso della struttura: solo formato, giorno e ora, mai dati di giocatori. */
export function formatPendingCheck(c: { footballType: number; startAt: Date; endAt: Date }, tz: string = TZ): string {
  const day = new Intl.DateTimeFormat("it-IT", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(c.startAt);
  return `calcio a ${c.footballType} ${day} dalle ${spoken(c.startAt, tz)} alle ${spoken(c.endAt, tz, true)}`;
}

/**
 * `pending_checks` (Trello #136): fino a 3 verifiche di disponibilità in attesa delle strutture del gestore, ESCLUSA quella della chiamata
 * stessa, così il gestore può rispondere a voce anche alle altre. Solo per chiamate con un gestore riconosciuto (mai per il giocatore di
 * uno spostamento). Ha il suo try/catch e un tetto di 400 ms: un ritardo o un errore danno "".
 */
async function pendingChecksVariable(variables: Record<string, string>, src: VoiceSource): Promise<string> {
  if (variables.callee_role === "player") return "";
  let timer: NodeJS.Timeout | undefined;
  try {
    const read = (async () => {
      let ids = src.structureIds ?? [];
      let currentCheckId: string | undefined;
      if (src.outboxId) {
        const [row] = await db
          .select({ s: schema.notificationsOutbox.structureId, p: schema.notificationsOutbox.payload })
          .from(schema.notificationsOutbox)
          .where(eq(schema.notificationsOutbox.id, src.outboxId))
          .limit(1);
        if (row?.s) ids = [row.s];
        const cid = (row?.p as { checkId?: unknown } | null)?.checkId;
        currentCheckId = typeof cid === "string" ? cid : undefined;
      }
      if (ids.length === 0) return "";
      const rows = (await pendingChecks(ids)).filter((c) => c.id !== currentCheckId).slice(0, PENDING_CHECKS_MAX);
      const tzRows = await db.select({ id: schema.structures.id, tz: schema.structures.timezone }).from(schema.structures).where(inArray(schema.structures.id, ids));
      const tzOf = new Map(tzRows.map((s) => [s.id, s.tz]));
      return rows.map((c) => formatPendingCheck(c, tzOf.get(c.structureId))).join("; ");
    })().catch((e: Error) => {
      console.error("[voice] pending_checks failed:", e.message);
      return "";
    });
    const limit = new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        console.error("[voice] pending_checks timeout");
        resolve("");
      }, PENDING_CHECKS_TIMEOUT_MS);
    });
    return await Promise.race([read, limit]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const RECENT_ACTIONS_TIMEOUT_MS = 400;

/**
 * `recent_actions` (D38): azioni dei gestori fatte in chat o dall'app, solo azione, campo, giorno e ora. Ha il suo
 * try/catch e un tetto di 400 ms: un ritardo o un errore danno "" e non toccano `fields_list`.
 */
async function recentActionsVariable(structureIds: string[]): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const read = recentActions({ structureIds, channels: CHAT_SIDE_CHANNELS }).then((a) => formatForVoice(a, structureIds.length > 1)).catch((e: Error) => {
      console.error("[voice] recent_actions failed:", e.message);
      return "";
    });
    const limit = new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        console.error("[voice] recent_actions timeout");
        resolve("");
      }, RECENT_ACTIONS_TIMEOUT_MS);
    });
    return await Promise.race([read, limit]);
  } catch (e) {
    console.error("[voice] recent_actions failed:", (e as Error).message);
    return "";
  } finally {
    if (timer) clearTimeout(timer);
  }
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
