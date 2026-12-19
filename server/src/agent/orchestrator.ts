/**
 * Orchestratore della conversazione (task 4). Un turno e:
 *  - un'AZIONE di widget / una risposta numerica: eseguita in modo deterministico, senza modello;
 *  - un TESTO: ciclo Responses con strumenti (max MAX_ROUNDS giri), dove le conferme sono gate lato server.
 * I turni della stessa conversazione sono serializzati. Tutto passa da src/metering/providers/openai.ts.
 */
import { and, count, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { ChatActionInput, ChatCommand, ChatWidget } from "@cecampo/shared";
import { brand, env } from "../config/env";
import { CONFLICT_CANCELLED, CONFLICT_NO_LABEL, CONFLICT_QUESTION, CONFLICT_YES_LABEL, MOVE_PLAYER_NO_CANCEL_LABEL, MOVE_PLAYER_YES_LABEL, RETRY_OFFER_QUESTION, RETRY_YES_LABEL, conflictReasonOf, formatSlot, oldSlotState, reasonLineOf, renderNotification } from "../channels/templates";
import { db, schema } from "../db/client";
import { bus, getSearch, verificationMissing } from "../domain";
import type { SearchView } from "../domain";
import { domainConfig } from "../domain/config";
import type { NotificationKind } from "../domain/ports";
import { runInOperation, type OperationContext } from "../metering";
import { addConversationItems, createConversation, type ConversationItem } from "../metering/providers/openai";
import { MOVE_DECLINE_CONFIRM_TTL_MS, authKeyOf, dropConsumed, executeCommand, moveDeclineGuard } from "./commands";
import { CLOSURE_COPY, copy, planCopy } from "./copy";
import { ACTIVE_SEARCH } from "../domain/slots";
import { dailyCapReached, gestoreServiceExpired, tokenCeilingReached } from "../domain/plans";
import { buildInstructions } from "./prompt";
import { dayLabel, euro, hhmm } from "./format";
import { bookingBriefById, loadAgentUser, moveRequestStillPending, pendingChecks, playerBooking } from "./queries";
import { clearBlocked, closeConversationSession, currentSession, markBlocked, runInSession, touchSession } from "./sessions";
import { MAX_NOTES, emptyScope, isFresh, keepLast, addMessage, findConversation, hasNotice, retireConflictActions, dropMoveRequestActions, listMessages, markNotice, newId, loadConversation, loadConversationById, peekScope, resetConversation, saveScope, type AgentChannel, type AgentScope, type Conv, type NumberedOption, type StoredMessage } from "./state";
import { openaiTools, callTool } from "./tools";
import { TranscriptionRefused, reserveTranscription } from "./transcription";
import { makeTurn, TurnMeter, type AgentUser, type TurnCtx } from "./turn";
import { prefetchNotices } from "./notices";
import { isAffirmative, isPlainReply, resolveOptionReply } from "./option-reply";
import { NAME_MAX, PLACE_MAX, cleanLines, cleanText, quoteUntrusted, stripMarks } from "./untrusted";
import { dropMemory, loadMemory, markNoticeTold, noticeTold, personKey, saveMemoryConversation, setLastChannel, takeNotesFromOtherChats } from "./memory";
import { bookingCard, completeAccessWidgets, hasAccessWidget, markLegacyAccessWidgets, pruneSpentActions, renderForText, widgetsForModel, noticesForModel, searchWidgets, validateWidgets } from "./widgets";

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
  /** Telegram: collegamenti da mandare come bottoni con URL (nelle altre risposte vuoto). */
  links?: Array<{ label: string; url: string }>;
  /** Telegram: id della ricerca appena avviata in questo turno (D70); il canale ne apre il messaggio di stato. */
  searchStarted?: string;
  conversationId: string;
}

const tails = new Map<string, Promise<unknown>>();

/**
 * Serializza i turni della stessa PERSONA (coda per `personKey`, D76): la memoria del Joker è una sola, quindi due chat della stessa
 * persona non girano insieme. Mai un `enqueue` dentro un lavoro già in coda (attesa infinita): ciò che gira dentro un turno usa
 * le funzioni interne senza coda.
 */
export function enqueue<T>(key: string, run: () => Promise<T>): Promise<T> {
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

export { isAffirmative };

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
  return enqueue(personKey(p.userId), () => runTurn(p));
}

/** Comando testuale «/nuova»: riparte da una conversazione vuota (stesso effetto del pulsante della PWA). */
const NEW_SESSION = /^\/nuova$/i;

/**
 * Nuova sessione: cancella messaggi e stato di QUESTA chat e azzera la memoria del Joker per tutti i canali (D76): le altre chat
 * tengono messaggi, bozza, riepilogo e pulsanti. Passa dalla stessa coda dei turni, cosi un turno in corso non riscrive lo stato
 * dopo la cancellazione. Con `confirm` lascia il solo messaggio di conferma dell'assistente.
 */
export function resetChat(p: { userId: string; role: "player" | "gestore"; channel: AgentChannel; externalKey: string; confirm?: boolean }): Promise<TurnResult> {
  return enqueue(personKey(p.userId), () => runReset(p));
}

async function runReset(p: { userId: string; role: "player" | "gestore"; channel: AgentChannel; externalKey: string; confirm?: boolean }): Promise<TurnResult> {
  const user = await loadAgentUser(p.userId, p.role);
  if (!user) throw Object.assign(new Error("user_not_found"), { status: 404 });
  const conv = await loadConversation(p.channel, p.externalKey, user, { inQueue: true });
  // la sessione si chiude PRIMA di cancellare il testo (la fase D la classifica da qui)
  await closeConversationSession(conv.id, "reset");
  await resetConversation(conv.id);
  await dropMemory(user.id, user.role, { scopes: [conv.scope] });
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
  const conv = await loadConversation(p.channel, p.externalKey, user, { inQueue: true });
  // sessione dell'utente (docs/07, #72): aperta o proseguita qui, dentro la coda dei turni; i consumi del turno ne fanno parte
  let sessionId: string | undefined;
  try {
    sessionId = await touchSession(
      { conversationId: conv.id, userId: user.id, role: user.role, channel: p.channel, structureId: user.role === "gestore" ? (user.structureIds[0] ?? null) : null },
      p.now,
    );
  } catch (e) {
    console.error("[sessions] touch failed:", (e as Error).message);
  }
  if (!sessionId) return runTurnBody(p, user, conv);
  const sid = sessionId;
  try {
    return await runInSession(sid, () => runTurnBody(p, user, conv));
  } catch (e) {
    // un turno che esplode senza risposta: per la sessione l'agente non ha risposto
    await markBlocked(sid, "agent_error").catch(() => undefined);
    throw e;
  }
}

