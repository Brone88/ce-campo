/**
 * Canale realtime: EventSource su GET /api/events (cookie di sessione, `withCredentials`).
 * Gli eventi del server sono *nominati* (`event: search.updated`): si ascolta ogni tipo con addEventListener.
 * Ogni evento invalida le query interessate (TanStack Query);
 * Riconnessione: EventSource riprova da solo (`retry: 3000` del server); se il browser chiude la connessione
 * (stato CLOSED) la riapriamo noi con backoff.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { getTabId, startPresence } from "./presence";
import { PushOpenListener } from "./pushOpen";
import { startPushSession, syncPushSubscription } from "./push";
import { useMe } from "./session";
import { useVapidPublicKey } from "../config/ConfigProvider";

export const REALTIME_EVENTS = ["search.updated", "option.updated", "booking.committed", "check.created", "check.updated", "calendar.updated", "chat.message", "booking.updated", "move.requested", "move.updated", "notice.updated", "bookings.seen"] as const;
export type RealtimeEventType = (typeof REALTIME_EVENTS)[number];

export interface RealtimeEvent {
  type: RealtimeEventType;
  [k: string]: unknown;
}

/** Quali query invalida ciascun evento (separato dal canale, per i test). */
export function applyRealtimeEvent(qc: QueryClient, e: RealtimeEvent): void {
  const inv = (...key: unknown[]) => void qc.invalidateQueries({ queryKey: key });
  switch (e.type) {
    case "search.updated":
    case "option.updated":
      inv("search");
      inv("bookings");
      break;
    case "booking.committed":
      inv("bookings");
      inv("search");
      inv("gestore", "bookings");
      inv("gestore", "calendar");
      break;
    case "booking.updated":
      inv("bookings");
      inv("gestore", "bookings");
      inv("gestore", "calendar");
      break;
    case "chat.message":
      inv("chat");
      break;
    case "calendar.updated":
      inv("gestore", "calendar");
      inv("gestore", "checks");
      break;
    case "check.created":
    case "check.updated":
      inv("gestore", "checks");
      break;
    case "move.requested":
    case "move.updated":
      inv("gestore", "move-requests");
      inv("gestore", "bookings");
      inv("gestore", "calendar");
      break;
    case "bookings.seen":
      // la campanella: il numero delle prenotazioni nuove e il segno «Nuova» delle righe (Trello #119)
      inv("gestore", "bookings");
      break;
    case "notice.updated":
      // only the player queries that hold this structure: the key is ["notices", ...structureIds]
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "notices" && (typeof e.structureId !== "string" || q.queryKey.includes(e.structureId)) });
      inv("gestore", "notices");
      break;
  }
}

type RealtimeListener = (e: RealtimeEvent) => void;
interface RealtimeValue {
  connected: boolean;
  /** Ascolta gli eventi ricevuti dalla connessione dal vivo (non quelli persi in un'interruzione); l'annullamento si può chiamare più volte. */
  subscribe: (fn: RealtimeListener) => () => void;
}
const RealtimeContext = createContext<RealtimeValue>({ connected: false, subscribe: () => () => undefined });

export const useRealtimeConnected = () => useContext(RealtimeContext).connected;

/** Chiama `handler` a ogni evento di quel tipo ricevuto dal vivo; l'ultimo `handler` passato è quello usato. */
export function useRealtimeEvent(type: RealtimeEventType, handler: RealtimeListener): void {
  const { subscribe } = useContext(RealtimeContext);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => subscribe((e) => e.type === type && latest.current(e)), [subscribe, type]);
}

/** `presence`: per il gestore, la scheda dichiara al server se è visibile (core/presence.ts). */
export function useRealtime({ presence = false }: { presence?: boolean } = {}): RealtimeValue {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const listeners = useRef(new Set<RealtimeListener>());
  const subscribe = useCallback((fn: RealtimeListener) => {
    // un wrapper per ogni chiamata: la stessa funzione registrata due volte (StrictMode) ha due annullamenti indipendenti
    const entry: RealtimeListener = (e) => fn(e);
    listeners.current.add(entry);
    return () => void listeners.current.delete(entry);
  }, []);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let source: EventSource | null = null;
    let timer: number | undefined;
    let attempt = 0;
    let stopped = false;
    let opened = false;
    const reporter = presence ? startPresence() : null;

    const open = () => {
      const es = new EventSource(presence ? api.eventsUrl(getTabId()) : api.eventsUrl(), { withCredentials: true });
      source = es;
      es.onopen = () => {
        attempt = 0;
        // events missed while the stream was down are not replayed: reload the notices and the checks
        if (opened) {
          void qc.invalidateQueries({ queryKey: ["notices"] });
          void qc.invalidateQueries({ queryKey: ["gestore", "checks"] });
          void qc.invalidateQueries({ queryKey: ["gestore", "move-requests"] });
        }
        opened = true;
        setConnected(true);
        reporter?.setOpen(true);
      };
      es.onerror = () => {
        setConnected(false);
        reporter?.setOpen(false);
        if (es.readyState === EventSource.CLOSED && !stopped) {
          es.close();
          attempt += 1;
          timer = window.setTimeout(open, Math.min(30_000, 1000 * 2 ** attempt));
        }
      };
      for (const type of REALTIME_EVENTS) {
        es.addEventListener(type, (ev) => {
          let data: Record<string, unknown> = {};
          try {
            data = JSON.parse((ev as MessageEvent<string>).data) as Record<string, unknown>;
          } catch {
            /* evento non leggibile: si invalida comunque */
          }
          const event = { ...data, type };
          applyRealtimeEvent(qc, event);
          // pagina visibile del gestore: conferma la ricezione della richiesta di spostamento (#113); quella della verifica
          // la dà LiveChecks quando il dialog si apre davvero
          if (presence && type === "move.requested" && document.visibilityState === "visible" && typeof data.requestId === "string") {
            void api.gestore.ackAlert({ kind: "move", id: data.requestId }).catch(() => undefined);
          }
          // un ascoltatore che fallisce non deve fermare gli altri né l'invalidazione già fatta
          for (const fn of [...listeners.current]) {
            try {
              fn(event);
            } catch (err) {
              console.error(err);
            }
          }
        });
      }
    };
    open();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      source?.close();
      reporter?.stop();
    };
  }, [qc, presence]);

  return useMemo(() => ({ connected, subscribe }), [connected, subscribe]);
}

/** Apre il canale una sola volta per la parte autenticata dell'app. */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const user = useMe().data?.user;
  const userId = user?.id;
  const value = useRealtime({ presence: user?.role === "gestore" });
  const vapid = useVapidPublicKey();
  useEffect(() => {
    // Per utente: dopo un cambio utente sullo stesso browser l'endpoint passa al nuovo (upsert lato server).
    if (!userId) return;
    startPushSession();
    void syncPushSubscription(vapid);
  }, [vapid, userId]);
  return (
    <RealtimeContext.Provider value={value}>
      <PushOpenListener />
      {children}
    </RealtimeContext.Provider>
  );
}
