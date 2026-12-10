/**
 * Lo stato vivo delle pratiche della chat del giocatore (Trello #125): le ricerche citate nei messaggi (stesse chiavi
 * di `useLiveSearchOption`, quindi una sola cache), la ricerca attiva e le prenotazioni. Da qui il piano della
 * cronologia (scheda intera o riga di riferimento) e la pratica della scheda fissata.
 */
import { useEffect, useRef } from "react";
import { useIsFetching, useIsMutating, useQueries, useQuery } from "@tanstack/react-query";
import type { Booking, ChatMessage, SearchView } from "@cecampo/shared";
import { CHAT_POST_KEY } from "./useChatController";
import { activeSearchQuery, bookingsQuery } from "../../pages/player/queries";
import { bookingStateOf } from "../bookingStatus";
import { chatStateOf } from "../searchOption";
import { isBookingCard, lastPractice, pickPinned, planThread, type ThreadPlan } from "./bookingGroups";
import type { ResultCardWidget } from "./buttonsUsable";
import type { LiveSource } from "./liveStatus";
import { liveSearchQuery } from "./useLiveSearchOption";

export type PinnedData = { kind: "search"; id: string; group: string; search: SearchView } | { kind: "booking"; id: string; group: string; booking: Booking };

export interface BookingGroups {
  plan: ThreadPlan;
  pinned: PinnedData | null;
  /** La sorgente viva di una scheda (ricerca con la sua opzione, o prenotazione); `undefined` finché non c'è: vale lo stato salvato. */
  source: (w: ResultCardWidget) => LiveSource | undefined;
}

