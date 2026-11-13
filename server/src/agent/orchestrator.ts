/**
 * Orchestratore della conversazione (task 4). Un turno e:
 *  - un'AZIONE di widget / una risposta numerica: eseguita in modo deterministico, senza modello;
 *  - un TESTO: ciclo Responses con strumenti (max MAX_ROUNDS giri), dove le conferme sono gate lato server.
 * I turni della stessa conversazione sono serializzati. Tutto passa da src/metering/providers/openai.ts.
 */
import { and, count, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { ChatActionInput, ChatWidget } from "@cecampo/shared";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { bus } from "../domain";
import { createConversation, deleteConversation } from "../metering/providers/openai";
import { authKeyOf, executeCommand } from "./commands";
import { buildInstructions } from "./prompt";
import { loadAgentUser } from "./queries";
import { addMessage, listMessages, loadConversation, resetConversation, saveOpenAIConversationId, saveScope, type AgentChannel, type NumberedOption, type StoredMessage } from "./state";
import { openaiTools, callTool } from "./tools";
import { makeTurn, TurnMeter, type AgentUser, type TurnCtx } from "./turn";
import { renderForText, validateWidgets } from "./widgets";

export const MAX_ROUNDS = 6;

export type TurnInput = { text: string } | { actionId: string; input?: ChatActionInput };

export interface TurnResult {
  /** Messaggio dell'utente (solo testo/azione registrata) e dell'assistente. */
  messages: StoredMessage[];
  /** Testo gia degradato per i canali senza widget. */
  plainText: string;
  conversationId: string;
}

const tails = new Map<string, Promise<unknown>>();

/** Serializza i turni della stessa conversazione (coda per canale+chiave). */
function enqueue<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const current = prev.catch(() => undefined).then(run);
  const settled = current.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, settled);
  void settled.then(() => {
    if (tails.get(key) === settled) tails.delete(key);
  });
  return current;
}

const NEGATION = /(?<![\p{L}])(no|non|ma|per[oò]|cambia|cambiare|invece|modifica|modificare|aspetta|annulla|stop)(?![\p{L}])/iu;
const AFFIRMATIVE = /^\s*(s[iì]|certo|ok|okay|va bene|autorizzo|confermo|conferma|procedi|avvia|vai|perfetto|esatto|yes|d'accordo)(?![\p{L}])/iu;

/** «sì», «ok, autorizzo», «sì avvia pure»: affermativo breve e senza correzioni. */
export function isAffirmative(text: string): boolean {
  const t = text.trim();
  return t.length <= 40 && AFFIRMATIVE.test(t) && !NEGATION.test(t);
}

const NUMBER_ONLY = /^\s*(\d{1,2})\s*[.)]?\s*$/;

async function labelOfAction(convId: string, actionId: string): Promise<string | null> {
  const { messages } = await listMessages(convId, { limit: 40 });
  for (const m of [...messages].reverse()) {
    for (const w of m.widgets) {
      const hit = collectActions(w).find((a) => a.id === actionId);
      if (hit) return hit.label;
    }
  }
  return null;
}

function collectActions(w: ChatWidget) {
  switch (w.type) {
    case "actions":
    case "transcript":
      return w.actions;
    case "result_card":
      return w.actions ?? [];
    case "recap":
      return [...w.mode.options, ...w.actions];
    case "interval_picker":
      return w.actions;
    default:
      return [];
  }
}

export interface HandleTurnParams {
  userId: string;
  role: "player" | "gestore";
  channel: AgentChannel;
  externalKey: string;
  input: TurnInput;
  now?: Date;
}

export function handleTurn(p: HandleTurnParams): Promise<TurnResult> {
  return enqueue(`${p.channel}:${p.externalKey}`, () => runTurn(p));
}

/** Comando testuale «/nuova»: riparte da una conversazione vuota (stesso effetto del pulsante della PWA). */
const NEW_SESSION = /^\/nuova$/i;

/**
 * Nuova sessione: cancella messaggi e stato della conversazione. Passa dalla stessa coda dei turni, cosi un turno in
 * corso non riscrive lo stato dopo la cancellazione. Con `confirm` lascia il solo messaggio di conferma dell'assistente.
 */
export function resetChat(p: { userId: string; role: "player" | "gestore"; channel: AgentChannel; externalKey: string; confirm?: boolean }): Promise<TurnResult> {
  return enqueue(`${p.channel}:${p.externalKey}`, () => runReset(p));
}