async function runTurnBody(p: HandleTurnParams, user: AgentUser, conv: Conv): Promise<TurnResult> {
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
  /** Domanda ripetuta con una frase fissa: nessun turno del modello, le scelte restano. */
  let reasked = false;
  const prevOptions = conv.scope.last?.options ?? [];
  const prevLast = conv.scope.last;
  const prevCarried = prevLast?.carried === true;
  const nowMs = (p.now ?? new Date()).getTime();

  if ("actionId" in p.input) {
    const pending = conv.scope.pending[p.input.actionId];
    const found = await findAction(conv.id, conv.scope, p.input.actionId);
    userText = found?.label ?? "…";
    out.push(await addMessage(conv.id, "user", userText, [], "tap"));
    if (!pending) {
      assistantText = t.c.text.stale;
    } else {
      deterministic = true;
      executedLabel = found?.label ?? null;
      const r = await runPending(t, p.input.actionId, p.input.input, found?.siblingIds ?? [], true);
      assistantText = r.text;
      removed = r.removed;
    }
  } else if ("tap" in p.input) {
    const tap = p.input.tap;
    userText = tap.label;
    out.push(await addMessage(conv.id, "user", userText, [], "tap"));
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
    let silentCheck: { actionId: string; label: string } | null = null;
    // le scelte ancora aperte (azione viva o suggerimento testuale): si risponde a parole, il numero resta solo per i messaggi vecchi
    // (solo WhatsApp e Telegram: nell'app si tocca il pulsante, e il testo scritto passa dal modello)
    const live = t.channel === "pwa" ? [] : (conv.scope.last?.options ?? []).filter((o) => !o.silent && (o.text !== undefined || conv.scope.pending[o.actionId]));
    const reply = live.length
      ? resolveOptionReply(userText, live, {
          carried: prevCarried,
          reask: true,
          reasked: prevLast?.reasked === true,
          ageMs: prevLast?.at ? nowMs - Date.parse(prevLast.at) : undefined, // una data illeggibile (NaN) vale «vecchia» nel resolver
        })
      : null;
    const opt = reply?.kind === "pick" ? reply.option : undefined;
    if (reply?.kind === "reask") {
      // risposta breve che non sceglie nulla: la domanda si ripete, senza il modello, e le scelte restano
      assistantText = reply.text;
      reasked = true;
    } else if (opt?.text) {
      // suggerimento testuale: equivale a scrivere quel testo
      t.userText = opt.text;
      assistantText = await guardedModelTurn(t, opt.text);
    } else if (opt && conv.scope.pending[opt.actionId]) {
      deterministic = true;
      executedLabel = opt.label;
      const r = await runPending(t, opt.actionId, undefined, (await findAction(conv.id, conv.scope, opt.actionId))?.siblingIds ?? []);
      assistantText = r.text;
      removed = r.removed;
    } else if (armedConflictOf(conv.scope) && confirmsReply(userText, "Annulla la prenotazione")) {
      // «sì» scritto dopo il tocco su «Chiusura» / «Prenotazione esterna»: esegue la conferma armata, senza il modello
      const armed = armedConflictOf(conv.scope)!;
      if (Date.now() - armed.createdAt > ARMED_CONFIRM_TTL_MS) {
        delete conv.scope.pending[armed.id];
        conv.scope.last = { options: [] };
        const [bk] = await db.select({ code: schema.bookings.code }).from(schema.bookings).where(eq(schema.bookings.id, armed.bookingId));
        assistantText = `La conferma è scaduta: se vuoi ancora annullare la prenotazione #${(bk?.code ?? "").replace(/^#/, "")} scrivimelo.`;
      } else {
        deterministic = true;
        executedLabel = "Annulla la prenotazione";
        const r = await runPending(t, armed.id, undefined, []);
        assistantText = r.text;
        removed = r.removed;
      }
    } else if (t.user.role === "gestore" && (silentCheck = await silentCheckAnswer(conv.scope, t.user.structureIds, userText))) {
      // «sì» / «no» scritto dopo «Hai un campo libero?» con UNA sola verifica in attesa: risponde a quella verifica, senza il modello
      deterministic = true;
      executedLabel = silentCheck.label;
      const r = await runPending(t, silentCheck.actionId, undefined, (await findAction(conv.id, conv.scope, silentCheck.actionId))?.siblingIds ?? []);
      assistantText = r.text;
      removed = r.removed;
    } else {
      t.typed = true;
      t.userText = userText;
      markConfirmation(t, userText);
      assistantText = await guardedModelTurn(t, userText);
    }
  }

  // le verifiche mancanti si dicono subito: la scheda di accesso accompagna la prima risposta, una volta sola per chat
  if (t.user.role === "player" && !silenced.has(t)) {
    if (hasAccessWidget(t.widgets as ChatWidget[])) conv.scope.accessShown = true;
    else if (!conv.scope.accessShown) {
      const missing = await verificationMissing(t.user.id);
      if (Array.isArray(missing) && missing.length > 0) {
        t.widgets.push(...completeAccessWidgets(t, missing));
        conv.scope.accessShown = true;
      }
    }
  }
  const widgets = validateWidgets(t.widgets);
  tagGroups(widgets, conv.scope.pending);
  // gli avvisi attivi si leggono al momento (una query per messaggio) e solo dove il testo e davvero quello inviato; l'app li legge dal vivo
  const notices = t.channel === "pwa" ? undefined : await prefetchNotices(widgets);
  const rendered = renderForText(assistantText, widgets, conv.scope.pending, notices);
  // un turno bloccato dal tetto non ha proposto nulla: le scelte precedenti restano valide
  // un blocco notificato: le scelte restano, ma un «ok» che segue non le esegue piu in codice
  if (unproposed.has(t) && notifiedBlock.has(t) && conv.scope.last) conv.scope.last = keepLast(conv.scope.last, conv.scope.last.options);
  if (!unproposed.has(t)) {
    if (rendered.options.length > 0) conv.scope.last = { options: rendered.options, at: new Date(nowMs).toISOString() };
    else if (reasked) {
      // la domanda ripetuta non cambia le scelte: restano com'erano, ma non si ripete una seconda volta
      conv.scope.last = { options: prevOptions, ...(prevCarried ? { carried: true as const } : {}), ...(prevLast?.at ? { at: prevLast.at } : {}), reasked: true };
    } else if (deterministic) {
      // un turno deterministico senza nuove scelte non azzera quelle di prima (tolte solo le azioni uscite da pending), ma un «ok» o un «sì»
      // all'esito non deve eseguire quel che resta: restano ma `carried`
      const keep = prevOptions.filter((o) => !removed.has(o.actionId));
      conv.scope.last = { ...keepLast(prevLast, keep), ...(keep.length ? { carried: true as const } : {}) };
    } else {
      // il modello ha risposto senza proporre nulla di nuovo: le scelte restano per un turno ma `carried`, il resolver non le esegue piu da solo
      const keep = prevCarried ? [] : prevOptions.filter((o) => !o.silent && (o.text !== undefined || conv.scope.pending[o.actionId]));
      conv.scope.last = { ...keepLast(prevLast, keep), ...(keep.length ? { carried: true as const } : {}) };
    }
  }
  if (deterministic) conv.scope.notes = [...conv.scope.notes, ...t.notes].slice(-8);
  // oltre il primo messaggio bloccato di un periodo l’agente tace: resta solo il messaggio dell'utente
  // un turno deterministico che risponde dopo un blocco: l'agente risponde di nuovo (il turno col modello lo azzera in guardedModelTurn)
  if (deterministic && (assistantText || widgets.length > 0) && assistantText !== t.c.text.error) await clearBlocked(currentSession()?.sessionId).catch(() => undefined);
  if (!silenced.has(t)) out.push(await addMessage(conv.id, "assistant", assistantText || null, widgets));
  await saveScope(conv);
  bus.publish({ type: "chat.message", userId: user.id, conversationId: conv.id });
  // dopo salvataggio e messaggi, ancora dentro la coda del turno: un'attesa lunga qui non perde nulla
  const forModel = () => renderForText(cleanLines(assistantText), widgetsForModel(widgets, conv.scope.pending), conv.scope.pending, noticesForModel(notices)).text;
  if (deterministic && executedLabel) await tellModel(t, executedLabel, forModel());
  // la domanda ripetuta senza il modello: il modello la vede al prossimo turno, come ogni altro esito deterministico
  else if (reasked) await tellModel(t, userText, forModel());
  return { messages: out, plainText: silenced.has(t) ? "" : rendered.text, ...(t.channel === "telegram" && planLinks.has(t) ? { links: planLinks.get(t) } : {}), ...(t.channel === "telegram" && t.searchStarted ? { searchStarted: t.searchStarted } : {}), conversationId: conv.id };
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
  /** Vero pulsante della PWA: l'etichetta dice già cosa succede, quindi niente conferma in più per il rifiuto che annulla. */
  direct = false,
): Promise<{ text: string; removed: Set<string> }> {
  const pending = t.conv.scope.pending[actionId]!;
  if (!direct) {
    const ask = await moveDeclineGuard(t, pending.command, pending.args);
    if (ask) return { text: ask, removed: new Set() };
  }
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
    // «No» di WhatsApp a una proposta che annulla la prenotazione: non annulla, chiede «Confermi?» (Trello #111)
    const ask = await moveDeclineGuard(t, command, args);
    if (ask) return { text: ask, removed: gone() };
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
 * assistente, col testo altrui già segnato (`widgetsForModel`). Best effort: un errore (anche `not_configured`) non cambia la risposta, le `notes` restano di ripiego.
 */
async function tellModel(t: TurnCtx, label: string, modelText: string): Promise<void> {
  const user = cleanLines(label).trim();
  const assistant = modelText.trim() || t.notes.join(" ").trim();
  if (!user) return;
  try {
    const conversation = await ensureOpenAIConversation(t, SIDE_CALL);
    const items: ConversationItem[] = [...(await channelSign(t)), { role: "user", text: user }];
    if (assistant) items.push({ role: "assistant", text: assistant });
    await t.meter.run(() => addConversationItems(conversation, items, SIDE_CALL));
    await setLastChannel(t.user.id, t.user.role, t.channel);
  } catch (e) {
    console.error("[agent] conversation items failed:", (e as Error).message);
  }
}

const CHANNEL_NAMES: Record<AgentChannel, string> = { pwa: "l'app", whatsapp: "WhatsApp", telegram: "Telegram" };

/**
 * Il segno di cambio canale (D76): un elemento di sistema prima del messaggio, solo se la persona scriveva da un altro canale.
 * La prima volta si registra soltanto il canale. Il canale si aggiorna dopo che il messaggio è entrato (`setLastChannel`).
 */
async function channelSign(t: TurnCtx): Promise<Array<{ role: "system"; text: string }>> {
  const m = await loadMemory(t.user.id, t.user.role);
  if (!m.lastChannel || m.lastChannel === t.channel) return [];
  return [{ role: "system", text: `[Da qui la persona scrive da ${CHANNEL_NAMES[t.channel]}. Riepiloghi, proposte e scelte mostrati su altri canali non valgono qui.]` }];
}

/**
 * Avvisi in uscita che entrano nella cronologia delle chat (giocatore e gestore). Restano fuori la chiamata di verifica (solo
 * telefono: nessuna chat). `player.option_lost` non scrive messaggi nella PWA: nota, `lastNotice` e le azioni silenziose della proposta ritirate.
 */
const UNRECORDED_KINDS: ReadonlySet<string> = new Set<NotificationKind>(["check.fallback_call", "move.fallback_call"]);
export const isRecordedNoticeKind = (kind: string): boolean => !UNRECORDED_KINDS.has(kind);
/** Il ruolo del destinatario di un avviso, dal prefisso del kind. */
const roleOfKind = (kind: string): "player" | "gestore" => (kind.startsWith("player.") ? "player" : "gestore");

export interface NoticeInput {
  userId: string;
  role: "player" | "gestore";
  kind: NotificationKind;
  /** Payload dell'outbox. */
  payload: Record<string, unknown>;
  bookingId?: string | null;
  /** Operazione del dispatcher: la scrittura in memoria del modello è attribuita a lei, mai a una `conversation_free`. */
  ctx?: OperationContext;
  /**
   * Dove registrare: la PWA dell'utente, oppure la chat del canale testuale su cui l'avviso è stato davvero consegnato
   * (`externalKey` = indirizzo: telefono WhatsApp o chat Telegram). Una chat mancante si crea.
   */
  deliveredOn: { channel: AgentChannel; externalKey?: string };
  /** Riga dell'outbox: chiave di dedupe degli avvisi senza chiave propria. */
  outboxId?: string | null;
}

const asStr = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Chiavi di dedupe dell'avviso in `scope.noticeKeys` (vuote: l'avviso non si deduplica). */
function noticeKeysOf(p: NoticeInput, payload: Record<string, unknown>): string[] {
  const bookingId = p.bookingId ?? asStr(payload.bookingId);
  switch (p.kind) {
    case "player.booked":
      return bookingId ? [`booked:${bookingId}`] : [];
    case "player.search_exhausted":
      return asStr(payload.searchId) ? [`exhausted:${asStr(payload.searchId)}`] : [];
    case "check.request":
      return asStr(payload.checkId) ? [`check:${asStr(payload.checkId)}`] : [];
    case "booking.notice":
      return bookingId ? [`notice:${bookingId}`] : [];
    default:
      return p.outboxId ? [`ob:${p.outboxId}`] : [];
  }
}

/** Il payload dell'outbox completato coi dati della prenotazione dove mancano (codice, luogo, orario, giocatore): niente UUID, solo ciò che si dice a parole. */
async function withBookingFacts(payload: Record<string, unknown>, bookingId: string | null | undefined): Promise<Record<string, unknown>> {
  const id = bookingId ?? asStr(payload.bookingId);
  if (!id || (asStr(payload.code) && asStr(payload.startAt) && asStr(payload.fieldName))) return payload;
  const b = await bookingBriefById(id);
  if (!b) return payload;
  return {
    ...(b.playerName ? { player: { name: b.playerName } } : {}),
    structureName: b.structureName,
    fieldName: b.fieldName,
    code: b.code,
    startAt: b.startAt.toISOString(),
    endAt: b.endAt.toISOString(),
    ...payload,
    bookingId: id,
  };
}

