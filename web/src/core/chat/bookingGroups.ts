/**
 * Pratiche della chat del giocatore (Trello #125, D54): la stessa ricerca o prenotazione compare in più messaggi.
 * Qui, senza React, si decide quale scheda resta intera, quali diventano righe di riferimento e quale pratica sta
 * nella scheda fissata. Chiave di una scheda: `booking:<id>`, altrimenti `search:<searchId>:<structureId>`.
 * Gruppo (la pratica): `booking:<id>` per una prenotazione o per l'opzione prenotata di una ricerca, altrimenti `search:<searchId>`.
 */
import type { ChatMessage, ChatResultState, ChatWidget } from "@cecampo/shared";
import { buttonsUsable, type LiveCardState, type ResultCardWidget } from "./buttonsUsable";

export type CardPlan = "card" | "ref";

const isResultCard = (w: ChatWidget): w is ResultCardWidget => w.type === "result_card";

/** Scheda «Completa il tuo accesso», marcata dal server. */
export const isAccessWidget = (w: ChatWidget): boolean => (w.type === "result_card" && w.refs?.access === true) || (w.type === "actions" && w.access === true);

/** Schede evento (domanda, motivo, campo di testo, righe, conseguenze, aspetto proprio): restano sempre intere. */
export const isEventCard = (w: ResultCardWidget): boolean => Boolean(w.note || w.question || w.noteInput || w.lines || w.impact || w.look);

/**
 * Una scheda di prenotazione: solo `bookingCard` del server mette `endsAt`. Le proposte di un altro campo dopo un
 * problema segnalato hanno `bookingId` ma non `endsAt`: restano intere, con il loro stato e il loro pulsante.
 */
export const isBookingCard = (w: ChatWidget): boolean => isResultCard(w) && Boolean(w.refs?.bookingId) && !w.refs?.searchId && w.endsAt !== undefined;

/** Un elenco di prenotazioni (≥2 schede di prenotazione nello stesso messaggio): resta intero e non fissa nulla. */
export function isListing(m: ChatMessage): boolean {
  return m.widgets.filter(isBookingCard).length >= 2;
}

export function cardKey(w: ChatWidget): string | null {
  if (!isResultCard(w)) return null;
  if (isBookingCard(w)) return `booking:${w.refs!.bookingId}`;
  if (w.refs?.searchId && w.refs.structureId) return `search:${w.refs.searchId}:${w.refs.structureId}`;
  return null;
}

/** `bookingOf`: la prenotazione di una ricerca, solo per la sua opzione prenotata (dallo stato vivo della ricerca). */
export type BookingOfOption = (searchId: string, structureId: string | undefined) => string | undefined;

export function groupOf(w: ChatWidget, bookingOf: BookingOfOption): string | null {
  if (!isResultCard(w) || !w.refs) return null;
  if (isBookingCard(w)) return `booking:${w.refs!.bookingId}`;
  if (!w.refs.searchId) return null;
  const booking = bookingOf(w.refs.searchId, w.refs.structureId);
  return booking ? `booking:${booking}` : `search:${w.refs.searchId}`;
}

/** Il percorso della pratica quando la scheda fissata non è più lei. */
export function pathOfGroup(group: string): string | null {
  if (group.startsWith("booking:")) return `/storico/${group.slice("booking:".length)}`;
  if (group.startsWith("search:")) return `/prenota/ricerca/${group.slice("search:".length)}`;
  return null;
}

export const planKey = (m: ChatMessage, index: number): string => `${m.id}#${index}`;

export interface ThreadPlan {
  /** Per ogni widget (chiave `planKey`): scheda intera o riga di riferimento. */
  plans: ReadonlyMap<string, CardPlan>;
  /** Il gruppo di ogni scheda con una chiave (`planKey`). */
  groups: ReadonlyMap<string, string>;
}

export interface PlanContext {
  bookingOf: BookingOfOption;
  /** Il gruppo della scheda fissata, se c'è. */
  pinned: string | null;
  /**
   * Chiavi di scheda (`cardKey`) che stanno per diventare la pratica fissata (l'opzione prenotata, finché i dati non
   * l'hanno ancora mappata sulla prenotazione): sono riferimenti anche con i pulsanti salvati ancora «usabili».
   */
  superseded?: ReadonlySet<string>;
  /** Gruppi della stessa pratica della fissata (la ricerca da cui è nata la prenotazione): righe come la fissata. */
  linked?: ReadonlySet<string>;
  /** Lo stato vivo di ciò che la scheda mostra, se si conosce. */
  live: (w: ResultCardWidget) => LiveCardState | undefined;
}