async function runReset(p: { userId: string; role: "player" | "gestore"; channel: AgentChannel; externalKey: string; confirm?: boolean }): Promise<TurnResult> {
  const user = await loadAgentUser(p.userId, p.role);
  if (!user) throw Object.assign(new Error("user_not_found"), { status: 404 });
  const conv = await loadConversation(p.channel, p.externalKey, user);
  const remoteId = conv.openaiConversationId;
  await resetConversation(conv.id);
  if (remoteId) await deleteConversation(remoteId);
  const messages: StoredMessage[] = [];
  let plainText = "";
  if (p.confirm) {
    plainText = makeTurn({ user, channel: p.channel, conv }).c.text.newSession(user.role);
    // nella PWA la cronologia resta vuota (come col pulsante): la conferma serve solo ai canali testuali
    if (p.channel !== "pwa") messages.push(await addMessage(conv.id, "assistant", plainText));
  }
  bus.publish({ type: "chat.message", userId: user.id, conversationId: conv.id });
  return { messages, plainText, conversationId: conv.id };
}

async function runTurn(p: HandleTurnParams): Promise<TurnResult> {
  if ("text" in p.input && NEW_SESSION.test(p.input.text.trim())) return runReset({ ...p, confirm: true });
  const user = await loadAgentUser(p.userId, p.role);
  if (!user) throw Object.assign(new Error("user_not_found"), { status: 404 });
  const conv = await loadConversation(p.channel, p.externalKey, user);
  const t = makeTurn({ user, channel: p.channel, conv, now: p.now });
  const out: StoredMessage[] = [];

  let userText: string;
  let assistantText = "";
  /** Le azioni eseguite senza modello vanno raccontate al modello al turno successivo. */
  let deterministic = false;

  if ("actionId" in p.input) {
    const pending = conv.scope.pending[p.input.actionId];
    userText = (await labelOfAction(conv.id, p.input.actionId)) ?? "…";
    out.push(await addMessage(conv.id, "user", userText));
    if (!pending) {
      assistantText = t.c.text.stale;
    } else {
      deterministic = true;
      assistantText = await runPending(t, p.input.actionId, p.input.input);
    }
  } else {
    userText = p.input.text;
    out.push(await addMessage(conv.id, "user", userText));
    const numbered = NUMBER_ONLY.exec(userText);
    const opt = numbered ? conv.scope.last?.options.find((o) => o.n === Number(numbered[1])) : undefined;
    if (opt?.text) {
      // suggerimento testuale numerato: equivale a scrivere quel testo
      assistantText = await guardedModelTurn(t, opt.text);
    } else if (opt && conv.scope.pending[opt.actionId]) {
      deterministic = true;
      assistantText = await runPending(t, opt.actionId);
    } else {
      markConfirmation(t, userText);
      assistantText = await guardedModelTurn(t, userText);
    }
  }

  const widgets = validateWidgets(t.widgets);
  const rendered = renderForText(assistantText, widgets, conv.scope.pending);
  // un turno bloccato dal tetto non ha proposto nulla: le opzioni numerate precedenti restano valide
  if (!unproposed.has(t)) conv.scope.last = { options: rendered.options };
  if (deterministic) conv.scope.notes = [...conv.scope.notes, ...t.notes].slice(-8);
  // oltre il primo messaggio bloccato di un periodo l’agente tace: resta solo il messaggio dell'utente
  if (!silenced.has(t)) out.push(await addMessage(conv.id, "assistant", assistantText || null, widgets));
  await saveScope(conv);
  bus.publish({ type: "chat.message", userId: user.id, conversationId: conv.id });
  return { messages: out, plainText: silenced.has(t) ? "" : rendered.text, conversationId: conv.id };
}

/** Esegue un'azione salvata: il click e la conferma esplicita per il suo comando. */
async function runPending(t: TurnCtx, actionId: string, input?: ChatActionInput): Promise<string> {
  const pending = t.conv.scope.pending[actionId]!;
  const key = authKeyOf(pending.command, pending.args);
  if (key) t.authorized.add(key);
  try {
    const r = await executeCommand(t, pending.command, pending.args, { actionId, input });
    return r.text;
  } catch (e) {
    console.error("[agent] command failed:", pending.command, (e as Error).message);
    return t.c.text.error;
  }
}