/** Testo per il modello: tutto cio che serve a rispondere a «perché è saltata?» (struttura, campo, orario, codice, motivo). Mai UUID. */
function noticeModelText(kind: Exclude<NotificationKind, "move.fallback_call">, p: Record<string, unknown>, textChannel = false): string {
  // per il giocatore strutture, campi, messaggi e motivi sono testo del gestore; per il gestore lo sono nome e messaggio del giocatore
  const name = (v: unknown) => (kind.startsWith("player.") ? quoteUntrusted(asStr(v), PLACE_MAX) : cleanText(asStr(v), PLACE_MAX));
  const structures = Array.isArray(p.searchStructures) ? (p.searchStructures as string[]).map(name).join(", ") : "";
  const place = [name(p.structureName), name(p.fieldName)].filter(Boolean).join(" · ");
  const start = asStr(p.startAt) ? new Date(asStr(p.startAt)!) : undefined;
  const end = asStr(p.endAt) ? new Date(asStr(p.endAt)!) : undefined;
  const slot = start && !Number.isNaN(start.getTime()) ? formatSlot(start, end && !Number.isNaN(end.getTime()) ? end : undefined) : "";
  const rawCode = asStr(p.code) ?? "";
  const code = rawCode && !rawCode.startsWith("#") ? `#${rawCode}` : rawCode;
  const what = [place, slot].filter(Boolean).join(", ");
  const pl = (p.player ?? {}) as Record<string, unknown>;
  const playerName = quoteUntrusted(asStr(pl.name) ?? asStr(p.playerName), NAME_MAX);
  const format = typeof p.footballType === "number" ? `calcio a ${p.footballType}` : "";
  const checkWhat = [name(p.structureName), format, slot].filter(Boolean).join(", ");
  switch (kind) {
    case "check.request":
      return `Avviso al gestore: richiesta di verifica${checkWhat ? ` (${checkWhat})` : ""}: «Hai un campo libero?». Attende un sì (c'è un campo libero) o un no (occupato).${textChannel ? " Un «sì» o un «no» scritto risponde a questa verifica." : ""}`;
    case "check.fallback_call":
      return `Chiamata di verifica al gestore${slot ? ` per ${slot}` : ""}.`;
    case "booking.notice":
      return `Avviso al gestore: prenotazione effettuata ${code}${what ? ` (${what}${playerName ? `, giocatore ${playerName}` : ""})` : ""}. Per variazioni il gestore può scriverti: avvisare il giocatore di un problema o annullare la prenotazione.`.replace(/\s+/g, " ");
    case "player.trial_ended":
      return "Avviso al giocatore: la prova è terminata, ora usa il piano gratuito (senza WhatsApp).";
    case "gestore.trial_ending":
      return "Avviso al gestore: la prova della struttura sta per finire.";
    case "gestore.trial_expired":
      return "Avviso al gestore: la prova della struttura è terminata.";
    case "player.payment_failed":
      return "Avviso al giocatore: il rinnovo del piano Completo non è stato addebitato; deve aggiornare il metodo di pagamento.";
    case "gestore.payment_failed":
      return "Avviso al gestore: il rinnovo dell'abbonamento non è stato addebitato; deve aggiornare il metodo di pagamento.";
    case "player.subscription_ended":
      return "Avviso al giocatore: il piano Completo è terminato, ora usa il piano gratuito (senza WhatsApp).";
    case "gestore.subscription_ended":
      return "Avviso al gestore: l'abbonamento della struttura è terminato, le nuove operazioni sono sospese.";
    case "player.price_change":
      return `Avviso al giocatore: dal rinnovo${asStr(p.date) ? ` del ${asStr(p.date)}` : ""} il piano Completo passa da ${asStr(p.oldPrice) ?? "?"} a ${asStr(p.newPrice) ?? "?"} al mese.`;
    case "gestore.price_change":
      return `Avviso al gestore: dal rinnovo${asStr(p.date) ? ` del ${asStr(p.date)}` : ""} l'abbonamento passa da ${asStr(p.oldPrice) ?? "?"} a ${asStr(p.newPrice) ?? "?"} al mese.`;
    case "gestore.conflict_ack":
      return `Avviso al gestore: ${p.stage === "cancelled" ? "prenotazione annullata" : "segnalazione ricevuta"} ${code}${what ? ` (${what})` : ""}; il giocatore è stato avvisato.`.replace(/\s+/g, " ");
    case "gestore.booking_cancelled":
      return `Avviso al gestore: il giocatore${playerName ? ` ${playerName}` : ""} ha annullato la prenotazione ${code}${what ? ` (${what})` : ""}; l'orario è di nuovo disponibile.`.replace(/\s+/g, " ");
    case "gestore.move_request": {
      const toSlot = asStr(p.toStartAt) ? formatSlot(new Date(asStr(p.toStartAt)!), asStr(p.toEndAt) ? new Date(asStr(p.toEndAt)!) : undefined) : "";
      const note = asStr(p.note) ? ` Messaggio del giocatore: ${quoteUntrusted(asStr(p.note))}.` : "";
      return `Avviso al gestore: il giocatore${asStr(p.counterpartName) ? ` ${quoteUntrusted(asStr(p.counterpartName), NAME_MAX)}` : ""} chiede di spostare la prenotazione ${code}${what ? ` (${what})` : ""} a ${toSlot}.${note} La prenotazione resta com'è finché il gestore non risponde: può accettare (answer_move_request accept, serve il suo sì) o rifiutare.${textChannel ? " Un «sì» scritto accetta, un «no» rifiuta." : ""}`.replace(/\s+/g, " ");
    }
    case "player.move_request": {
      const toSlot = asStr(p.toStartAt) ? formatSlot(new Date(asStr(p.toStartAt)!), asStr(p.toEndAt) ? new Date(asStr(p.toEndAt)!) : undefined) : "";
      const toName = asStr(p.toFieldName);
      const moved = asStr(p.toFieldId) && asStr(p.fromFieldId) ? asStr(p.toFieldId) !== asStr(p.fromFieldId) : toName !== asStr(p.fieldName);
      const newField = toName && moved ? (/^campo\b/i.test(toName) ? ` sul ${name(toName)}` : ` sul campo ${name(toName)}`) : "";
      const price = typeof p.toPriceCents === "number" && p.toPriceCents !== p.fromPriceCents ? ` Il prezzo diventa ${euro(p.toPriceCents)} (era ${euro(Number(p.fromPriceCents))}).` : "";
      const note = asStr(p.note) ? ` Messaggio della struttura: ${quoteUntrusted(asStr(p.note))}.` : "";
      return `Avviso al giocatore: la struttura${asStr(p.structureName) ? ` ${name(p.structureName)}` : ""} chiede di spostare la prenotazione ${code}${what ? ` (${what})` : ""} a ${toSlot}${newField}.${price}${note}${
        p.onDecline === "cancel"
          ? ` La prenotazione resta com'è finché il giocatore non risponde. Se rifiuta, la prenotazione viene annullata: un «no» va confermato (answer_move_request decline chiede «Confermi?»).${textChannel ? " Un «sì» scritto accetta." : ""}`
          : ` La prenotazione resta com'è finché il giocatore non risponde: può accettare (answer_move_request accept, serve il suo sì) o rifiutare.${textChannel ? " Un «sì» scritto accetta, un «no» rifiuta." : ""}`
      }`.replace(/\s+/g, " ");
    }
    case "gestore.move_result": {
      const esito = p.outcome === "accepted" ? "accettato" : p.outcome === "expired" ? "scaduto senza risposta" : p.outcome === "unavailable" ? "non più possibile (il nuovo orario non è più libero)" : "rifiutato dal giocatore";
      const tail = p.outcome === "accepted" ? ` La prenotazione ora è ${slot}${place ? `, ${place}` : ""}.` : p.outcome === "declined_cancelled" ? ` La prenotazione è stata annullata, come scelto nella proposta. L'orario è ora ${oldSlotState(p)}.` : ` La prenotazione resta ${slot}.${p.outcome === "declined" ? " Se il gestore vuole annullarla può scriverlo: cancel_booking chiede il motivo." : ""}`;
      return `Avviso al gestore: lo spostamento della prenotazione ${code} è stato ${esito}.${tail}`.replace(/\s+/g, " ");
    }
    case "player.move_result": {
      if (p.requestedBy === "gestore") {
        const closed = p.outcome === "withdrawn" ? "è stata ritirata" : p.outcome === "unavailable" ? "non è più possibile (il nuovo orario non è più libero)" : "è scaduta senza risposta";
        return `Avviso al giocatore: la proposta della struttura di spostare la prenotazione ${code} ${closed}. La prenotazione resta ${slot}.`.replace(/\s+/g, " ");
      }
      const esito = p.outcome === "accepted" ? "accettato" : p.outcome === "expired" ? "scaduto senza risposta" : "rifiutato";
      const tail = p.outcome === "accepted" ? ` La prenotazione ora è ${slot}${place ? `, ${place}` : ""}.` : ` La prenotazione resta ${slot}.`;
      return `Avviso al giocatore: lo spostamento della prenotazione ${code} è stato ${esito}.${tail}`.replace(/\s+/g, " ");
    }
    case "player.booked":
      return `Avviso al giocatore: prenotazione confermata ${code}${what ? ` (${what})` : ""}.`.replace(/\s+/g, " ");
    case "player.option_available":
      return `Avviso al giocatore: è disponibile un campo${what ? ` (${what})` : ""}${asStr(p.alternativeTo) ? ", a un altro orario da quello chiesto, proposto dalla struttura" : ""}. Attende che il giocatore autorizzi la prenotazione.${textChannel ? " Un «sì» scritto autorizza questa proposta, un «no» la rifiuta." : ""}`;
    case "player.option_lost":
      return `Avviso al giocatore: la proposta${what ? ` (${what})` : ""} non è più disponibile${p.reason === "closed" ? `: ${p.scope === "structure" ? "la struttura ha chiuso" : "il campo è chiuso"}${asStr(p.closedNote) ? ` (motivo: ${quoteUntrusted(asStr(p.closedNote))})` : ""}` : ""}.`;
    case "player.search_exhausted":
      return `Avviso al giocatore: la ricerca${slot ? ` per ${slot}` : ""} si è chiusa senza disponibilità. Si può proporre di riprovare con un altro orario.`;
    case "player.booking_note":
      return `Avviso della struttura per ${code}${what ? ` (${what})` : ""}: ${quoteUntrusted(asStr(p.text))}. La prenotazione resta valida.`.replace(/\s+/g, " ");
    case "player.conflict": {
      const reason = quoteUntrusted(conflictReasonOf(p));
      if (p.stage === "cancelled") {
        const names = structures ? ` (${structures})` : "";
        const offer = p.retryOffer === true
          ? textChannel
            ? ` Offerta forse non recapitata: «Vuoi che cerchi un altro campo alla stessa ora?» con le altre strutture della ricerca${names}. Se il giocatore scrive, riproponila; se risponde sì chiama retry_search, se risponde no non fare nulla.`
            : ` Al giocatore è stato chiesto se vuole cercare un altro campo alla stessa ora con le altre strutture della ricerca${names}: se risponde sì chiama retry_search, se risponde no non fare nulla.`
          : "";
        return `Avviso al giocatore: la struttura ha annullato la prenotazione ${code}${what ? ` (${what})` : ""}${reason ? `: ${reason}` : ""}.${offer}`.replace(/\s+/g, " ");
      }
      const next =
        p.alternatives === 0
          ? `Non ci sono alternative con gli stessi vincoli: la prenotazione è già annullata e si può proporre una nuova ricerca a un altro orario con le stesse strutture${structures ? ` (${structures})` : ""}, alternatives «none».`
          : "Il giocatore può chiedere un'alternativa con gli stessi vincoli.";
      return `Avviso al giocatore: la struttura ha segnalato un problema sulla prenotazione ${code}${what ? ` (${what})` : ""}${reason ? `: ${reason}` : ""}. ${next}`.replace(/\s+/g, " ");
    }
  }
}

