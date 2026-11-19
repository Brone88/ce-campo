/**
 * Orchestratore della conversazione (task 4). Un turno e:
 *  - un'AZIONE di widget / una risposta numerica: eseguita in modo deterministico, senza modello;
 *  - un TESTO: ciclo Responses con strumenti (max MAX_ROUNDS giri), dove le conferme sono gate lato server.
 * I turni della stessa conversazione sono serializzati. Tutto passa da src/metering/providers/openai.ts.
 */
import { and, count, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { ChatActionInput, ChatCommand, ChatWidget } from "@cecampo/shared";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { bus } from "../domain";
import { addConversationItems, createConversation, deleteConversation } from "../metering/providers/openai";
import { authKeyOf, dropConsumed, executeCommand } from "./commands";
import { buildInstructions } from "./prompt";
import { loadAgentUser } from "./queries";
import { addMessage, listMessages, newId, loadConversation, resetConversation, saveOpenAIConversationId, saveScope, type AgentChannel, type AgentScope, type NumberedOption, type StoredMessage } from "./state";
import { openaiTools, callTool } from "./tools";
import { makeTurn, TurnMeter, type AgentUser, type TurnCtx } from "./turn";
import { renderForText, validateWidgets } from "./widgets";

export const MAX_ROUNDS = 6;

/**
 * Tocco su un bottone di un template WhatsApp (avviso non rispecchiato in chat: nessuna azione salvata). Lo costruisce il
 * server, mai l'utente: `label` è il testo del bottone (messaggio utente salvato); con `command` il tocco è la conferma
 * esplicita ed esegue il comando in modo deterministico, con `idempotencyKey` stabile per messaggio; senza `command` è
 * un normale turno col modello, a cui `context` spiega a quale avviso si risponde.
 */
export interface TapInput {
  label: string;
  command?: ChatCommand;
  args?: Record<string, unknown>;
  context?: string;
  idempotencyKey?: string;
}

export type TurnInput = { text: string } | { actionId: string; input?: ChatActionInput } | { tap: TapInput };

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

/**
 * Etichetta di un'azione e id delle sorelle: le altre azioni dello STESSO widget (un messaggio puo avere piu gruppi
 * indipendenti, es. sì/no per ogni riga di verifica). Prima i dati della pending (`label`, `group`); la lettura dei
 * messaggi resta di ripiego per le pending salvate prima che avessero questi campi. Da chiamare prima di eseguire il
 * comando, che crea nuove azioni.
 */
async function findAction(convId: string, scope: AgentScope, actionId: string): Promise<{ label: string; siblingIds: string[] } | null> {
  const own = scope.pending[actionId];
  if (own?.label && own.group) {
    const siblingIds = Object.entries(scope.pending)
      .filter(([id, p]) => id !== actionId && p.group === own.group)
      .map(([id]) => id);
    return { label: own.label, siblingIds };
  }
  const { messages } = await listMessages(convId, { limit: 40 });
  for (const m of [...messages].reverse()) {
    for (const w of m.widgets) {
      const all = collectActions(w);
      const hit = all.find((a) => a.id === actionId);
      if (hit) return { label: hit.label, siblingIds: all.filter((a) => a.id !== actionId).map((a) => a.id) };
    }
  }
  return own?.label ? { label: own.label, siblingIds: [] } : null;
}

/** Un gruppo per widget: le azioni create per lo stesso widget si riconoscono come sorelle. */
function tagGroups(widgets: ChatWidget[], pending: AgentScope["pending"]): void {
  for (const w of widgets) {
    const group = newId();
    for (const a of collectActions(w)) {
      const p = pending[a.id];
      if (p) p.group = group;
    }
  }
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
    case "structure_picker":
    case "search_confirm":
      return [w.action];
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
  /** Etichetta dell'azione eseguita senza modello: e il messaggio «utente» che entra nella conversazione OpenAI. */
  let executedLabel: string | null = null;
  /** Azioni uscite da `pending` in questo turno deterministico. */
  let removed = new Set<string>();
  const prevOptions = conv.scope.last?.options ?? [];

  if ("actionId" in p.input) {
    const pending = conv.scope.pending[p.input.actionId];
    const found = await findAction(conv.id, conv.scope, p.input.actionId);
    userText = found?.label ?? "…";
    out.push(await addMessage(conv.id, "user", userText));
    if (!pending) {
      assistantText = t.c.text.stale;
    } else {
      deterministic = true;
      executedLabel = found?.label ?? null;
      const r = await runPending(t, p.input.actionId, p.input.input, found?.siblingIds ?? []);
      assistantText = r.text;
      removed = r.removed;
    }
  } else if ("tap" in p.input) {
    const tap = p.input.tap;
    userText = tap.label;
    out.push(await addMessage(conv.id, "user", userText));
    if (tap.command) {
      deterministic = true;
      executedLabel = tap.label;
      const r = await runTap(t, tap.command, tap.args ?? {}, tap.idempotencyKey);
      assistantText = r.text;
      removed = r.removed;
    } else {
      assistantText = await guardedModelTurn(t, tap.context ? `${tap.context} ${tap.label}` : tap.label);
    }
  } else {
    userText = p.input.text;
    out.push(await addMessage(conv.id, "user", userText));
    const numbered = NUMBER_ONLY.exec(userText);
    const opt = numbered ? conv.scope.last?.options.find((o) => !o.silent && o.n === Number(numbered[1])) : undefined;
    if (opt?.text) {
      // suggerimento testuale numerato: equivale a scrivere quel testo
      assistantText = await guardedModelTurn(t, opt.text);
    } else if (opt && conv.scope.pending[opt.actionId]) {
      deterministic = true;
      executedLabel = opt.label;
      const r = await runPending(t, opt.actionId, undefined, (await findAction(conv.id, conv.scope, opt.actionId))?.siblingIds ?? []);
      assistantText = r.text;
      removed = r.removed;
    } else {
      markConfirmation(t, userText);
      assistantText = await guardedModelTurn(t, userText);
    }
  }

  const widgets = validateWidgets(t.widgets);
  tagGroups(widgets, conv.scope.pending);
  const rendered = renderForText(assistantText, widgets, conv.scope.pending);
  // un turno bloccato dal tetto non ha proposto nulla: le opzioni numerate precedenti restano valide
  if (!unproposed.has(t)) {
    // un turno deterministico senza nuove opzioni non azzera quelle di prima (tolte solo le azioni uscite da pending)
    conv.scope.last = {
      options: deterministic && rendered.options.length === 0 ? prevOptions.filter((o) => !removed.has(o.actionId)) : rendered.options,
    };
  }
  if (deterministic) conv.scope.notes = [...conv.scope.notes, ...t.notes].slice(-8);
  // oltre il primo messaggio bloccato di un periodo l’agente tace: resta solo il messaggio dell'utente
  if (!silenced.has(t)) out.push(await addMessage(conv.id, "assistant", assistantText || null, widgets));
  await saveScope(conv);
  bus.publish({ type: "chat.message", userId: user.id, conversationId: conv.id });
  // dopo salvataggio e messaggi, ancora dentro la coda del turno: un'attesa lunga qui non perde nulla
  if (deterministic && executedLabel) await tellModel(t, executedLabel, rendered.text, assistantText);
  return { messages: out, plainText: silenced.has(t) ? "" : rendered.text, conversationId: conv.id };
}

/**
 * Esegue un'azione salvata: il click e la conferma esplicita per il suo comando.
 * Se il comando e terminale e riuscito (`done`), l'azione e le sorelle del suo widget escono da `pending` e dalle
 * opzioni numerate: un nuovo «1» o «sì» non deve rieseguirla.
 */
async function runPending(
  t: TurnCtx,
  actionId: string,
  input: ChatActionInput | undefined,
  siblingIds: string[],
): Promise<{ text: string; removed: Set<string> }> {
  const pending = t.conv.scope.pending[actionId]!;
  const key = authKeyOf(pending.command, pending.args);
  if (key) t.authorized.add(key);
  const before = Object.keys(t.conv.scope.pending);
  try {
    const r = await executeCommand(t, pending.command, pending.args, { actionId, input });
    if (r.done) for (const id of [actionId, ...siblingIds]) delete t.conv.scope.pending[id];
    // anche quelle tolte dal comando stesso (chiave di autorizzazione consumata)
    return { text: r.text, removed: new Set(before.filter((id) => !t.conv.scope.pending[id])) };
  } catch (e) {
    console.error("[agent] command failed:", pending.command, (e as Error).message);
    // il comando puo aver gia consumato azioni prima di fallire
    return { text: t.c.text.error, removed: new Set(before.filter((id) => !t.conv.scope.pending[id])) };
  }
}

/** Esegue il comando di un tocco su un bottone di template: il tocco è la conferma esplicita (nessuna azione salvata). */
async function runTap(
  t: TurnCtx,
  command: ChatCommand,
  args: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<{ text: string; removed: Set<string> }> {
  const key = authKeyOf(command, args);
  if (key) t.authorized.add(key);
  const before = Object.keys(t.conv.scope.pending);
  const gone = () => new Set(before.filter((id) => !t.conv.scope.pending[id]));
  try {
    const r = await executeCommand(t, command, args, { idempotencyKey });
    // la proposta rifiutata non va più confermata da un «sì» o da un numero in chat
    if (command === "option_decline" && r.done) dropConsumed(t, `option:${String(args.optionId ?? "")}`);
    return { text: r.text, removed: gone() };
  } catch (e) {
    console.error("[agent] tap command failed:", command, (e as Error).message);
    return { text: t.c.text.error, removed: gone() };
  }
}

/**
 * Racconta al modello un turno eseguito senza di lui: etichetta dell'azione come messaggio utente, esito come messaggio
 * assistente. Best effort: un errore (anche `not_configured`) non cambia la risposta, le `notes` restano di ripiego.
 */
async function tellModel(t: TurnCtx, label: string, renderedText: string, assistantText: string): Promise<void> {
  const user = label.trim();
  const assistant = renderedText.trim() || assistantText.trim() || t.notes.join(" ").trim();
  if (!user) return;
  const items: Array<{ role: "user" | "assistant"; text: string }> = [{ role: "user", text: user }];
  if (assistant) items.push({ role: "assistant", text: assistant });
  try {
    const conversation = await ensureOpenAIConversation(t, SIDE_CALL);
    await t.meter.run(() => addConversationItems(conversation, items, SIDE_CALL));
  } catch (e) {
    console.error("[agent] conversation items failed:", (e as Error).message);
  }
}

const MODE_STEM = /manual|automatic|(?<![\p{L}])auto(?![\p{L}])|a mano/iu;
/** La risposta intera e solo (un sì e) la scelta della modalita: l'unica forma che la imposta. */
const MODE_REPLY = /^(?:(?:s[iì]|ok|okay|va bene|certo|perfetto|d['’]accordo)\s*,?\s*)?(?:(?:fai|in|la modalit[aà]|modalit[aà])\s+)*(manuale|automatic[ao])\s*[.!]?$/iu;

/**
 * «sì» in chat: conferma l'unica azione "yes" dell'ultimo messaggio. Con piu azioni "yes" (es. piu proposte
 * disponibili) non conferma nulla: l'utente deve toccare o rispondere col numero.
 * Una risposta che e solo la scelta della modalita («manuale», «sì, in manuale», «ok automatica») con una sola
 * autorizzazione della ricerca in attesa sceglie la modalita di quella ricerca e la autorizza (il modello poi chiama
 * start_search). Ogni altra frase che nomina una modalita («sì, niente automatica», «sì, a mano») non autorizza nulla.
 */
function markConfirmation(t: TurnCtx, text: string): void {
  const yes = (t.conv.scope.last?.options ?? []).filter((o: NumberedOption) => o.yes && t.conv.scope.pending[o.actionId]);
  const reply = text.trim();
  if (MODE_STEM.test(reply)) {
    const m = MODE_REPLY.exec(reply);
    if (!m) return;
    const recap = t.conv.scope.recap;
    const starts = yes.filter((o) => {
      const p = t.conv.scope.pending[o.actionId]!;
      return p.command === "authorize_search" && recap != null && p.args.recapId === recap.id;
    });
    if (starts.length !== 1 || yes.length !== 1 || !recap) return;
    recap.mode = m[1]!.toLowerCase().startsWith("manual") ? "manual" : "auto";
    if (t.conv.scope.draft) t.conv.scope.draft.mode = recap.mode;
    const p = t.conv.scope.pending[starts[0]!.actionId]!;
    t.authorized.add(authKeyOf(p.command, p.args)!);
    return;
  }
  if (!isAffirmative(text)) return;
  if (yes.length !== 1) return;
  const p = t.conv.scope.pending[yes[0]!.actionId]!;
  const key = authKeyOf(p.command, p.args);
  if (key) t.authorized.add(key);
}

/** Chiamate accessorie dei turni deterministici: poco tempo e nessun retry, il turno non deve aspettare. */
const SIDE_CALL = { timeout: 5000, maxRetries: 0 };

async function ensureOpenAIConversation(t: TurnCtx, options?: { timeout?: number; maxRetries?: number }): Promise<string> {
  if (t.conv.openaiConversationId) return t.conv.openaiConversationId;
  const id = await t.meter.run(() =>
    createConversation({ channel: t.channel, userId: t.user.id, conversationId: t.conv.id }, options),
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
