/**
 * Messaggio di stato della ricerca su Telegram (D70, Trello #154): dopo la risposta dell'agente un solo messaggio con una
 * riga per struttura, poi modificato sul posto a ogni cambio. Vale solo per le ricerche avviate dalla chat Telegram
 * (`searchOriginChannel`); WhatsApp, PWA e avvisi dell'outbox restano com'erano.
 * `searches.telegram_status_ref` («chatId:messageId») e' il messaggio vivo; null = nessuno, e a chiusura si azzera.
 * «chatId:0» = messaggio ancora da inviare: un primo invio fallito si ritenta come una modifica, anche dopo un riavvio.
 * Gli errori non escono mai verso il bus o il dominio.
 */
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { features } from "../config/env";
import { db, schema } from "../db/client";
import { searchOriginChannel } from "../domain/channels";
import { bus, type RealtimeEvent } from "../domain/ports";
import { getSearch } from "../domain/search";
import { ACTIVE_SEARCH } from "../domain/slots";
import { runInOperation } from "../metering";
import { editMessageText, sendMessage } from "../metering/providers/telegram";
import { ProviderError } from "../metering/providers/errors";
import { searchStatusText } from "./search-status-text";

const { operations, searches } = schema;

/** `messageId` di un messaggio di stato ancora da inviare (Telegram parte da 1). */
const TO_SEND = 0;

export interface SearchStatusOptions {
  /** Abilita anche senza token Telegram (test). */
  force?: boolean;
  /** Raggruppamento dei cambi ravvicinati (trailing), ms. */
  groupMs?: number;
  /** Attese dei nuovi tentativi dopo un errore ritentabile, ms. */
  retryMs?: number[];
  /** Riallineamento periodico dei messaggi vivi, ms. */
  sweepMs?: number;
}

let unsubscribe: (() => void) | null = null;
let groupMs = 1500;
let retryMs = [5_000, 15_000, 45_000];
/** Cambia a ogni setup/teardown: i cicli in corso si fermano quando non e' piu' il loro. */
let epoch = 0;
let realigned: Promise<void> = Promise.resolve();
/** Una ricerca chiusa non pubblica piu' eventi: se l'ultima modifica e' fallita la riprende il riallineamento periodico. */
let sweep: NodeJS.Timeout | null = null;

interface Entry {
  timer?: NodeJS.Timeout;
  running: boolean;
  dirty: boolean;
}
const entries = new Map<string, Entry>();
const sleepers = new Set<{ timer: NodeJS.Timeout; wake: () => void }>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const s = { timer: setTimeout(() => { sleepers.delete(s); resolve(); }, ms), wake: resolve };
    s.timer.unref();
    sleepers.add(s);
  });
}

const splitRef = (ref: string): { chatId: string; messageId: number } => {
  const i = ref.lastIndexOf(":");
  return { chatId: ref.slice(0, i), messageId: Number(ref.slice(i + 1)) };
};

/** Azzera il messaggio vivo, solo se e' ancora quello letto. */
async function clearRef(searchId: string, ref: string): Promise<void> {
  await db.update(searches).set({ telegramStatusRef: null, telegramStatusText: null }).where(and(eq(searches.id, searchId), eq(searches.telegramStatusRef, ref)));
}

/** Invia il messaggio di stato; il consumo va sull'operazione della ricerca, perche' un nuovo tentativo gira fuori dal turno. */
async function sendStatus(searchId: string, chatId: string, text: string): Promise<string> {
  const [op] = await db
    .select({ id: operations.id })
    .from(operations)
    .where(and(eq(operations.searchId, searchId), eq(operations.type, "search")))
    .orderBy(asc(operations.startedAt))
    .limit(1);
  const send = () => sendMessage(chatId, text);
  const { providerRef } = await (op ? runInOperation({ operationId: op.id, type: "search" }, send) : send());
  return providerRef;
}