/**
 * Registra un avviso in uscita nella cronologia di UNA chat del destinatario (Trello #60, S4): il dispatcher la chiama per
 * ogni avviso, giocatore e gestore, nella PWA e nel canale testuale su cui è stato davvero consegnato (anche dopo un ripiego).
 * - PWA del giocatore: messaggio dell'assistente con la scheda aggiornata; PWA del gestore: solo nota e `lastNotice`, nessun messaggio.
 * - WhatsApp/Telegram: il solo testo (l'avviso è già partito dal dispatcher: qui non si invia nulla). La chat si crea se manca.
 * - `scope.lastNotice` dice a cosa risponde il prossimo messaggio; sui canali testuali le opzioni numerate precedenti decadono e,
 *   dove un «sì»/«no» scritto ha un significato (campo disponibile, verifica, alternative), si registrano azioni silenziose.
 * - Il modello lo vede in ogni caso: conversazione OpenAI (solo dentro un'operazione del dispatcher) o `notes`.
 *
 * Passa dalla coda dei turni (`enqueue`, chiave `personKey`) così non si intreccia con un turno in corso. È valido perché
 * il dispatcher gira nel processo del server, senza repliche: con più istanze servirebbe un lock condiviso.
 * Una chat che ha già l'esito (chiavi in `scope.noticeKeys`) non lo ripete. Gli errori non fermano il dispatcher.
 */
export async function recordNotice(p: NoticeInput): Promise<void> {
  try {
    if (p.kind === "move.fallback_call" || !isRecordedNoticeKind(p.kind) || p.role !== roleOfKind(p.kind)) return; // calls never enter a chat
    // il ruolo vero è quello del DB: un avviso del giocatore non entra nelle chat di un gestore, e viceversa
    const [account] = await db.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, p.userId)).limit(1);
    if (!account || (account.role === "gestore") !== (p.role === "gestore")) return;
    const user = await loadAgentUser(p.userId, p.role);
    if (!user || user.role !== p.role) return;
    const externalKey = p.deliveredOn.channel === "pwa" ? user.id : p.deliveredOn.externalKey;
    if (!externalKey) return;
    const payload = await withBookingFacts(!p.payload.bookingId && p.bookingId ? { ...p.payload, bookingId: p.bookingId } : p.payload, p.bookingId);
    const keys = noticeKeysOf(p, payload);
    await enqueue(personKey(user.id), () => recordInConversation(user, { channel: p.deliveredOn.channel, externalKey }, { ...p, payload }, keys));
  } catch (e) {
    console.error("[agent] notice failed:", (e as Error)?.message);
  }
}

/** Le chat del giocatore, la più recente per prima (il canale più vivo). */
async function playerChats(userId: string): Promise<Array<{ id: string }>> {
  return db
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, userId), eq(schema.conversations.role, "player")))
    .orderBy(desc(schema.conversations.lastActivityAt));
}

/**
 * Ritira in tutte le chat del giocatore (salvo `exceptConvId`) le azioni e le proposte su `bookingId`; la nota per il modello è generale
 * e va nella sola chat più recente (la raccoglie la prima chat che parla col modello). Un errore su una chat non ferma le altre.
 * Senza coda: da chiamare dentro la coda della persona (un turno, o il lavoro delle funzioni pubbliche qui sotto).
 */
async function retireInPlayerChats(userId: string, bookingId: string, opts: { note?: string; exceptConvId?: string; label: string }): Promise<void> {
  const rows = await playerChats(userId);
  let noted = false;
  for (const r of rows) {
    if (r.id === opts.exceptConvId) continue;
    try {
      const conv = await loadConversationById(r.id);
      if (!conv) continue;
      retireConflictActions(conv.scope, bookingId);
      const addNote = !!opts.note && !noted;
      if (addNote) conv.scope.notes = [...conv.scope.notes, opts.note!];
      await saveScope(conv);
      if (addNote) noted = true;
    } catch (e) {
      console.error(`[agent] ${opts.label} failed:`, (e as Error).message);
    }
  }
}

/**
 * Una prenotazione in conflitto si è chiusa fuori dalla chat (pagina della prenotazione, o da sola all'orario di inizio):
 * in ogni chat del giocatore escono avviso, proposte e azioni in sospeso, e il modello ne trova la nota. Nessun messaggio.
 */
export async function recordConflictClosed(userId: string, bookingId: string, how: "page" | "auto"): Promise<void> {
  const user = await loadAgentUser(userId, "player");
  if (!user) return;
  const modelNote =
    how === "page"
      ? `La prenotazione ${bookingId} è stata annullata dalla pagina della prenotazione (il giocatore non ha autorizzato nessuna alternativa). Se risponde sì a riprovare, proponi un altro orario con le stesse strutture, alternatives «none».`
      : `La prenotazione ${bookingId} è stata annullata in automatico all'orario di inizio: il giocatore non ha risposto al problema segnalato. Se ne parla, proponi di riprovare con un altro orario, con le stesse strutture, alternatives «none».`;
  await enqueue(personKey(user.id), async () => {
    await loadMemory(user.id, user.role, { drop: true });
    await retireInPlayerChats(userId, bookingId, { note: modelNote, label: "conflict closure note" });
  });
}

/**
 * Il giocatore ha annullato la prenotazione dalla pagina: in ogni sua chat escono proposte e azioni in sospeso su di essa e il modello
 * ne trova la nota. Nessun messaggio. (Dalla chat vale `retireBookingInOtherChats`, dentro il turno.)
 */
export async function recordBookingCancelledByPlayer(userId: string, bookingId: string, how: "page" | "chat"): Promise<void> {
  const user = await loadAgentUser(userId, "player");
  if (!user) return;
  const [bk] = await db.select({ code: schema.bookings.code }).from(schema.bookings).where(eq(schema.bookings.id, bookingId));
  const modelNote = `La prenotazione ${bk?.code ?? ""} è stata annullata dal giocatore${how === "page" ? " dalla pagina della prenotazione" : ""}: la struttura è stata avvisata e non c'è altro da fare. Non proporre di annullarla di nuovo.`;
  await enqueue(personKey(user.id), async () => {
    await loadMemory(user.id, user.role, { drop: true });
    await retireInPlayerChats(userId, bookingId, { note: modelNote, label: "booking cancellation note" });
  });
}

/**
 * Il giocatore ha annullato la prenotazione CHIEDENDOLO in chat: giriamo già dentro il suo turno (e nella sua coda), quindi qui niente
 * coda. Le altre chat perdono le azioni su di essa, nessuna nota (il turno stesso entra in memoria); questa chat si ripulisce da sola.
 */
export async function retireBookingInOtherChats(userId: string, bookingId: string, exceptConvId: string): Promise<void> {
  await retireInPlayerChats(userId, bookingId, { exceptConvId, label: "booking cancellation cleanup" });
}

/**
 * Il giocatore ha fatto partire «Cerca un altro campo» dalla pagina: nelle sue chat l'offerta non c'è più e il modello ne trova la nota.
 */
export async function recordBookingRetried(userId: string, bookingId: string): Promise<void> {
  const user = await loadAgentUser(userId, "player");
  if (!user) return;
  const [bk] = await db.select({ code: schema.bookings.code }).from(schema.bookings).where(eq(schema.bookings.id, bookingId));
  const note = `Dalla pagina della prenotazione il giocatore ha già avviato la ricerca di un altro campo alla stessa ora (prenotazione ${bk?.code ?? bookingId}): non rifarla.`;
  await enqueue(personKey(user.id), async () => {
    await loadMemory(user.id, user.role, { drop: true });
    await retireInPlayerChats(userId, bookingId, { note, label: "retry note" });
  });
}

/**
 * Il giocatore ha avviato una ricerca dal Calendario: nella chat della PWA il riepilogo non vale più e la bozza nemmeno, salvo che la
 * ricerca si sia chiusa subito senza disponibilità (come in chat: la bozza resta per riprovare). Una ricerca viva entra in chat con le
 * sue schede (la chat si crea se manca; per le altre no), così Chat e Calendario raccontano le stesse pratiche. Non «tocca» la conversazione.
 * Passa dalla coda dei turni, non deve mai far fallire chi la chiama.
 */
export async function recordFormSearch(userId: string, search: SearchView): Promise<void> {
  const user = await loadAgentUser(userId, "player");
  if (!user) return;
  // la ricerca ancora viva entra anche in chat, come quelle avviate scrivendo (Trello #129): le sole schede, senza testo né
  // intestazione; una prenotata subito arriva con l'avviso «player.booked», una chiusa subito resta solo nota
  const live = (search.status === "SEARCHING" || search.status === "OPTIONS_AVAILABLE") && !search.bookingId;
  await enqueue(personKey(user.id), async () => {
    await loadMemory(user.id, user.role, { drop: true });
    const conv = live ? await loadConversation("pwa", userId, user, { inQueue: true }) : await findConversation("pwa", userId, userId);
    if (!conv) return;
    const when = `${dayLabel(search.startAt)} alle ${hhmm(search.startAt)}`;
    conv.scope.recap = undefined;
    if (search.status === "NO_AVAILABILITY") {
      conv.scope.notes.push(`Il giocatore ha avviato dal calendario una ricerca per il ${when}, chiusa subito senza disponibilità.`);
    } else {
      conv.scope.draft = undefined;
      conv.scope.notes.push(`Il giocatore ha avviato dal calendario una ricerca per il ${when}.`);
    }
    if (live) {
      const t = makeTurn({ user, channel: "pwa", conv });
      const widgets = validateWidgets(searchWidgets(t, search).filter((w) => w.type === "result_card"));
      if (widgets.length) {
        tagGroups(widgets, conv.scope.pending);
        await addMessage(conv.id, "assistant", null, widgets);
        conv.scope.last = { options: renderForText("", widgets, conv.scope.pending).options };
      }
    }
    await saveScope(conv, { touch: false });
    if (live) bus.publish({ type: "chat.message", userId, conversationId: conv.id });
  }).catch((e) => console.error("[agent] form search note failed:", (e as Error).message));
}