/** Se una scheda può diventare riferimento: ha una chiave, non è una scheda evento, di accesso o di un elenco. */
function compactable(m: ChatMessage, w: ChatWidget): w is ResultCardWidget {
  return isResultCard(w) && !isAccessWidget(w) && !isEventCard(w) && !isListing(m) && cardKey(w) !== null;
}

/**
 * Per ogni chiave solo l'ultima occorrenza è primaria; le altre sono riferimenti. Se il gruppo è fissato anche la
 * primaria è un riferimento, salvo pulsanti ancora usabili. Il resto resta sempre intero.
 */
export function planThread(messages: readonly ChatMessage[], ctx: PlanContext): ThreadPlan {
  const plans = new Map<string, CardPlan>();
  const groups = new Map<string, string>();
  const seen = new Set<string>();
  for (let mi = messages.length - 1; mi >= 0; mi--) {
    const m = messages[mi]!;
    if (m.role === "user") continue;
    for (let i = m.widgets.length - 1; i >= 0; i--) {
      const w = m.widgets[i]!;
      const k = planKey(m, i);
      if (!compactable(m, w)) {
        plans.set(k, "card");
        continue;
      }
      const key = cardKey(w)!;
      const group = groupOf(w, ctx.bookingOf);
      if (group) groups.set(k, group);
      if (seen.has(key)) {
        plans.set(k, "ref");
        continue;
      }
      seen.add(key);
      const standsIn = ctx.superseded?.has(key) === true;
      const pinned = group !== null && (group === ctx.pinned || ctx.linked?.has(group) === true);
      plans.set(k, (pinned || standsIn) && (standsIn || !buttonsUsable(w, ctx.live(w))) ? "ref" : "card");
    }
  }
  return { plans, groups };
}

/** Ciò che la scheda salvata dice della pratica (stato e, per una prenotazione, fine): vale come ripiego finché i dati vivi non ci sono. */
export interface LastPractice {
  group: string;
  at: string;
  state?: ChatResultState | undefined;
  endsAt?: string | undefined;
  /** La struttura della scheda salvata. */
  structureId?: string | undefined;
  /** La scheda è di una ricerca e la sua pratica è diventata una prenotazione (gruppo mappato dalla ricerca viva). */
  viaSearch?: string | undefined;
}

/** L'ultima pratica di cui si è parlato in chat (non da un elenco, non la scheda di accesso) e il momento del messaggio. */
export function lastPractice(messages: readonly ChatMessage[], bookingOf: BookingOfOption): LastPractice | null {
  for (let mi = messages.length - 1; mi >= 0; mi--) {
    const m = messages[mi]!;
    if (m.role === "user" || isListing(m)) continue;
    for (let i = m.widgets.length - 1; i >= 0; i--) {
      const w = m.widgets[i]!;
      if (isAccessWidget(w)) continue;
      const group = groupOf(w, bookingOf);
      if (group && isResultCard(w)) {
        const viaSearch = group.startsWith("booking:") && !isBookingCard(w) ? w.refs?.searchId : undefined;
        return { group, at: m.createdAt, state: w.state, endsAt: w.endsAt, structureId: w.refs?.structureId, viaSearch };
      }
    }
  }
  return null;
}

export type Pinned = { kind: "search"; id: string; group: string } | { kind: "booking"; id: string; group: string };

const ACTIVE_STATUSES: ReadonlySet<string> = new Set(["SEARCHING", "OPTIONS_AVAILABLE"]);

