/**
 * Logica della chat dell'agente, condivisa da `ChatView` (schermata intera) e dalla chat fissa del gestore:
 * cronologia (GET /api/chat/history), invio (POST /api/chat/messages), azioni dei widget, «Nuova chat».
 *
 * - Bolla ottimistica dell'utente finché la risposta non arriva; in caso di errore sparisce e compare un toast.
 * - Le azioni dei widget mandano solo l'`id` (comando di dominio) o il testo (suggerimenti), vedi chat.ts.
 * - `authorize_search` è l'avvio di una ricerca: qui si chiede il permesso push (D4), solo la prima volta.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatAction, ChatActionInput, ChatHistoryResponse, ChatPostBody } from "@cecampo/shared";
import { useToast } from "../../components/Toast/Toast";
import { useVapidPublicKey } from "../../config/ConfigProvider";
import { useCopy } from "../../lib/useCopy";
import { useDock } from "./dockContext";
import { chatApi } from "../api";
import { ensurePushSubscription } from "../push";
import { navTarget } from "./navTarget";
import type { ActionHandler } from "./WidgetView";

export const CHAT_KEY = ["chat", "history"] as const;
export const CHAT_POST_KEY = ["chat", "post"] as const;

/** Quanto aspettare i dati delle pratiche dopo una risposta con schede di ricerca o prenotazione. */
export const FRESH_WAIT_MS = 3000;

export interface Pending {
  id: number;
  text: string;
  /** Id dei messaggi già in cronologia all'invio: un messaggio utente nuovo con lo stesso testo è questa bolla, già salvata. */
  known: Set<string>;
}

interface Options {
  variant: "player" | "gestore";
  /** Dati della pagina ancora in arrivo: finché è falso la cronologia non si mostra. */
  pageReady?: boolean;
  /** Se c'è, a ogni novità è questo contenitore a scorrere in fondo (la chat fissa), non la pagina. */
  scroller?: RefObject<HTMLElement | null>;
  /**
   * Solo il gestore: trasforma il target `calendar:` di «Vedi evento» nel percorso del dettaglio (o del Calendario).
   * Senza, la navigazione è sincrona e fissa (il giocatore).
   */
  resolveNav?: (target: string, eventId?: string) => Promise<string>;
}