/**
 * Nota per il modello nella chat di un gestore (nessun messaggio, nessun turno): il prossimo messaggio scritto la trova.
 * Passa dalla coda dei turni della chat, come gli avvisi del giocatore.
 */
/**
 * Conferma dell'annullamento sui canali testuali (WhatsApp, Telegram): nella chat del gestore una azione «sì» silenziosa e una nota per
 * il modello. Il tocco sul pulsante non annulla: solo un «sì» scritto autorizza `cancel_booking`.
 */
export async function armGestoreConflictConfirmation(userId: string, channel: AgentChannel, externalKey: string, p: { bookingId: string; code: string; reason: "already_busy" | "closure" | "other"; details?: string }): Promise<void> {
  const user = await loadAgentUser(userId, "gestore");
  if (!user) return;
  await enqueue(personKey(user.id), async () => {
    const conv = await loadConversation(channel, externalKey, user, { inQueue: true });
    const t = makeTurn({ user, channel, conv });
    const yes = t.act("Annulla la prenotazione", "primary", "conflict_report", { bookingId: p.bookingId, reason: p.reason, ...(p.details ? { details: p.details } : {}), confirm: true }, { yes: true });
    conv.scope.last = { options: [{ n: 0, silent: true, actionId: yes.id, label: "Annulla la prenotazione", yes: true }] };
    // nota legata alla chat: la conferma armata vale solo qui
    conv.scope.chatNotes = [...conv.scope.chatNotes, `(Il gestore ha chiesto di annullare la prenotazione #${p.code.replace(/^#/, "")} (motivo ${p.reason}${p.details ? `: ${cleanText(p.details)}` : ""}) ed è in attesa di conferma. Se risponde sì chiama cancel_booking con booking ${p.code} e reason ${p.reason}; altrimenti non annullare nulla.)`];
    await saveScope(conv);
  });
}

/**
 * Il gestore ha toccato «Segnala variazione» (`cfl:`) sull'avviso di una prenotazione: la prenotazione di cui parla è quella
 * (`lastNotice`), il suo prossimo messaggio la trova insieme alle due azioni possibili. Nessun turno col modello.
 */
export async function recordGestoreVariationPrompt(userId: string, channel: AgentChannel, externalKey: string, p: { bookingId: string; code: string }): Promise<void> {
  const user = await loadAgentUser(userId, "gestore");
  if (!user) return;
  await enqueue(personKey(user.id), async () => {
    const conv = await loadConversation(channel, externalKey, user, { inQueue: true });
    conv.scope.lastNotice = { kind: "booking.notice", bookingId: p.bookingId, at: new Date().toISOString() };
    // niente azioni silenziose né conferme armate prima: il prossimo messaggio descrive la variazione
    conv.scope.last = { options: [] };
    conv.scope.chatNotes = [...conv.scope.chatNotes, `(Il gestore ha toccato «Segnala variazione» sulla prenotazione #${p.code.replace(/^#/, "")} e ha ricevuto la domanda «Che cosa è cambiato?»: il suo prossimo messaggio parla di quella prenotazione. Può avvisare il giocatore di un problema che non impedisce di giocare (add_booking_note) o annullare la prenotazione (cancel_booking); con «altro» chiedi il motivo e se impedisce di giocare.)`].slice(-MAX_NOTES);
    await saveScope(conv);
  });
}

export async function recordGestoreNote(userId: string, channel: AgentChannel, externalKey: string, note: string): Promise<void> {
  const user = await loadAgentUser(userId, "gestore");
  if (!user) return;
  await enqueue(personKey(user.id), async () => {
    const conv = await loadConversation(channel, externalKey, user, { inQueue: true });
    // nota legata alla chat («il suo prossimo messaggio risponde»): la legge solo questa
    if (conv.scope.chatNotes.includes(note)) return;
    conv.scope.chatNotes = [...conv.scope.chatNotes, note].slice(-MAX_NOTES);
    await saveScope(conv);
  });
}

/** La verifica è ancora in attesa del sì/no del gestore (non già risposta, non scaduta). */
async function checkStillAsking(checkId: string): Promise<boolean> {
  const [c] = await db
    .select({ status: schema.availabilityChecks.status, yesAt: schema.availabilityChecks.yesAt })
    .from(schema.availabilityChecks)
    .where(eq(schema.availabilityChecks.id, checkId))
    .limit(1);
  return c?.status === "CHECKING" && !c.yesAt;
}