export interface PinnedInput {
  last: LastPractice | null;
  /** La ricerca attiva del giocatore, anche avviata dal Modulo. */
  active: { id: string; createdAt: string } | null;
  /** Lo stato di una ricerca, se si conosce. */
  searchStatus: (id: string) => string | undefined;
  /** Una prenotazione, se si conosce. */
  booking: (id: string) => { status: string; endAt: string } | undefined;
  /** Le prenotazioni sono arrivate: finché mancano, una prenotazione citata non si dà per non fissabile. */
  bookingsLoaded: boolean;
  /** I dati sono in arrivo (rilettura in corso, o un invio in chat): solo allora la scheda salvata fissa in via provvisoria. */
  bookingsSettling?: boolean;
  /** Una ricerca arrivata in questa sessione con i dati in arrivo (lettura o invio in chat): finché il suo stato non si conosce si fissa. */
  searchSettling?: (id: string) => boolean;
  /** La prenotazione in cui una ricerca è finita e la fine della ricerca, se si conoscono. */
  searchBooking?: (id: string) => { bookingId: string; endAt: string } | undefined;
  now: number;
}

/**
 * Solo l'ultima pratica di cui si è parlato: la ricerca attiva (se più recente dell'ultima citata in chat, o se è lei),
 * oppure la prenotazione citata se prenotata o con problema segnalato e futura. Se l'ultima citata è chiusa, annullata
 * o finita, vale la ricerca attiva (se c'è); altrimenti nessuna.
 */
export function pickPinned({ last, active, searchStatus, booking, bookingsLoaded, bookingsSettling = false, searchSettling = () => false, searchBooking = () => undefined, now }: PinnedInput): Pinned | null {
  const activePinned: Pinned | null = active ? { kind: "search", id: active.id, group: `search:${active.id}` } : null;
  /**
   * Una prenotazione: con i dati vale il suo stato (prenotata o con problema e futura, altrimenti la ricerca attiva); senza
   * dati, se `provisional` e i dati sono in arrivo, si fissa in via provvisoria. `undefined`: nessuna decisione.
   */
  const pinBooking = (id: string, provisional: boolean): Pinned | null | undefined => {
    const b = booking(id);
    if (b) return (b.status === "BOOKED" || b.status === "CONFLICT_REPORTED") && Date.parse(b.endAt) > now ? { kind: "booking", id, group: `booking:${id}` } : activePinned;
    if (provisional && (!bookingsLoaded || bookingsSettling)) return { kind: "booking", id, group: `booking:${id}` };
    return undefined;
  };
  if (active && (!last || last.group === `search:${active.id}` || active.createdAt > last.at)) return activePinned;
  if (!last) return null;
  // l'ultima pratica citata non si può fissare (chiusa, annullata, finita): resta la ricerca attiva, se c'è
  if (last.group.startsWith("search:")) {
    const id = last.group.slice("search:".length);
    const status = searchStatus(id);
    // ricerca appena avviata (la scheda salvata dice «in verifica»), non ancora nei dati: si fissa subito, così le sue
    // schede non compaiono intere per poi ridursi a riga
    if (status === undefined && last.state === "pending" && searchSettling(id)) return { kind: "search", id, group: last.group };
    if (status && ACTIVE_STATUSES.has(status)) return { kind: "search", id, group: last.group };
    // la ricerca è finita in una prenotazione (i dati della ricerca arrivano prima del messaggio e delle prenotazioni):
    // vale la prenotazione, così la barra non sparisce e le schede non tornano intere nel frattempo
    const ended = searchBooking(id);
    if (ended) {
      const pinnedBooking = pinBooking(ended.bookingId, Date.parse(ended.endAt) > now);
      if (pinnedBooking !== undefined) return pinnedBooking;
    }
    return activePinned;
  }
  const id = last.group.slice("booking:".length);
  // la prenotazione non c'è ancora nei dati: vale ciò che dice la scheda salvata (prenotata e futura) o la ricerca viva
  // da cui la scheda è diventata prenotazione (finita più avanti), così la scheda intera non compare per poi ridursi a riga
  const savedPinnable = (last.state === "booked" || last.state === "conflict") && (last.endsAt === undefined || Date.parse(last.endsAt) > now);
  const viaSearch = last.viaSearch ? searchBooking(last.viaSearch) : undefined;
  const searchPinnable = viaSearch?.bookingId === id && Date.parse(viaSearch.endAt) > now;
  const pinnedBooking = pinBooking(id, savedPinnable || searchPinnable);
  if (pinnedBooking !== undefined) return pinnedBooking;
  // prenotazioni ancora in arrivo: niente ricerca attiva provvisoria, che poi lascerebbe il posto alla prenotazione
  return bookingsLoaded ? activePinned : null;
}
