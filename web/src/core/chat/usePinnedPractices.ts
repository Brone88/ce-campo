/**
 * Le pratiche fissate in cima ai tab «Chat» e «Calendario» del giocatore (Trello #129): la pratica fissata dalla chat,
 * la ricerca attiva e l'ultima ricerca avviata dal Calendario. Al massimo tre, la ricerca viva per prima, poi le più recenti.
 */
import { useEffect, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useToast } from "../../components/Toast/Toast";
import { useCopy } from "../../lib/useCopy";
import { activeSearchQuery, bookingsQuery } from "../../pages/player/queries";
import { useMe } from "../session";
import { forgetCalendarPractice, markCalendarLive, seenLiveInPage, useCalendarHandoffVersion, useCalendarPractice } from "./calendarPractice";
import { usePinnedOpen } from "./pinned";
import { practiceKey } from "./practiceKey";
import { liveSearchQuery } from "./useLiveSearchOption";
import type { BookingGroups, PinnedData } from "./useBookingGroups";

export const MAX_PINNED = 3;

export const isLiveSearchStatus = (status: string): boolean => status === "SEARCHING" || status === "OPTIONS_AVAILABLE";

const createdAtOf = (p: PinnedData): number => Date.parse(p.kind === "search" ? p.search.createdAt : p.booking.createdAt) || 0;

/** `ready`: la cronologia della chat è arrivata (finché manca non si fissa nulla, come prima). */
export function usePinnedPractices(booking: BookingGroups | null, enabled: boolean, ready: boolean): { practices: PinnedData[]; groups: ReadonlySet<string> } {
  const t = useCopy();
  const toast = useToast();
  const userId = useMe().data?.user.id;
  const { openGroup, setOpenGroup } = usePinnedOpen();
  const activeQ = useQuery(activeSearchQuery(enabled));
  const bookingsQ = useQuery(bookingsQuery(enabled));
  const cal = useCalendarPractice(enabled ? userId : undefined);
  useCalendarHandoffVersion();
  const calQ = useQuery({ ...liveSearchQuery(cal?.searchId), enabled: enabled && cal !== null });

  // l'ultima ricerca del Calendario: viva; oppure prenotata dopo essere stata vista viva in questa pagina, e allora la barra resta
  // e diventa la prenotazione (D60). Ricaricando o dopo «Nuova chat» la prenotata la fissa solo la chat (D54); il resto si dimentica.
  let calPinned: PinnedData | null = null;
  let calDrop = false;
  let calSettled = true;
  if (enabled && cal) {
    const s = calQ.data;
    if (s) {
      if (isLiveSearchStatus(s.status)) {
        markCalendarLive(s.id);
        calPinned = { kind: "search", id: s.id, group: `search:${s.id}`, search: s };
      } else if (s.bookingId && seenLiveInPage(s.id)) {
        const b = bookingsQ.data?.find((x) => x.id === s.bookingId);
        if (!b) calPinned = { kind: "search", id: s.id, group: `search:${s.id}`, search: s };
        else if ((b.status === "BOOKED" || b.status === "CONFLICT_REPORTED") && Date.parse(b.endAt) > Date.now()) calPinned = { kind: "booking", id: b.id, group: `booking:${b.id}`, booking: b };
        else calDrop = true;
      } else calDrop = true;
    } else if (calQ.isError) calDrop = true;
    else calSettled = false;
  }
  useEffect(() => {
    if (calDrop && userId) forgetCalendarPractice(userId);
  }, [calDrop, userId]);

  const candidates: Array<PinnedData | null> = [];
  if (enabled && ready) {
    candidates.push(booking?.pinned ?? null);
    const active = activeQ.data?.search;
    if (active) candidates.push({ kind: "search", id: active.id, group: `search:${active.id}`, search: active });
    candidates.push(calPinned);
  }
  const list: PinnedData[] = [];
  for (const p of candidates) {
    if (!p || list.some((x) => x.group === p.group)) continue;
    // la stessa pratica in due forme: la ricerca già finita in una prenotazione e la prenotazione
    if (p.kind === "booking" && list.some((x) => x.kind === "search" && x.search.bookingId === p.id)) continue;
    if (p.kind === "search" && p.search.bookingId && list.some((x) => x.kind === "booking" && x.id === p.search.bookingId)) continue;
    list.push(p);
  }
  const live = (p: PinnedData) => p.kind === "search" && isLiveSearchStatus(p.search.status);
  const practices = list
    .map((p, i) => ({ p, i }))
    .sort((a, b) => Number(live(b.p)) - Number(live(a.p)) || createdAtOf(b.p) - createdAtOf(a.p) || a.i - b.i)
    .map((x) => x.p)
    .slice(0, MAX_PINNED);
  const groups = new Set(practices.map((p) => p.group));
  // anche la chiave stabile: la barra aperta di una ricerca resta aperta quando la ricerca diventa la sua prenotazione
  const keys = new Set(practices.flatMap((p) => [p.group, practiceKey(p)]));

  // una ricerca vista viva che si chiude senza disponibilità: la barra se ne va, e lo si dice (non all'apertura della pagina)
  const watched = useRef(new Set<string>());
  const [watchedIds, setWatchedIds] = useState<string[]>([]);
  const liveKey = practices.flatMap((p) => (p.kind === "search" && isLiveSearchStatus(p.search.status) ? [p.id] : [])).join(",");
  useEffect(() => {
    const before = watched.current.size;
    for (const id of liveKey ? liveKey.split(",") : []) watched.current.add(id);
    if (watched.current.size !== before) setWatchedIds([...watched.current]);
  }, [liveKey]);
  const results = useQueries({ queries: watchedIds.map((id) => ({ ...liveSearchQuery(id) })) });
  useEffect(() => {
    results.forEach((r, i) => {
      const id = watchedIds[i]!;
      const status = r.data?.status;
      if (!status || !watched.current.has(id) || isLiveSearchStatus(status)) return;
      watched.current.delete(id);
      if (status === "NO_AVAILABILITY") toast(t("search.progress.noAvailability"));
      setWatchedIds([...watched.current]);
    });
  });

  // la pratica aperta che esce dalla lista si chiude (a dati arrivati: durante il caricamento la barra resta com'è)
  const settled = enabled && ready && ((activeQ.isFetched && !activeQ.isFetching) || activeQ.failureCount > 0) && calSettled;
  useEffect(() => {
    if (settled && openGroup && !keys.has(openGroup)) setOpenGroup(null);
  });
  return { practices, groups };
}