async function recordInConversation(user: AgentUser, tg: { channel: AgentChannel; externalKey: string }, p: NoticeInput, keys: string[]): Promise<void> {
  const [row] = await db
    .select({ role: schema.conversations.role, userId: schema.conversations.userId })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.channel, tg.channel), eq(schema.conversations.externalKey, tg.externalKey)))
    .limit(1);
  // loadConversation azzererebbe lo stato di una chat con altro ruolo/utente; una chat mancante si crea
  if (row && (row.role !== user.role || row.userId !== user.id)) return;
  const conv = await loadConversation(tg.channel, tg.externalKey, user, { inQueue: true });
  if (keys.some((k) => hasNotice(conv.scope, k))) return;
  // il messaggio visibile lo decidono le chiavi della chat (sopra); se raccontarlo al modello lo decide la memoria unica (D76)
  const told = await noticeTold(user.id, user.role, keys);
  const payload = p.payload;
  const isGestore = user.role === "gestore";

  // la proposta non è più da decidere (accettata, rifiutata, persa, ricerca chiusa): in nessuna chat messaggio, nota o memoria
  if (p.kind === "player.option_available") {
    const sid = asStr(payload.searchId);
    const live = sid ? await getSearch(sid) : undefined;
    if (!live || live.userId !== user.id || live.status !== "OPTIONS_AVAILABLE" || !live.options.some((o) => o.optionId === asStr(payload.optionId))) return;
  }

  // l'avviso con alternative è in chat: un «no» scritto può ancora annullare la prenotazione (gate di decline_alternatives)
  if (p.kind === "player.conflict" && payload.alternatives !== 0 && payload.stage !== "cancelled" && asStr(payload.bookingId)) {
    const id = newId();
    conv.scope.proposals[id] = { kind: "conflict", id, bookingId: asStr(payload.bookingId)!, createdAt: new Date().toISOString() };
  }
  const rendered = renderNotification(p.kind, payload, brand);
  const modelText = noticeModelText(p.kind as Exclude<NotificationKind, "move.fallback_call">, payload, tg.channel !== "pwa");
  // un avviso che arma un «sì» silenzioso non lo fa se in chat c'è già qualcosa in attesa di conferma: sceglie il modello, chiedendo
  // (solo ciò che è stato creato negli ultimi 10 minuti: una proposta dimenticata non blocca nulla)
  const fresh = (iso: string) => Date.now() - Date.parse(iso) < ARMED_CONFIRM_TTL_MS;
  const armedNow = armedConflictOf(conv.scope);
  const waiting = [
    ...(conv.scope.last?.options ?? []).filter((o) => o.yes && !o.silent && conv.scope.pending[o.actionId] && fresh(conv.scope.pending[o.actionId]!.createdAt)).map((o) => o.label),
    ...Object.values(conv.scope.proposals).filter((q) => q.kind !== "conflict" && fresh(q.createdAt)).map((q) => `proposta «${q.kind}»`),
    ...(armedNow && Date.now() - armedNow.createdAt < ARMED_CONFIRM_TTL_MS ? ["annullamento di una prenotazione (conferma armata)"] : []),
  ];
  // la proposta della struttura è chiusa senza risposta del giocatore: via i suoi pulsanti «Accetta»/«Rifiuta» da `pending` e dalle opzioni
  if (p.kind === "player.move_result" && payload.requestedBy === "gestore" && asStr(payload.requestId)) dropMoveRequestActions(conv.scope, asStr(payload.requestId)!);
  if (p.kind === "player.option_lost") {
    // la proposta non c'è più: via le sue azioni «sì»/«no» da `pending` e dalle opzioni
    const optionId = asStr(payload.optionId);
    const gone = new Set<string>();
    for (const [id, a] of Object.entries(conv.scope.pending)) if ((a.command === "option_accept" || a.command === "option_decline") && optionId && String(a.args.optionId ?? "") === optionId) gone.add(id);
    for (const id of gone) delete conv.scope.pending[id];
    // le altre schede restano, ma un «sì» all'avviso «non più libero» non deve prenotarne un'altra: solo per nome
    if (conv.scope.last) {
      const left = conv.scope.last.options.filter((o) => !gone.has(o.actionId));
      conv.scope.last = { ...keepLast(conv.scope.last, left), ...(left.length ? { carried: true as const } : {}) };
    }
    if (tg.channel !== "pwa") await addMessage(conv.id, "assistant", rendered.text);
    if (!told) conv.scope.notes = [...conv.scope.notes, `${modelText} Non è più prenotabile: un «sì» del giocatore non lo riguarda.`].slice(-MAX_NOTES);
    for (const k of keys) markNotice(conv.scope, k);
    conv.scope.lastNotice = { kind: p.kind, ...(asStr(payload.searchId) ? { searchId: asStr(payload.searchId) } : {}), ...(optionId ? { optionId } : {}), at: new Date().toISOString() };
    await saveScope(conv);
    if (!told) await markNoticeTold(user.id, user.role, keys);
    if (tg.channel !== "pwa") bus.publish({ type: "chat.message", userId: user.id, conversationId: conv.id });
    return;
  }
  // senza operazione del dispatcher non si scrive in OpenAI (TurnMeter aprirebbe una `conversation_free`): restano le note
  const remote = !told && conv.openaiConversationId && p.ctx ? conv.openaiConversationId : null;
  // senza conversazione OpenAI il modello lo legge dalle note al prossimo turno col modello (già raccontato da un'altra chat: né l'uno né l'altro)
  const toNotes = !told && !remote;
  if (toNotes) conv.scope.notes = [...conv.scope.notes, modelText].slice(-MAX_NOTES);
  // già raccontato altrove, ma qui vale qualcosa in più (un «sì» scritto risponde, un'offerta forse non recapitata): resta una nota di questa chat
  if (told && tg.channel !== "pwa" && modelText !== noticeModelText(p.kind as Exclude<NotificationKind, "move.fallback_call">, payload, false)) {
    conv.scope.chatNotes = [...conv.scope.chatNotes, modelText].slice(-MAX_NOTES);
  }

  if (tg.channel === "pwa" && !isGestore) {
    const t = makeTurn({ user, channel: "pwa", conv });
    const searchOf = async () => {
      const id = asStr(payload.searchId);
      const s = id ? await getSearch(id) : undefined;
      return s && s.userId === user.id ? s : undefined;
    };
    const bookingOf = () => (asStr(payload.bookingId) ? playerBooking(user.id, asStr(payload.bookingId)!) : Promise.resolve(undefined));
    let text: string | null = rendered.title;
    let widgets: ChatWidget[] = [];
    // il motivo e la domanda stanno nella scheda: la bolla resta solo se la scheda manca (decisa dopo validateWidgets)
    let cardCarriesText = false;
    try {
      switch (p.kind) {
        case "player.option_available": {
          const s = await searchOf();
          if (s && asStr(payload.optionId)) widgets = searchWidgets(t, s, { only: asStr(payload.optionId) });
          break;
        }
        case "player.search_exhausted": {
          const s = await searchOf();
          if (s) widgets = searchWidgets(t, s);
          text = t.c.text.noAvailabilityProposal;
          break;
        }
        case "player.booked": {
          const b = await bookingOf();
          if (b) widgets = [bookingCard(t, b)];
          break;
        }
        case "player.booking_note": {
          const b = await bookingOf();
          if (b) widgets = [bookingCard(t, b)];
          text = [`${rendered.title}${asStr(payload.text) ? `: «${asStr(payload.text)}»` : ""}.`, "La prenotazione resta valida."].join(" ");
          break;
        }
        case "player.move_result": {
          const b = await bookingOf();
          if (b) widgets = [bookingCard(t, b)];
          text = rendered.text;
          break;
        }
        case "player.move_request": {
          // la struttura chiede di spostare la partita: «Accetta lo spostamento» (conferma esplicita) o «Rifiuta»; la prenotazione resta com'è
          const b = await bookingOf();
          const rid = asStr(payload.requestId);
          if (b) widgets = [bookingCard(t, b)];
          if (b && rid && (await moveRequestStillPending(rid))) {
            const args = { requestId: rid, bookingId: b.id };
            widgets.push({
              type: "actions",
              actions: [
                t.act(payload.onDecline === "cancel" ? MOVE_PLAYER_YES_LABEL : t.c.label.acceptMove, "primary", "p_move_answer", { ...args, answer: "accept" }, { yes: true }),
                // proposta che annulla se rifiuti: il pulsante dice cosa succede, quindi esegue subito (Trello #111)
                t.act(payload.onDecline === "cancel" ? MOVE_PLAYER_NO_CANCEL_LABEL : t.c.label.declineMove, "secondary", "p_move_answer", { ...args, answer: "decline" }, { no: true }),
              ],
            });
          }
          text = rendered.text;
          break;
        }
        case "player.conflict": {
          const b = await bookingOf();
          const note = reasonLineOf(payload);
          cardCarriesText = true;
          if (payload.stage === "cancelled") {
            const why = conflictReasonOf(payload)?.replace(/[.!?\s]+$/, "");
            const offer = payload.retryOffer === true && !!b;
            // testo di riserva, se la scheda non c'è: la bolla dice tutto
            text = [why ? `${rendered.title}: ${why}.` : `${rendered.title}.`, ...(offer ? [RETRY_OFFER_QUESTION] : [])].join(" ");
            if (b) {
              // motivo e domanda stanno nella scheda; «Cerca un altro campo» / «No, grazie» sono i suoi pulsanti
              const card = bookingCard(t, b, { statusLabel: t.c.label.statusCancelledByStructure, ...(note ? { note } : {}), ...(offer ? { question: RETRY_OFFER_QUESTION } : {}) });
              if (offer && card.type === "result_card") card.actions = [t.act(RETRY_YES_LABEL, "primary", "retry_search", { bookingId: b.id }, { yes: true }), t.act(CONFLICT_NO_LABEL, "ghost", "retry_skip", { bookingId: b.id }, { no: true })];
              widgets = [card];
            }
            break;
          }
          // la domanda è quella del template, senza l'invito ad aprire l'app (qui si risponde coi pulsanti)
          const question = CONFLICT_QUESTION;
          const reason = conflictReasonOf(payload)?.replace(/[.!?\s]+$/, "");
          const noAlternatives = payload.alternatives === 0;
          text = [reason ? `${rendered.title}: ${reason}.` : `${rendered.title}.`, ...(noAlternatives ? [CONFLICT_CANCELLED, t.c.text.noAvailabilityProposal] : [question])].join(" ");
          if (b && noAlternatives) widgets = [bookingCard(t, b, { statusLabel: t.c.label.statusCancelledByStructure, ...(note ? { note } : {}), question: t.c.text.noAvailabilityProposal })];
          else if (b) {
            const card = bookingCard(t, b, { ...(note ? { note } : {}), question });
            if (card.type === "result_card") {
              // come i pulsanti del template WhatsApp (`pcf:`): «Sì, cerca» esegue la richiesta di alternative; «No, grazie»
              // annulla la prenotazione
              card.actions = [t.act(CONFLICT_YES_LABEL, "primary", "alt_request", { bookingId: b.id }, { yes: true }), t.act(CONFLICT_NO_LABEL, "ghost", "alt_decline", { bookingId: b.id }, { no: true })];
            }
            widgets = [card];
          }
          break;
        }
      }
    } catch (e) {
      console.error("[agent] player notice widgets failed:", (e as Error).message);
      widgets = [];
    }
    widgets = validateWidgets(widgets);
    // con la scheda, che porta motivo e domanda, la bolla non serve; senza (prenotazione mancante, errore) resta il testo intero
    if (cardCarriesText && widgets.some((w) => w.type === "result_card")) text = null;
    tagGroups(widgets, conv.scope.pending);
    await addMessage(conv.id, "assistant", text, widgets);
    const options = renderForText(text ?? "", widgets, conv.scope.pending).options;
    // un «sì» scritto dopo l'avviso conferma la sua unica azione «sì», mai una più vecchia: anche senza azioni si azzera
    conv.scope.last = { options };
  } else if (tg.channel !== "pwa") {
    await addMessage(conv.id, "assistant", rendered.text);
    // un altro avviso al gestore: la conferma di annullamento armata prima non vale più (un «sì» che segue risponde a questo avviso)
    const armed = armedConflictOf(conv.scope);
    if (armed) delete conv.scope.pending[armed.id];
    // come nella PWA: le opzioni numerate precedenti non valgono più dopo un nuovo avviso
    conv.scope.last = { options: [] };
    // un «sì»/«no» scritto dopo l'avviso risponde ad esso (azioni silenziose, senza i pulsanti)
    const t = makeTurn({ user, channel: tg.channel, conv });
    const silent = (a: { id: string }, label: string, flag: "yes" | "no"): NumberedOption => ({ n: 0, silent: true, actionId: a.id, label, [flag]: true });
    const options: NumberedOption[] = [];
    const bookingId = asStr(payload.bookingId);
    const arms = ["player.option_available", "player.conflict", "check.request", "gestore.move_request", "player.move_request"].includes(p.kind);
    if (arms && waiting.length) {
      conv.scope.chatNotes = [...conv.scope.chatNotes, `(c'era in sospeso: ${waiting.join(", ")}. Poi è arrivato un nuovo avviso: se risponde solo «sì» o «no» non sai a quale si riferisce, chiedi quale intende.)`].slice(-MAX_NOTES);
    } else if (p.kind === "player.option_available" && asStr(payload.searchId) && asStr(payload.optionId)) {
      // «Vuoi prenotare?»: «sì» autorizza questa proposta (conferma esplicita per option_accept), «no» continua la ricerca
      const args = { searchId: asStr(payload.searchId)!, optionId: asStr(payload.optionId)! };
      options.push(silent(t.act(t.c.label.yesBook, "primary", "option_accept", args, { yes: true }), t.c.label.yesBook, "yes"));
      options.push(silent(t.act(t.c.label.noContinue, "ghost", "option_decline", args, { no: true }), t.c.label.noContinue, "no"));
    } else if (p.kind === "player.conflict" && payload.stage === "cancelled" && payload.retryOffer === true && bookingId) {
      // «Vuoi che cerchi un altro campo alla stessa ora? Rispondimi sì.»: un «sì» scritto lo avvia
      options.push(silent(t.act(RETRY_YES_LABEL, "primary", "retry_search", { bookingId }, { yes: true }), RETRY_YES_LABEL, "yes"));
    } else if (p.kind === "player.conflict" && payload.stage !== "cancelled" && payload.alternatives !== 0 && bookingId) {
      // righe esistenti: problema segnalato con alternative
      options.push(silent(t.act(CONFLICT_YES_LABEL, "primary", "alt_request", { bookingId }, { yes: true }), CONFLICT_YES_LABEL, "yes"));
      options.push(silent(t.act(CONFLICT_NO_LABEL, "ghost", "alt_decline", { bookingId }, { no: true }), CONFLICT_NO_LABEL, "no"));
    } else if (p.kind === "gestore.move_request" && asStr(payload.requestId) && bookingId && (await moveRequestStillPending(asStr(payload.requestId)!))) {
      // «Rispondimi sì o no»: «sì» (conferma esplicita per `moveans:<id>:accept`) accetta, «no» rifiuta; il modello esegue (answer_move_request)
      const args = { requestId: asStr(payload.requestId)!, bookingId };
      options.push(silent(t.act(t.c.label.acceptMove, "primary", "g_move_answer", { ...args, answer: "accept" }, { yes: true }), t.c.label.acceptMove, "yes"));
      options.push(silent(t.act(t.c.label.declineMove, "secondary", "g_move_answer", { ...args, answer: "decline" }, { no: true }), t.c.label.declineMove, "no"));
    } else if (p.kind === "player.move_request" && asStr(payload.requestId) && bookingId && (await moveRequestStillPending(asStr(payload.requestId)!))) {
      // «Rispondimi sì o no»: «sì» (conferma esplicita per `moveans:<id>:accept`) accetta, «no» rifiuta; il modello esegue (answer_move_request)
      const args = { requestId: asStr(payload.requestId)!, bookingId };
      const acceptLabel = payload.onDecline === "cancel" ? MOVE_PLAYER_YES_LABEL : t.c.label.acceptMove;
      options.push(silent(t.act(acceptLabel, "primary", "p_move_answer", { ...args, answer: "accept" }, { yes: true }), acceptLabel, "yes"));
      {
        const declineLabel = payload.onDecline === "cancel" ? MOVE_PLAYER_NO_CANCEL_LABEL : t.c.label.declineMove;
        options.push(silent(t.act(declineLabel, "secondary", "p_move_answer", { ...args, answer: "decline" }, { no: true }), declineLabel, "no"));
      }
    } else if (p.kind === "check.request" && asStr(payload.checkId) && (await checkStillAsking(asStr(payload.checkId)!))) {
      // «Hai un campo libero?»: «sì» / «no» scritto rispondono a QUESTA verifica (ci si ferma al modello se ne restano più d'una)
      const args = { checkId: asStr(payload.checkId)! };
      options.push(silent(t.act(t.c.label.yesFree, "primary", "check_answer", { ...args, answer: "yes" }, { yes: true }), t.c.label.yesFree, "yes"));
      options.push(silent(t.act(t.c.label.noBusy, "secondary", "check_answer", { ...args, answer: "no", immediate: true }, { no: true }), t.c.label.noBusy, "no"));
    }
    conv.scope.last = { options };
  }
  for (const k of keys) markNotice(conv.scope, k);
  conv.scope.lastNotice = {
    kind: p.kind,
    ...(asStr(payload.bookingId) ? { bookingId: asStr(payload.bookingId) } : {}),
    ...(asStr(payload.checkId) ? { checkId: asStr(payload.checkId) } : {}),
    ...(asStr(payload.requestId) ? { requestId: asStr(payload.requestId) } : {}),
    ...(asStr(payload.searchId) ? { searchId: asStr(payload.searchId) } : {}),
    ...(asStr(payload.optionId) ? { optionId: asStr(payload.optionId) } : {}),
    at: new Date().toISOString(),
  };
  await saveScope(conv);
  bus.publish({ type: "chat.message", userId: user.id, conversationId: conv.id });
  if (toNotes) await markNoticeTold(user.id, user.role, keys);

  if (remote) {
    // direttamente nell'operazione del dispatcher: TurnMeter aprirebbe una `conversation_free` per ogni avviso
    const add = () => addConversationItems(remote, [{ role: "assistant", text: modelText }], SIDE_CALL);
    try {
      await runInOperation(p.ctx!, add);
      await markNoticeTold(user.id, user.role, keys);
    } catch (e) {
      console.error("[agent] notice conversation items failed:", (e as Error).message);
      // la memoria non è partita: il modello lo leggerà dalle note (ancora dentro la coda del turno)
      conv.scope.notes = [...conv.scope.notes, modelText].slice(-MAX_NOTES);
      await saveScope(conv);
      await markNoticeTold(user.id, user.role, keys);
    }
  }
}

