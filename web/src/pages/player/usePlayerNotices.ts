import { useQuery } from "@tanstack/react-query";
import type { Booking, SearchView } from "@cecampo/shared";
import { useFeatures } from "../../config/ConfigProvider";
import { useMe } from "../../core/session";
import { activeSearchQuery, bookingsQuery } from "./queries";

type SearchOption = SearchView["options"][number];

export type Decision =
  | { kind: "option"; key: string; search: SearchView; option: SearchOption }
  | { kind: "move"; key: string; booking: Booking }
  | { kind: "conflict"; key: string; booking: Booking };

const isFuture = (iso: string) => new Date(iso).getTime() > Date.now();
const byStart = (a: Booking, b: Booking) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime();

/**
 * Stato derivato del campanello del giocatore (D31): nessun registro, nessun letto/non letto.
 * Usa le stesse query di Storico e Home; «Da decidere» accende il pallino, le annullate no.
 */
export function usePlayerNotices() {
  const moveRequests = useFeatures().moveRequests;
  const me = useMe().data;
  const isPlayer = me?.user.role === "player";
  const canBook = isPlayer && (me?.canBook ?? false);
  const bookings = useQuery(bookingsQuery(isPlayer));
  const active = useQuery(activeSearchQuery(canBook));

  const search = active.data?.search ?? null;
  const list = bookings.data ?? [];

  const options: Decision[] = search
    ? search.options.filter((o) => o.state === "available").map((option) => ({ kind: "option", key: option.structureId, search, option }))
    : [];
  const fromBookings: Decision[] = list
    .filter((b) => isFuture(b.startAt))
    .filter((b) => b.status === "CONFLICT_REPORTED" || (b.status === "BOOKED" && moveRequests && b.moveRequest?.requestedBy === "gestore"))
    .sort(byStart)
    .map((booking) => ({ kind: booking.status === "BOOKED" ? "move" : "conflict", key: booking.id, booking }));
  const decisions = [...options, ...fromBookings];
  const cancelled = list.filter((b) => b.status === "CANCELLED" && b.retrySearchAvailable === true && isFuture(b.startAt)).sort(byStart);

  return {
    decisions,
    cancelled,
    hasPending: decisions.length > 0,
    /** «Da decidere» dipende da entrambe le query. */
    decisionsPending: (isPlayer && bookings.isPending) || (canBook && active.isPending),
    decisionsError: bookings.isError || active.isError,
    /** «Annullate» dipende solo dalle prenotazioni. */
    cancelledPending: isPlayer && bookings.isPending,
    cancelledError: bookings.isError,
  };
}