/**
 * «sì» in chat: conferma l'unica azione "yes" dell'ultimo messaggio. Con piu azioni "yes" (es. piu proposte
 * disponibili) non conferma nulla: l'utente deve toccare o rispondere col numero.
 */
function markConfirmation(t: TurnCtx, text: string): void {
  if (!isAffirmative(text)) return;
  const yes = (t.conv.scope.last?.options ?? []).filter((o: NumberedOption) => o.yes && t.conv.scope.pending[o.actionId]);
  if (yes.length !== 1) return;
  const p = t.conv.scope.pending[yes[0]!.actionId]!;
  const key = authKeyOf(p.command, p.args);
  if (key) t.authorized.add(key);
}

async function ensureOpenAIConversation(t: TurnCtx): Promise<string> {
  if (t.conv.openaiConversationId) return t.conv.openaiConversationId;
  const id = await t.meter.run(() =>
    createConversation({ channel: t.channel, userId: t.user.id, conversationId: t.conv.id }),
  );
  await saveOpenAIConversationId(t.conv, id);
  return id;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Dove registrare l'audit di un blocco (la riga e scritta nella stessa transazione della decisione). */
interface BlockAudit {
  role: "player" | "gestore";
  conversationId: string;
  channel: string;
}

/**
 * Tetto di turni col modello per account (somma di tutti i canali e conversazioni): finestre mobili di 1 ora e 24 ore.
 * Conteggio, inserimento e decisione sull'avviso sono serializzati per utente (lock advisory di transazione).
 * Ritorna null se il turno e ammesso (e registrato); altrimenti la finestra superata e `notify`: l'avviso va dato solo
 * al primo messaggio bloccato di un «periodo di blocco» (finisce quando un turno col modello torna ammesso), poi
 * l’agente tace. L'avviso e tracciato dall'audit `agent.turn.rate_limited`, scritto proprio quando e dato.
 * I turni deterministici non passano di qui.
 * Un turno che poi fallisce dopo la prenotazione consuma comunque la quota (voluto: scoraggia i tentativi a raffica).
 */
export async function reserveModelTurn(
  userId: string,
  audit?: BlockAudit,
  clock: () => Date = () => new Date(),
): Promise<{ hit: "hour" | "day"; notify: boolean } | null> {
  const turns = schema.agentModelTurns;
  const events = schema.eventsAudit;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"agent_model_turns:" + userId}))`);
    // l'orologio si legge DOPO il lock: l'ordine di acquisizione del lock coincide con l'ordine dei timestamp
    const now = clock();
    const since = new Date(now.getTime() - DAY_MS);
    const hourAgo = new Date(now.getTime() - HOUR_MS);
    const [row] = await tx
      .select({
        day: count(),
        hour: sql<number>`count(*) filter (where ${turns.createdAt} >= ${hourAgo.toISOString()})`.mapWith(Number),
      })
      .from(turns)
      .where(and(eq(turns.userId, userId), gte(turns.createdAt, since)));
    // il tetto orario vince nella segnalazione: e la finestra che si libera prima
    const hit = (row?.hour ?? 0) >= env.AGENT_TURNS_PER_HOUR ? "hour" : (row?.day ?? 0) >= env.AGENT_TURNS_PER_DAY ? "day" : null;
    if (!hit) {
      await tx.insert(turns).values({ userId, createdAt: now });
      // pulizia opportunistica delle righe che non servono piu a nessuna finestra
      await tx.delete(turns).where(and(eq(turns.userId, userId), lt(turns.createdAt, new Date(now.getTime() - 2 * DAY_MS))));
      return null;
    }
    // avviso gia dato in questo periodo di blocco? (audit uguale o successivo all'ultimo turno ammesso, o qualunque se non ce ne sono;
    // a pari timestamp l'audit e per forza dopo, perche l'orologio e letto sotto lock)
    const [last] = await tx.select({ at: sql<Date | null>`max(${turns.createdAt})` }).from(turns).where(eq(turns.userId, userId));
    const [given] = await tx
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.type, "agent.turn.rate_limited"), eq(events.actorUserId, userId), last?.at ? gte(events.createdAt, new Date(last.at)) : undefined))
      .limit(1);
    if (given) return { hit, notify: false };
    // un errore dell'audit non decide la risposta: si logga e l'avviso parte comunque. Se l'inserimento fallisce in modo
    // persistente l'avviso parte a ogni messaggio bloccato (non un solo doppione): il fail-open e accettato
    try {
      await tx.transaction(async (sp) => {
        await sp.insert(events).values({
          type: "agent.turn.rate_limited",
          actorUserId: userId,
          actorRole: audit?.role,
          entityType: audit ? "conversation" : undefined,
          entityId: audit?.conversationId,
          payload: { window: hit, channel: audit?.channel },
          createdAt: now,
        });
      });
    } catch (e) {
      console.error("[agent] rate-limit audit failed:", (e as Error).message);
    }
    return { hit, notify: true };
  });
}

/** Turni chiusi dal tetto (o da un errore del controllo): non toccano le opzioni numerate dell'ultimo messaggio. */
const unproposed = new WeakSet<TurnCtx>();
/** Turni bloccati oltre il primo del periodo: nessun messaggio dell'assistente. */
const silenced = new WeakSet<TurnCtx>();

/** Turno col modello dietro al tetto per account: oltre il tetto non chiama il modello. */
async function guardedModelTurn(t: TurnCtx, text: string): Promise<string> {
  let res: Awaited<ReturnType<typeof reserveModelTurn>>;
  try {
    res = await reserveModelTurn(t.user.id, { role: t.user.role, conversationId: t.conv.id, channel: t.channel });
  } catch (e) {
    console.error("[agent] turn cap check failed:", (e as Error).message);
    unproposed.add(t);
    return t.c.text.error;
  }
  if (res) {
    unproposed.add(t);
    if (!res.notify) {
      silenced.add(t);
      return "";
    }
    return t.c.text.rateLimited;
  }
  return modelTurn(t, text);
}

async function modelTurn(t: TurnCtx, text: string): Promise<string> {
  try {
    const conversation = await ensureOpenAIConversation(t);
    const instructions = await buildInstructions(t);
    const tools = openaiTools(t.user.role);
    t.conv.scope.notes = []; // le note sono ora nelle istruzioni
    let input: unknown[] = [{ role: "user", content: text }];
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const res = await t.meter.model({
        model: env.OPENAI_DELEGATION_MODEL,
        instructions,
        conversation,
        input,
        tools,
        parallel_tool_calls: false,
        truncation: "auto",
        max_output_tokens: 2500,
      });
      const calls = (res.output ?? []).filter((o: { type?: string }) => o.type === "function_call") as Array<{
        call_id: string;
        name: string;
        arguments: string;
      }>;
      if (calls.length === 0) return (res.output_text ?? "").trim();
      const outputs: unknown[] = [];
      for (const c of calls) {
        const result = await callTool(t, c.name, c.arguments);
        outputs.push({ type: "function_call_output", call_id: c.call_id, output: JSON.stringify(result) });
      }
      input = outputs;
    }
    return t.c.text.error;
  } catch (e) {
    console.error("[agent] model turn failed:", (e as Error).message);
    const code = (e as { code?: string }).code;
    return code === "not_configured" ? t.c.text.notEnabled : t.c.text.error;
  }
}

export type { AgentUser };

/** Cronologia PWA (paginata): messaggi in ordine cronologico. */
export async function chatHistory(
  user: { id: string; role: "player" | "gestore" },
  opts: { before?: Date; limit?: number },
) {
  const au = await loadAgentUser(user.id, user.role);
  if (!au) throw Object.assign(new Error("user_not_found"), { status: 404 });
  const conv = await loadConversation("pwa", au.id, au);
  const { messages, hasMore } = await listMessages(conv.id, opts);
  return { messages, nextBefore: hasMore && messages[0] ? messages[0].createdAt : null };
}

/** Ultimo messaggio dell'assistente nella conversazione, utile ai test. */
export async function lastAssistantMessage(convId: string) {
  const [row] = await db
    .select()
    .from(schema.chatMessages)
    .where(eq(schema.chatMessages.conversationId, convId))
    .orderBy(desc(schema.chatMessages.createdAt))
    .limit(1);
  return row;
}

/** Trascrizione di un messaggio vocale (UC02): misurata nell'operazione del turno, audio mai conservato. */
export async function transcribeForUser(
  user: { id: string; role: "player" | "gestore" },
  file: File,
  transcribe: (f: File) => Promise<{ text: string }>,
): Promise<string> {
  const au = await loadAgentUser(user.id, user.role);
  if (!au) throw Object.assign(new Error("user_not_found"), { status: 404 });
  const meter = new TurnMeter(au, "pwa");
  const r = await meter.run(() => transcribe(file));
  return r.text.trim();
}