/** Un aggiornamento: rilegge tutto, invia il messaggio se manca ancora, modifica il messaggio se il testo e' cambiato, chiude a ricerca conclusa. Lancia solo gli errori del provider. */
async function updateOnce(searchId: string): Promise<void> {
  const [row] = await db.select({ ref: searches.telegramStatusRef, text: searches.telegramStatusText, userId: searches.userId }).from(searches).where(eq(searches.id, searchId));
  const ref = row?.ref;
  if (!row || !ref) return;
  const { chatId, messageId } = splitRef(ref);
  const origin = await searchOriginChannel(row.userId, searchId);
  if (origin?.channel !== "telegram" || origin.address !== chatId) {
    await clearRef(searchId, ref);
    return;
  }
  const view = await getSearch(searchId);
  if (!view) return;
  const { text, final } = searchStatusText(view);
  if (messageId === TO_SEND) {
    // nel frattempo non c'e' piu' nulla in attesa: gli esiti sono gia' arrivati con gli avvisi
    if (final || !view.options.some((o) => o.state === "pending")) return clearRef(searchId, ref);
    let sentRef: string;
    try {
      sentRef = await sendStatus(searchId, chatId, text);
    } catch (e) {
      // errore non del provider (es. consumo non registrato): il messaggio puo' essere partito, non se ne manda un altro
      if (!(e instanceof ProviderError)) await clearRef(searchId, ref);
      throw e;
    }
    await db.update(searches).set({ telegramStatusRef: sentRef, telegramStatusText: text }).where(and(eq(searches.id, searchId), eq(searches.telegramStatusRef, ref)));
    return;
  }
  if (text !== row.text) {
    await editMessageText(chatId, messageId, text);
    await db.update(searches).set({ telegramStatusText: text }).where(and(eq(searches.id, searchId), eq(searches.telegramStatusRef, ref)));
  }
  if (final) await clearRef(searchId, ref);
}

/** `updateOnce` con i nuovi tentativi sugli errori ritentabili; non lancia. */
async function runUpdate(searchId: string, mine: number): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await updateOnce(searchId);
      return;
    } catch (e) {
      if (e instanceof ProviderError && e.retryable) {
        if (attempt >= retryMs.length) {
          console.warn(`[search-status] ${searchId}: aggiornamento non riuscito, riprovo al prossimo cambio o riallineamento`);
          return;
        }
        await sleep(retryMs[attempt]!);
        if (mine !== epoch) return;
        continue;
      }
      if (e instanceof ProviderError) {
        // messaggio non piu' modificabile (cancellato, chat bloccata…): si smette di seguirlo
        console.warn(`[search-status] ${searchId}: ${e.message}`);
        const [row] = await db.select({ ref: searches.telegramStatusRef }).from(searches).where(eq(searches.id, searchId)).catch(() => []);
        if (row?.ref) await clearRef(searchId, row.ref).catch(() => undefined);
        return;
      }
      console.error(`[search-status] ${searchId}:`, (e as Error).message);
      return;
    }
  }
}

/** Esegue gli aggiornamenti di una ricerca uno alla volta; un cambio durante l'esecuzione ne accoda un altro. */
async function runEntry(searchId: string): Promise<void> {
  const mine = epoch;
  const entry = entries.get(searchId) ?? { running: false, dirty: false };
  entries.set(searchId, entry);
  if (entry.running) {
    entry.dirty = true;
    return;
  }
  // parte adesso: un timer gia' armato aprirebbe un secondo ciclo sulla stessa ricerca
  clearTimeout(entry.timer);
  entry.timer = undefined;
  entry.running = true;
  try {
    do {
      entry.dirty = false;
      await runUpdate(searchId, mine);
      if (mine !== epoch) return;
      if (entry.dirty) await sleep(groupMs);
    } while (entry.dirty && mine === epoch);
  } finally {
    entry.running = false;
    if (!entry.timer && entries.get(searchId) === entry) entries.delete(searchId);
  }
}

function schedule(searchId: string): void {
  const existing = entries.get(searchId);
  if (existing) {
    if (existing.running) existing.dirty = true;
    return; // un timer c'e' gia': raccoglie anche questo cambio
  }
  const entry: Entry = { running: false, dirty: false };
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    entries.delete(searchId);
    void runEntry(searchId).catch(() => undefined);
  }, groupMs);
  entry.timer.unref();
  entries.set(searchId, entry);
}