export function useChatController({ variant, pageReady = true, scroller, resolveNav }: Options) {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const { key: locationKey } = useLocation();
  const qc = useQueryClient();
  const vapid = useVapidPublicKey();
  const endRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);
  const [pending, setPending] = useState<Pending[]>([]);
  const [confirmReset, setConfirmReset] = useState(false);
  const [historyShown, setHistoryShown] = useState(false);

  const history = useQuery({ queryKey: CHAT_KEY, queryFn: () => chatApi.history({ limit: 100 }) });
  const messages = history.data?.messages ?? [];

  // Bolla ottimistica e messaggi salvati si scambiano nello stesso istante: la risposta del POST entra nella cache
  // prima di togliere la bolla, cosi niente sparisce in attesa della cronologia. Le callback stanno qui (non nel
  // `mutate`) perche quelle per-chiamata scattano solo per l'ultima: con due invii ravvicinati la prima bolla resterebbe.
  // Restano valide anche se la chat si smonta durante l'invio (la chat fissa del gestore): la cache si aggiorna comunque.
  const post = useMutation({
    mutationKey: CHAT_POST_KEY,
    mutationFn: async ({ body }: { body: ChatPostBody; pendingId?: number }) => {
      const res = await chatApi.post(body);
      // Solo il giocatore: le schede di una prenotazione o di una ricerca nella risposta si mostrano già con i dati
      // vivi (altrimenti compaiono intere e un attimo dopo diventano righe). L'attesa è limitata e un errore non
      // blocca né fa fallire l'invio.
      const practice = res.messages.some((m) => m.widgets.some((w) => w.type === "result_card" && (w.refs?.bookingId || w.refs?.searchId)));
      if (variant === "player" && practice) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const fresh = Promise.all([qc.refetchQueries({ queryKey: ["bookings"] }), qc.refetchQueries({ queryKey: ["search"] })]).catch(() => undefined);
        await Promise.race([fresh, new Promise<void>((resolve) => void (timer = setTimeout(resolve, FRESH_WAIT_MS)))]);
        clearTimeout(timer);
      }
      return res;
    },
    onSuccess: (res, vars) => {
      qc.setQueryData<ChatHistoryResponse>(CHAT_KEY, (cur) => {
        const known = new Set((cur?.messages ?? []).map((m) => m.id));
        const added = res.messages.filter((m) => !known.has(m.id));
        return { messages: [...(cur?.messages ?? []), ...added], nextBefore: cur?.nextBefore ?? null };
      });
      if (vars.pendingId !== undefined) setPending((cur) => cur.filter((p) => p.id !== vars.pendingId));
    },
    onError: (_err, vars) => {
      if (vars.pendingId !== undefined) setPending((cur) => cur.filter((p) => p.id !== vars.pendingId));
      toast(t("chat.sendError"));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: CHAT_KEY }),
  });

  // Solo il gestore: la chat fissa e la chat grande si alternano, e un invio in corso deve restare visibile anche
  // se la chat che lo ha avviato non c'è più. Il giocatore guarda solo il proprio invio.
  const sendingAnywhere = useIsMutating({ mutationKey: CHAT_POST_KEY }) > 0;
  const busy = variant === "gestore" ? post.isPending || sendingAnywhere : post.isPending;

  const send = useCallback(
    (text: string) => {
      const value = text.trim();
      if (!value) return;
      const id = nextId.current++;
      const known = new Set((qc.getQueryData<ChatHistoryResponse>(CHAT_KEY)?.messages ?? []).map((m) => m.id));
      setPending((cur) => [...cur, { id, text: value, known }]);
      post.mutate({ body: { text: value }, pendingId: id });
    },
    [post, qc],
  );

  /** Nuova chat: il server cancella cronologia e stato; qui si svuota anche cio che e solo locale. */
  const reset = useMutation({
    mutationFn: () => chatApi.reset(),
    onSuccess: () => {
      setPending([]);
      setConfirmReset(false);
      qc.setQueryData(CHAT_KEY, { messages: [], nextBefore: null });
      void qc.invalidateQueries({ queryKey: CHAT_KEY });
      void qc.invalidateQueries({ queryKey: ["chat", "draft"] });
    },
    onError: () => toast(t("chat.newChatError")),
  });

  // «Vedi evento»: la ricerca dell'evento è asincrona. Un clic durante la ricerca si ignora; se nel frattempo
  // la pagina cambia o la chat si smonta non si naviga più; in caso di errore si va al Calendario.
  const resolving = useRef(false);
  const locationRef = useRef(locationKey);
  locationRef.current = locationKey;
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true; // StrictMode: cleanup e nuovo montaggio
    return () => void (alive.current = false);
  }, []);
  const resolveNavRef = useRef(resolveNav);
  resolveNavRef.current = resolveNav;
  const goTo = useCallback(
    (target: string, eventId?: string) => {
      const resolve = resolveNavRef.current;
      if (!resolve || !target.startsWith("calendar:")) return navigate(navTarget(target));
      if (resolving.current) return;
      resolving.current = true;
      const startedAt = locationRef.current;
      resolve(target, eventId)
        .catch(() => navTarget(target))
        .then((path) => {
          if (alive.current && locationRef.current === startedAt) navigate(path);
        })
        .finally(() => {
          resolving.current = false;
        });
    },
    [navigate],
  );

  const onAction = useCallback<ActionHandler>(
    (a, input, refs) => {
      const p = a.action;
      switch (p.type) {
        case "command":
          if (p.command === "authorize_search") void ensurePushSubscription(vapid);
          post.mutate({ body: { type: "action", actionId: a.id, ...(input ? { input } : {}) } });
          break;
        case "text":
          send(p.text);
          break;
        case "navigate":
          goTo(p.target, refs?.eventId);
          break;
      }
    },
    [vapid, post, send, goTo],
  );

  // Il server salva il messaggio a inizio turno: se la cronologia arriva prima della risposta (SSE, rientro nell'app)
  // il messaggio è già lì e la bolla in invio non si ripete.
  const visiblePending = pending.filter((p) => !messages.some((m) => m.role === "user" && m.text === p.text && !p.known.has(m.id)));
  const shown = messages.length + visiblePending.length;
  // `isLoading`, non `isPending`: offline la query è in pausa e la pagina non resta vuota in attesa.
  // Una volta mostrata la cronologia non si nasconde piu (un `pageReady` o un caricamento che tornano falsi la farebbero sparire).
  if (!historyShown && !history.isLoading && pageReady) setHistoryShown(true);
  const ready = historyShown || (!history.isLoading && pageReady);
  useEffect(() => {
    const box = scroller?.current;
    if (box) box.scrollTop = box.scrollHeight;
    else endRef.current?.scrollIntoView?.({ block: "end" });
  }, [shown, busy, ready, scroller]);

  // Segnale per swUpdate: con un invio in corso il reload per il nuovo bundle aspetta.
  // Nel layout della chat fissa lo dà il layout (sempre montato): la chat fissa può sparire a invio in corso.
  const managed = useDock().busyManaged;
  useEffect(() => {
    if (!busy || managed) return;
    document.body.dataset.chatBusy = "1";
    return () => void delete document.body.dataset.chatBusy;
  }, [busy, managed]);

  return { history, messages, visiblePending, send, onAction, reset, confirmReset, setConfirmReset, ready, busy, endRef };
}

export type ChatController = ReturnType<typeof useChatController>;