const MODE_STEM = /manual|automatic|(?<![\p{L}])auto(?![\p{L}])|a mano/iu;
/** La risposta intera e solo (un sì e) la scelta della modalita: l'unica forma che la imposta. */
const MODE_REPLY = /^(?:(?:s[iì]|ok|okay|va bene|certo|perfetto|d['’]accordo)\s*,?\s*)?(?:(?:fai|in|la modalit[aà]|modalit[aà])\s+)*(manuale|automatic[ao])\s*[.!]?$/iu;

/**
 * «sì» in chat: conferma l'unica azione "yes" dell'ultimo messaggio (anche silenziosa). Con piu azioni "yes" (es. piu proposte
 * disponibili) non conferma nulla: l'utente deve toccare o scrivere il nome della scheda (vedi `resolveOptionReply`).
 * Scelte portate avanti da un messaggio precedente (`carried`): il modello ha parlato nel frattempo, un «sì» secco non conferma nulla.
 * Una risposta che e solo la scelta della modalita («manuale», «sì, in manuale», «ok automatica») con una sola
 * autorizzazione della ricerca in attesa sceglie la modalita di quella ricerca e la autorizza (il modello poi chiama
 * start_search). Ogni altra frase che nomina una modalita («sì, niente automatica», «sì, a mano») non autorizza nulla.
 */
function markConfirmation(t: TurnCtx, text: string): void {
  if (t.conv.scope.last?.carried) return;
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
  if (yes.length !== 1) return;
  const p = t.conv.scope.pending[yes[0]!.actionId]!;
  if (!confirmsReply(reply, yes[0]!.label)) return;
  // conferma del rifiuto che annulla: dopo 10 minuti il «sì» non vale piu' (Trello #111)
  if (typeof p.args.confirmedAt === "string" && t.now.getTime() - Date.parse(p.args.confirmedAt) > MOVE_DECLINE_CONFIRM_TTL_MS) return;
  const key = authKeyOf(p.command, p.args);
  if (key) t.authorized.add(key);
}

/**
 * Le parole di prima di #110 per le stesse azioni: il gestore può ancora scrivere «sì, riapri il campo» o «conferma apertura»
 * (l'etichetta oggi dice «disponibile»). Valgono come un'etichetta in più, con le stesse regole.
 */
const LABEL_ALIASES: Record<string, readonly string[]> = {
  [copy().label.confirmOpen]: ["Conferma apertura", "Apri"],
  [copy().label.reopenField]: ["Riapri il campo"],
  [CLOSURE_COPY.reopenButton]: ["Riapri la struttura"],
};

/** Conferma scritta: la frase intera è fatta di parole di conferma e di parole dell'etichetta dell'azione in attesa («sì, annulla la prenotazione»). */
function confirmsReply(reply: string, label: string): boolean {
  return [label, ...(LABEL_ALIASES[label] ?? [])].some((l) => isAffirmative(reply, l));
}

/** «no» secco alla verifica: solo il no (e «occupato»), niente correzioni o altro («no scusa è domani» va al modello). */
/** «sì» secco alla verifica: solo il sì (e «libero»), niente altro: «sì, alle 21», «sì dalle 19», «ok vediamo» vanno al modello. */
const PLAIN_YES = /^\s*(s[iì]|s[iì],? libero|s[iì],? certo|libero|è libero|e libero|ok|certo|va bene)\s*[.!]*\s*$/iu;
const PLAIN_NO = /^\s*(no|occupato|è occupato|e occupato|no,? occupato|no grazie|purtroppo no)\s*[.!]*\s*$/iu;

/**
 * «sì» o «no» scritto dopo l'avviso di una verifica: l'azione silenziosa di quella verifica, ma solo se è l'unica verifica in
 * attesa del gestore (nel DB, adesso) e se è proprio quella dell'ultimo avviso della chat; altrimenti null e decide il modello,
 * che nel prompt vede le verifiche in dettaglio e chiede quale. I pulsanti `chk:` restano e non passano di qui.
 */
async function silentCheckAnswer(scope: AgentScope, structureIds: string[], text: string): Promise<{ actionId: string; label: string } | null> {
  // «sì...», «sì?», un emoji o una faccina non rispondono alla verifica
  if (!isPlainReply(text.trim())) return null;
  const wantYes = PLAIN_YES.test(text);
  const wantNo = !wantYes && PLAIN_NO.test(text);
  if (!wantYes && !wantNo) return null;
  const hits = (scope.last?.options ?? []).filter((o) => o.silent && scope.pending[o.actionId]?.command === "check_answer" && (wantYes ? o.yes : o.no));
  if (hits.length !== 1) return null;
  const checks = await pendingChecks(structureIds);
  if (checks.length !== 1 || checks[0]!.yesAt || checks[0]!.id !== String(scope.pending[hits[0]!.actionId]!.args.checkId ?? "")) return null;
  return { actionId: hits[0]!.actionId, label: hits[0]!.label };
}

/** Scadenza della conferma armata dopo un tocco su «Chiusura» / «Prenotazione esterna» (WhatsApp, Telegram). */
const ARMED_CONFIRM_TTL_MS = 10 * 60_000;

/** L'unica azione «sì» è la conferma silenziosa di un annullamento del gestore (`conflict_report` con `confirm: true`). */
function armedConflictOf(scope: AgentScope): { id: string; createdAt: number; bookingId: string } | null {
  // scelte portate avanti (dopo un'altra azione o un avviso): un sì non vale piu come la conferma armata
  if (scope.last?.carried) return null;
  const yes = (scope.last?.options ?? []).filter((o) => o.yes && scope.pending[o.actionId]);
  if (yes.length !== 1 || !yes[0]!.silent) return null;
  const p = scope.pending[yes[0]!.actionId]!;
  if (p.command !== "conflict_report" || p.args.confirm !== true) return null;
  return { id: yes[0]!.actionId, createdAt: Date.parse(p.createdAt), bookingId: String(p.args.bookingId ?? "") };
}

/**
 * Un altro avviso è arrivato nella chat del gestore (verifica, prenotazione…): la conferma armata non vale più, un «sì» che segue
 * risponde all'ultimo avviso. Nessuna chat viene creata.
 */
export async function disarmGestoreConfirmation(channel: AgentChannel, externalKey: string): Promise<void> {
  const [row] = await db
    .select({ role: schema.conversations.role, userId: schema.conversations.userId })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, externalKey)))
    .limit(1);
  if (row?.role !== "gestore" || !row.userId) return;
  const user = await loadAgentUser(row.userId, "gestore");
  if (!user) return;
  await enqueue(personKey(user.id), async () => {
    const conv = await loadConversation(channel, externalKey, user, { inQueue: true });
    const armed = armedConflictOf(conv.scope);
    if (!armed) return;
    delete conv.scope.pending[armed.id];
    conv.scope.last = { options: [] };
    await saveScope(conv);
  });
}

/** Chiamate accessorie dei turni deterministici: poco tempo e nessun retry, il turno non deve aspettare. */
const SIDE_CALL = { timeout: 5000, maxRetries: 0 };