async function onEvent(e: RealtimeEvent): Promise<void> {
  if (e.type !== "search.updated" && e.type !== "option.updated") return;
  if (entries.has(e.searchId)) return schedule(e.searchId);
  // una sola lettura per le ricerche senza messaggio di stato
  const [row] = await db.select({ ref: searches.telegramStatusRef }).from(searches).where(and(eq(searches.id, e.searchId), isNotNull(searches.telegramStatusRef)));
  if (row) schedule(e.searchId);
}

/**
 * Chiede il messaggio di stato dopo la risposta dell'agente; l'invio, con i nuovi tentativi, avviene nella coda della
 * ricerca senza trattenere il webhook. Procede solo per una ricerca attiva, con opzioni in attesa,
 * senza messaggio gia' creato e avviata da questa chat Telegram. Non lancia.
 */
export async function startSearchStatus(searchId: string, chatId: string): Promise<void> {
  try {
    const view = await getSearch(searchId);
    if (!view || !(ACTIVE_SEARCH as readonly string[]).includes(view.status) || !view.options.some((o) => o.state === "pending")) return;
    const [row] = await db.select({ ref: searches.telegramStatusRef }).from(searches).where(eq(searches.id, searchId));
    if (!row || row.ref) return;
    const origin = await searchOriginChannel(view.userId, searchId);
    if (origin?.channel !== "telegram" || origin.address !== chatId) return;
    const saved = await db
      .update(searches)
      .set({ telegramStatusRef: `${chatId}:${TO_SEND}`, telegramStatusText: null })
      .where(and(eq(searches.id, searchId), isNull(searches.telegramStatusRef)))
      .returning({ id: searches.id });
    if (!saved.length) return;
    void runEntry(searchId).catch(() => undefined);
  } catch (e) {
    console.error(`[search-status] avvio ${searchId}:`, (e as Error).message);
  }
}

/** Riallinea in sequenza i messaggi vivi (un riavvio o errori ripetuti possono aver perso cambi). */
async function realign(mine: number): Promise<void> {
  try {
    const rows = await db.select({ id: searches.id }).from(searches).where(isNotNull(searches.telegramStatusRef));
    for (const r of rows) {
      if (mine !== epoch) return;
      await runEntry(r.id);
    }
  } catch (e) {
    console.error("[search-status] riallineamento:", (e as Error).message);
  }
}

/** Ascolto del bus. Idempotente; no-op senza Telegram configurato (salvo `force`). Ritorna se e' attivo. */
export function setupSearchStatus(opts: SearchStatusOptions = {}): boolean {
  if (unsubscribe) return true;
  if (!features.providers.telegram && !opts.force) return false;
  groupMs = opts.groupMs ?? 1500;
  retryMs = opts.retryMs ?? [5_000, 15_000, 45_000];
  const mine = ++epoch;
  unsubscribe = bus.subscribe((e) => void onEvent(e).catch((err) => console.error("[search-status] evento:", (err as Error).message)));
  realigned = realign(mine);
  let busy = true;
  void realigned.finally(() => (busy = false));
  sweep = setInterval(() => {
    if (busy) return;
    busy = true;
    void realign(mine).finally(() => (busy = false));
  }, opts.sweepMs ?? 120_000);
  sweep.unref();
  return true;
}

/** Termina il riallineamento in background lanciato dall'ultimo setup (per i test). */
export const searchStatusRealigned = (): Promise<void> => realigned;

export function teardownSearchStatus(): void {
  unsubscribe?.();
  unsubscribe = null;
  if (sweep) clearInterval(sweep);
  sweep = null;
  epoch++;
  for (const e of entries.values()) if (e.timer) clearTimeout(e.timer);
  entries.clear();
  for (const s of sleepers) {
    clearTimeout(s.timer);
    s.wake();
  }
  sleepers.clear();
}