/** `enabled` falso (gestore, chi non può prenotare): nessuna richiesta e nessun piano, la chat resta quella di sempre. */
export function useBookingGroups(messages: readonly ChatMessage[], enabled: boolean, historyLoaded: boolean): BookingGroups | null {
  const activeQ = useQuery(activeSearchQuery(enabled));
  const active = activeQ.data?.search ?? null;
  const bookingsQ = useQuery(bookingsQuery(enabled));
  const bookings = bookingsQ.data;
  const searchesFetching = useIsFetching({ queryKey: ["search"] }) > 0;
  // un invio in chat in corso: la risposta può portare una prenotazione che i dati ancora non hanno
  const posting = useIsMutating({ mutationKey: CHAT_POST_KEY }) > 0;
  const lastBar = useRef<string | null>(null);
  // la ricerca attiva ha già i suoi dati (anche `["search","active"]` si rinfresca con l'SSE): niente richiesta in più se in chat non c'è
  const searchIds = [...new Set(messages.flatMap((m) => m.widgets.flatMap((w) => (w.type === "result_card" && w.refs?.searchId ? [w.refs.searchId] : []))))];
  const queries = useQueries({ queries: searchIds.map((id) => ({ ...liveSearchQuery(id), enabled })) });
  // le ricerche già in cronologia all'apertura: per loro non si fissa nulla in via provvisoria (all'apertura la scheda
  // di una ricerca chiusa partirebbe riga per tornare intera). Si fissa a quel momento, una volta sola.
  const knownAtLoad = useRef<ReadonlySet<string> | null>(null);
  if (historyLoaded && knownAtLoad.current === null) knownAtLoad.current = new Set(searchIds);
  const build = (): BookingGroups => {
    const searches = new Map<string, SearchView>();
    if (active) searches.set(active.id, active);
    queries.forEach((q, i) => {
      if (q.data) searches.set(searchIds[i]!, q.data);
    });
    const bookingById = new Map((bookings ?? []).map((b) => [b.id, b]));

    const bookingOf = (searchId: string, structureId: string | undefined) => {
      const s = searches.get(searchId);
      return s?.bookingId && s.options.some((o) => o.structureId === structureId && o.state === "booked") ? s.bookingId : undefined;
    };
    const last = lastPractice(messages, bookingOf);
    const pickedOf = pickPinned({
      last,
      active: active ? { id: active.id, createdAt: active.createdAt } : null,
      searchStatus: (id) => searches.get(id)?.status,
      searchBooking: (id) => {
        const s = searches.get(id);
        return s?.bookingId ? { bookingId: s.bookingId, endAt: s.endAt } : undefined;
      },
      // solo una ricerca arrivata in questa sessione, mai letta con errore, e con dati in arrivo
      searchSettling: (id) => {
        if (knownAtLoad.current === null || knownAtLoad.current.has(id)) return false;
        const q = queries[searchIds.indexOf(id)];
        if (q !== undefined && q.errorUpdateCount > 0) return false;
        return posting || activeQ.isFetching || (q !== undefined && q.isFetching);
      },
      booking: (id) => bookingById.get(id),
      // se la lettura è fallita non si resta in attesa per sempre: le schede si mostrano come senza fissata
      bookingsLoaded: bookings !== undefined || bookingsQ.errorUpdateCount > 0,
      // con la lettura in errore non si fissa in via provvisoria nemmeno durante un invio: niente riga che torna scheda
      bookingsSettling: bookingsQ.errorUpdateCount === 0 && (bookingsQ.isFetching || posting),
      now: Date.now(),
    });
    let pinned: PinnedData | null = null;
    if (pickedOf?.kind === "search") {
      const search = searches.get(pickedOf.id);
      if (search) pinned = { ...pickedOf, kind: "search", search };
    } else if (pickedOf) {
      const booking = bookingById.get(pickedOf.id);
      if (booking) pinned = { ...pickedOf, kind: "booking", booking };
      else {
        // la prenotazione non è ancora nei dati ma la ricerca da cui nasce sì: la barra resta sulla ricerca nel frattempo
        const from = [...searches.values()].find((s) => s.bookingId === pickedOf.id);
        if (from) pinned = { kind: "search", id: from.id, group: pickedOf.group, search: from };
      }
    }

    // Una prenotazione fissata mentre i dati sono ancora in arrivo: la scheda dell'opzione che sta per diventare la
    // prenotazione (chiave `search:<ricerca>:<struttura>`) non è ancora mappata e, con «Sì, prenota» salvato, resterebbe
    // intera per poi ridursi a riga. Cede il posto subito; le altre schede della ricerca non si toccano.
    const superseded = new Set<string>();
    // La ricerca da cui è nata la prenotazione fissata è la stessa pratica: le sue schede (anche delle altre strutture)
    // restano righe, e toccandole si apre la ricerca.
    const linked = new Set<string>();
    if (pickedOf?.kind === "booking") {
      const b = bookingById.get(pickedOf.id);
      const arriving = !b || searchesFetching || bookingsQ.isFetching || posting;
      // la ricerca d'origine: dalla prenotazione, dalla ricerca viva che la cita o, senza dati, dalla barra di prima
      const sid =
        (b ? b.searchId : undefined) ??
        [...searches.values()].find((s) => s.bookingId === pickedOf.id)?.id ??
        (() => {
          // la barra di prima vale solo se la sua ricerca è ancora in corso o in rilettura (non una chiusa tempo fa)
          const prev = !b && lastBar.current?.startsWith("search:") ? lastBar.current.slice("search:".length) : null;
          const st = prev ? searches.get(prev)?.status : undefined;
          return prev && (st === "SEARCHING" || st === "OPTIONS_AVAILABLE" || searchesFetching) ? prev : null;
        })();
      if (sid) linked.add(`search:${sid}`);
      const structureId = b ? b.structureId : last?.structureId;
      // una ricerca illeggibile (404, rete) non tiene la chiave per sempre: vale solo se è nei dati o in lettura
      if (arriving && sid && structureId && (searches.has(sid) || searchesFetching) && searches.get(sid)?.bookingId !== pickedOf.id) superseded.add(`search:${sid}:${structureId}`);
    }

    const source = (w: ResultCardWidget): LiveSource | undefined => {
      if (isBookingCard(w)) {
        const b = bookingById.get(w.refs!.bookingId!);
        return b ? { booking: b } : undefined;
      }
      const s = w.refs?.searchId ? searches.get(w.refs.searchId) : undefined;
      const option = s?.options.find((o) => o.structureId === w.refs?.structureId);
      return s && option ? { option, status: s.status } : undefined;
    };
    const plan = planThread(messages, {
      bookingOf,
      // il gruppo scelto vale anche se la barra non ha ancora i dati: la scheda intera non compare per poi ridursi a riga
      pinned: pickedOf?.group ?? null,
      superseded,
      linked,
      live: (w) => {
        const src = source(w);
        if (!src) return undefined;
        return "booking" in src ? { state: bookingStateOf(src.booking) } : { state: chatStateOf(src.option, src.status), optionId: src.option.optionId };
      },
    });
    return { plan, pinned, source };
  };
  const result = enabled ? build() : null;
  // la barra di prima si ricorda dopo il disegno, non durante
  const barGroup = result?.pinned?.group ?? null;
  useEffect(() => {
    if (barGroup) lastBar.current = barGroup;
  }, [barGroup]);
  return result;
}
