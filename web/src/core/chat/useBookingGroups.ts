/**
 * Lo stato vivo delle pratiche della chat del giocatore (Trello #125): le ricerche citate nei messaggi (stesse chiavi
 * di `useLiveSearchOption`, quindi una sola cache), la ricerca attiva e le prenotazioni. Da qui il piano della
 * cronologia (scheda intera o riga di riferimento) e la pratica della scheda fissata.
 */
import { useRef } from "react";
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
export function useBookingGroups(messages: readonly ChatMessage[], enabled: boolean): BookingGroups | null {
  const active = useQuery(activeSearchQuery(enabled)).data?.search ?? null;
  const bookingsQ = useQuery(bookingsQuery(enabled));
  const bookings = bookingsQ.data;
  const searchesFetching = useIsFetching({ queryKey: ["search"] }) > 0;
  // un invio in chat in corso: la risposta può portare una prenotazione che i dati ancora non hanno
  const posting = useIsMutating({ mutationKey: CHAT_POST_KEY }) > 0;
  const lastBar = useRef<string | null>(null);
  // la ricerca attiva ha già i suoi dati (anche `["search","active"]` si rinfresca con l'SSE): niente richiesta in più se in chat non c'è
  const searchIds = [...new Set(messages.flatMap((m) => m.widgets.flatMap((w) => (w.type === "result_card" && w.refs?.searchId ? [w.refs.searchId] : []))))];
  const queries = useQueries({ queries: searchIds.map((id) => ({ ...liveSearchQuery(id), enabled })) });
  if (!enabled) return null;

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
  const pickedOf = pickPinned({
    last: lastPractice(messages, bookingOf),
    active: active ? { id: active.id, createdAt: active.createdAt } : null,
    searchStatus: (id) => searches.get(id)?.status,
    booking: (id) => bookingById.get(id),
    bookingsLoaded: bookings !== undefined,
    bookingsSettling: bookingsQ.isFetching || posting,
    now: Date.now(),
  });
  let pinned: PinnedData | null = null;
  if (pickedOf?.kind === "search") {
    const search = searches.get(pickedOf.id);
    if (search) pinned = { ...pickedOf, kind: "search", search };
  } else if (pickedOf) {
    const booking = bookingById.get(pickedOf.id);
    if (booking) pinned = { ...pickedOf, kind: "booking", booking };
  }

  // Una prenotazione fissata mentre i dati sono ancora in arrivo: la ricerca da cui nasce (la barra di prima, o quella
  // della prenotazione) non è ancora mappata sulla prenotazione e le sue schede, magari con «Sì, prenota» salvato,
  // resterebbero intere per poi ridursi a riga. Cedono il posto subito.
  const superseded = new Set<string>();
  if (pickedOf?.kind === "booking") {
    const b = bookingById.get(pickedOf.id);
    const provisional = !b;
    if (provisional || searchesFetching || bookingsQ.isFetching || posting) {
      if (lastBar.current?.startsWith("search:")) superseded.add(lastBar.current);
      if (b?.searchId) superseded.add(`search:${b.searchId}`);
    }
  }
  if (pinned) lastBar.current = pinned.group;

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
    live: (w) => {
      const src = source(w);
      if (!src) return undefined;
      return "booking" in src ? { state: bookingStateOf(src.booking) } : { state: chatStateOf(src.option, src.status), optionId: src.option.optionId };
    },
  });
  return { plan, pinned, source };
}