async function ensureOpenAIConversation(t: TurnCtx, options?: { timeout?: number; maxRetries?: number }): Promise<string> {
  if (t.conv.openaiConversationId) return t.conv.openaiConversationId;
  const id = await t.meter.run(() =>
    createConversation({ channel: t.channel, userId: t.user.id, conversationId: t.conv.id }, options),
  );
  await saveMemoryConversation(t.conv, t.user.id, t.user.role, id);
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
 * Nella finestra di 24 ore conta anche il tetto di sicurezza dei token (`agentTokensPerDay`, ogni piano e ruolo), con lo stesso esito.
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
    const hit =
      (row?.hour ?? 0) >= domainConfig.agentTurnsPerHour ? "hour" : (row?.day ?? 0) >= domainConfig.agentTurnsPerDay || (await tokenCeilingReached(userId, now, tx)) ? "day" : null;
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
/** Telegram: i bottoni con URL di un testo fisso (nelle altre risposte nessuno). */
const planLinks = new WeakMap<TurnCtx, Array<{ label: string; url: string }>>();
/** Turno bloccato dal tetto CON il messaggio «Hai mandato tanti messaggi…»: le scelte in sospeso restano ma `carried`. */
const notifiedBlock = new WeakSet<TurnCtx>();
/** Turni bloccati oltre il primo del periodo: nessun messaggio dell'assistente. */
const silenced = new WeakSet<TurnCtx>();

/** Prenotazione in corso: una ricerca viva, oppure bozza, riepilogo o azione in attesa nella chat da meno di 30 minuti (il tetto non la interrompe). */
async function bookingInProgress(userId: string, s: AgentScope, now: Date): Promise<boolean> {
  if ((s.draft && isFresh(s.draftAt, now)) || isFresh(s.recap?.shownAt, now) || Object.values(s.pending).some((p) => isFresh(p.createdAt, now))) return true;
  const [active] = await db
    .select({ id: schema.searches.id })
    .from(schema.searches)
    .where(and(eq(schema.searches.userId, userId), inArray(schema.searches.status, [...ACTIVE_SEARCH])))
    .limit(1);
  return Boolean(active);
}

/**
 * Piani (Trello #115): il testo fisso che sostituisce il modello, o null se il turno prosegue.
 * Giocatore sul piano Free oltre il tetto giornaliero senza prenotazione in corso; gestore con il servizio scaduto.
 */
async function planGateText(user: Pick<AgentUser, "id" | "role">, scope: AgentScope, now: Date): Promise<string | null> {
  try {
    if (user.role === "gestore") return (await gestoreServiceExpired(user.id)) ? planCopy().gestoreExpiredChat : null;
    if (user.role === "player" && (await dailyCapReached(user.id)) && !(await bookingInProgress(user.id, scope, now))) return planCopy().dailyCap;
  } catch (e) {
    console.error("[agent] plan gate failed:", (e as Error).message);
  }
  return null;
}

/** Turno col modello dietro al tetto per account: oltre il tetto non chiama il modello. */
async function guardedModelTurn(t: TurnCtx, text: string): Promise<string> {
  const planText = await planGateText(t.user, t.conv.scope, t.now);
  if (planText !== null) {
    unproposed.add(t);
    if (t.user.role === "player") await markBlocked(currentSession()?.sessionId, "plan_daily_cap").catch((e) => console.error("[sessions] markBlocked failed:", (e as Error).message));
    // «Vedi i piani»: nell'app e un link nel testo (percorso relativo), su Telegram un bottone con URL; WhatsApp solo l'etichetta
    if (t.user.role === "player" && planText === planCopy().dailyCap) planLinks.set(t, [{ label: planCopy().dailyCapLink, url: `${env.WEB_BASE_URL.replace(/\/$/, "")}/account/piano` }]);
    return planText;
  }
  let res: Awaited<ReturnType<typeof reserveModelTurn>>;
  try {
    res = await reserveModelTurn(t.user.id, { role: t.user.role, conversationId: t.conv.id, channel: t.channel });
  } catch (e) {
    console.error("[agent] turn cap check failed:", (e as Error).message);
    unproposed.add(t);
    await markBlocked(currentSession()?.sessionId, "agent_error").catch(() => undefined);
    return t.c.text.error;
  }
  if (res) {
    unproposed.add(t);
    // l'audit del tetto e' scritto una volta per periodo: il blocco della sessione si segna a ogni turno respinto
    await markBlocked(currentSession()?.sessionId, res.hit === "hour" ? "rate_limit_hour" : "rate_limit_day").catch((e) => console.error("[sessions] markBlocked failed:", (e as Error).message));
    if (!res.notify) {
      silenced.add(t);
      return "";
    }
    notifiedBlock.add(t);
    return t.c.text.rateLimited;
  }
  // turno ammesso: se prima era bloccata, la sessione torna a rispondere (un errore del turno la blocca di nuovo)
  await clearBlocked(currentSession()?.sessionId).catch((e) => console.error("[sessions] clearBlocked failed:", (e as Error).message));
  return modelTurn(t, text);
}

/** La conversazione OpenAI non c'è più (404) o è rimasta con una chiamata di strumento senza risposta (400): la memoria è da buttare. */
function isBrokenConversation(e: unknown): boolean {
  const { status, message } = e as { status?: number; message?: string };
  return (status === 404 && /conversation/i.test(message ?? "")) || (status === 400 && /tool output|function[_ ]call/i.test(message ?? ""));
}

async function modelTurn(t: TurnCtx, text: string): Promise<string> {
  const run = { toolsRan: false };
  try {
    // le note generali delle altre chat della persona: le legge questo turno, una volta sola
    await takeNotesFromOtherChats(t.conv, t.user.id, t.user.role);
    const { notes, chatNotes } = t.conv.scope;
    try {
      return await modelRounds(t, text, run);
    } catch (e) {
      if (!isBrokenConversation(e)) throw e;
      // memoria rotta: si butta; si riprova UNA volta con una conversazione nuova, solo se nessuno strumento è già partito (mai rieseguirli)
      console.error("[agent] broken conversation, memory dropped:", (e as Error).message);
      await dropMemory(t.user.id, t.user.role, { scopes: [t.conv.scope] });
      t.conv.openaiConversationId = null;
      if (run.toolsRan) throw e;
      // il modello non le ha ancora lette: le istruzioni del nuovo tentativo le riportano
      t.conv.scope.notes = notes;
      t.conv.scope.chatNotes = chatNotes;
      return await modelRounds(t, text, run);
    }
  } catch (e) {
    console.error("[agent] model turn failed:", (e as Error).message);
    if (isBrokenConversation(e)) await dropMemory(t.user.id, t.user.role, { scopes: [t.conv.scope] }).catch(() => undefined);
    await markBlocked(currentSession()?.sessionId, "agent_error").catch(() => undefined);
    const code = (e as { code?: string }).code;
    return code === "not_configured" ? t.c.text.notEnabled : t.c.text.error;
  }
}

async function modelRounds(t: TurnCtx, text: string, run: { toolsRan: boolean }): Promise<string> {
  const conversation = await ensureOpenAIConversation(t);
  const instructions = await buildInstructions(t);
  const tools = openaiTools(t.user.role);
  t.conv.scope.notes = []; // le note sono ora nelle istruzioni
  t.conv.scope.chatNotes = [];
  let input: unknown[] = [...(await channelSign(t)).map((i) => ({ role: i.role, content: i.text })), { role: "user", content: text }];
  let last: Array<{ type: "function_call_output"; call_id: string; output: string }> = [];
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
    // il messaggio è entrato in memoria: da qui il canale è questo (la prima volta lo si registra soltanto)
    if (round === 0) await setLastChannel(t.user.id, t.user.role, t.channel).catch((e) => console.error("[agent] last channel failed:", (e as Error).message));
    const calls = (res.output ?? []).filter((o: { type?: string }) => o.type === "function_call") as Array<{
      call_id: string;
      name: string;
      arguments: string;
    }>;
    if (calls.length === 0) return stripMarks(res.output_text ?? "").trim();
    const outputs: typeof last = [];
    for (const c of calls) {
      run.toolsRan = true;
      const result = await callTool(t, c.name, c.arguments);
      outputs.push({ type: "function_call_output", call_id: c.call_id, output: JSON.stringify(result) });
    }
    input = outputs;
    last = outputs;
  }
  // uscita per giri finiti: le ultime chiamate sono rimaste senza risposta e bloccherebbero ogni canale della persona alla prossima richiesta
  try {
    await t.meter.run(() => addConversationItems(conversation, last.map((o) => ({ type: "function_call_output" as const, callId: o.call_id, output: o.output })), SIDE_CALL));
  } catch (e) {
    console.error("[agent] pending tool outputs not saved:", (e as Error).message);
  }
  await markBlocked(currentSession()?.sessionId, "agent_error").catch(() => undefined);
  return t.c.text.error;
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
  const { messages: stored, hasMore } = await listMessages(conv.id, opts);
  const accessTitle = copy().title.completeAccess;
  const marked = stored.map((m) => (m.widgets.length ? { ...m, widgets: markLegacyAccessWidgets(m.widgets, accessTitle) } : m));
  // i pulsanti già usati o scaduti non si mostrano: resta il testo (in una pagina precedente la conversazione è comunque andata avanti)
  const messages = pruneSpentActions(marked, conv.scope.pending, opts.before !== undefined);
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

/**
 * Trascrizione di un messaggio vocale (UC02): misurata nell'operazione del turno, audio mai conservato. Vale il blocco del piano come in
 * chat e una quota propria (`transcription.ts`): oltre, `TranscriptionRefused` e il fornitore non è chiamato.
 */
export async function transcribeForUser(
  user: { id: string; role: "player" | "gestore" },
  file: File,
  transcribe: (f: File) => Promise<{ text: string }>,
): Promise<string> {
  const au = await loadAgentUser(user.id, user.role);
  if (!au) throw Object.assign(new Error("user_not_found"), { status: 404 });
  const scope = (await peekScope("pwa", au.id, au.id)) ?? emptyScope();
  if ((await planGateText(au, scope, new Date())) !== null) throw new TranscriptionRefused("transcription_plan_limit");
  if (!(await reserveTranscription(au))) throw new TranscriptionRefused("transcription_limit");
  const meter = new TurnMeter(au, "pwa");
  // la trascrizione di una nota vocale e' consumo della sessione PWA dell'utente
  let sessionId: string | undefined;
  try {
    const conv = await loadConversation("pwa", au.id, au);
    sessionId = await touchSession({ conversationId: conv.id, userId: au.id, role: au.role, channel: "pwa", structureId: au.role === "gestore" ? (au.structureIds[0] ?? null) : null });
  } catch (e) {
    console.error("[sessions] touch failed:", (e as Error).message);
  }
  const run = () => meter.run(() => transcribe(file));
  const r = await (sessionId ? runInSession(sessionId, run) : run());
  return r.text.trim();
}
