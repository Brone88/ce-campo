/**
 * Chat dell'agente: cronologia (GET /api/chat/history) e invio (POST /api/chat/messages).
 * `ChatView` rende l'intera schermata (intestazione, conversazione, composer persistente, navigazione) e serve
 * sia il giocatore sia il gestore: cambia solo `variant`.
 *
 * - Bolla ottimistica dell'utente finché la risposta non arriva; in caso di errore sparisce e compare un toast.
 * - Le azioni dei widget mandano solo l'`id` (comando di dominio) o il testo (suggerimenti), vedi chat.ts.
 * - `authorize_search` è l'avvio di una ricerca: qui si chiede il permesso push (D4), solo la prima volta.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatAction, ChatActionInput, ChatHistoryResponse, ChatMessage, ChatPostBody, ChatWidget } from "@cecampo/shared";
import { AppHeader } from "../../components/AppHeader/AppHeader";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BottomNav } from "../../components/BottomNav/BottomNav";
import { ChatBubble } from "../../components/ChatBubble/ChatBubble";
import { Composer } from "../../components/Composer/Composer";
import { LoadingDots } from "../../components/LoadingDots/LoadingDots";
import { Dialog } from "../../components/Dialog/Dialog";
import { Screen } from "../../components/Screen/Screen";
import { useToast } from "../../components/Toast/Toast";
import { useVapidPublicKey } from "../../config/ConfigProvider";
import { useCopy } from "../../lib/useCopy";
import { chatApi } from "../api";
import { useMe } from "../session";
import { ensurePushSubscription } from "../push";
import styles from "./Chat.module.css";
import { WidgetView } from "./WidgetView";

export const CHAT_KEY = ["chat", "history"] as const;

interface ChatViewProps {
  variant?: "player" | "gestore";
  /** `info`: chi non può ancora prenotare («Chiedi informazioni a …»). */
  composerVariant?: "default" | "info";
  /** Segnaposto del composer (gestore: «Comunica una variazione…»). */
  composerPlaceholder?: string;
  /** Campanella nell'intestazione (la passano la chat del giocatore e quella del gestore). */
  bell?: ReactNode;
  /** Menu «Chat / Modulo» sotto l'intestazione. */
  tabs?: ReactNode;
  /**
   * Mostrato in cima alla conversazione (stato vuoto, gate). `empty` vale solo a cronologia caricata, così lo stato vuoto non lampeggia;
   * `hasAccessCard`: la conversazione ha già la scheda «Completa il tuo accesso» (l'intro non la ripete).
   * `ready` è falso mentre la cronologia si sta caricando (non quando la query è in pausa offline): la pagina aspetta a mostrare le schede, senza salti.
   */
  intro?: ReactNode | ((api: { send: (text: string) => void; empty: boolean; ready: boolean; hasAccessCard: boolean }) => ReactNode);
  /**
   * Dati della pagina che l'intro mostra (profilo, ricerca attiva, stato del servizio) ancora in arrivo. Finché è falso
   * non compaiono né l'intro né i messaggi: arrivano insieme, e una scheda in ritardo non spinge giù la conversazione.
   */
  pageReady?: boolean;
}

interface Pending {
  id: number;
  text: string;
  /** Id dei messaggi già in cronologia all'invio: un messaggio utente nuovo con lo stesso testo è questa bolla, già salvata. */
  known: Set<string>;
}

/** Scheda (o pulsanti) «Completa il tuo accesso», marcata dal server. */
const isAccessWidget = (w: ChatWidget): boolean => (w.type === "result_card" && w.refs?.access === true) || (w.type === "actions" && w.access === true);

function MessageView({ message, onAction, disabled }: { message: ChatMessage; onAction: (a: ChatAction, i?: ChatActionInput) => void; disabled: boolean }) {
  const canBook = useMe().data?.canBook === true;
  if (message.role === "user") return message.text ? <ChatBubble from="player">{message.text}</ChatBubble> : null;
  // la scheda «Completa il tuo accesso» sparisce appena le verifiche sono complete; il testo del messaggio resta
  const widgets = canBook ? message.widgets.filter((w) => !isAccessWidget(w)) : message.widgets;
  if (!message.text && widgets.length === 0) return null;
  return (
    <div className={styles.message}>
      {message.text && <ChatBubble from="agent">{message.text}</ChatBubble>}
      {widgets.map((w, i) => (
        <WidgetView key={i} widget={w} onAction={onAction} disabled={disabled} />
      ))}
    </div>
  );
}

export function ChatView({ variant = "player", composerVariant = "default", composerPlaceholder, bell, tabs, intro, pageReady = true }: ChatViewProps) {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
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
  const post = useMutation({
    mutationFn: ({ body }: { body: ChatPostBody; pendingId?: number }) => chatApi.post(body),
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

  const onAction = useCallback(
    (a: ChatAction, input?: ChatActionInput) => {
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
          navigate(p.target);
          break;
      }
    },
    [vapid, post, send, navigate],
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
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [shown, post.isPending, ready]);

  const busy = post.isPending;
  // Segnale per swUpdate: con un invio in corso il reload per il nuovo bundle aspetta.
  useEffect(() => {
    if (!busy) return;
    document.body.dataset.chatBusy = "1";
    return () => void delete document.body.dataset.chatBusy;
  }, [busy]);
  const intro_ = typeof intro === "function" ? intro({ send, empty: history.isSuccess && messages.length === 0 && visiblePending.length === 0, ready, hasAccessCard: messages.some((m) => m.widgets.some(isAccessWidget)) }) : intro;

  return (
    <Screen
      header={
        <AppHeader
          variant={variant}
          bell={bell}
          tabs={tabs}
          action={
            <button type="button" className={styles.newChat} onClick={() => setConfirmReset(true)} disabled={busy}>
              {t("chat.newChat")}
            </button>
          }
        />
      }
      bottom={
        <div>
          <Composer
            variant={composerVariant}
            onSubmit={send}
            placeholder={composerPlaceholder}
          />
          <BottomNav variant={variant} />
        </div>
      }
    >
      <Dialog
        open={confirmReset}
        title={t("chat.newChatTitle")}
        onClose={() => setConfirmReset(false)}
        actions={
          <>
            <ActionButton variant="tertiary" onClick={() => setConfirmReset(false)}>
              {t("chat.newChatCancel")}
            </ActionButton>
            <ActionButton disabled={reset.isPending} onClick={() => reset.mutate()}>
              {t("chat.newChatConfirm")}
            </ActionButton>
          </>
        }
      >
        <p>{t("chat.newChatBody")}</p>
      </Dialog>
      {intro_}
      <div className={styles.thread} aria-live="polite">
        {/* La cronologia aspetta `ready`; ciò che il giocatore scrive (bolla in invio, «sta scrivendo») si vede subito. */}
        {ready && history.isError && <p className={styles.pending}>{t("chat.loadError")}</p>}
        {ready && messages.map((m) => (
          <MessageView key={m.id} message={m} onAction={onAction} disabled={busy} />
        ))}
        {visiblePending.map((p) => (
          <ChatBubble key={p.id} from="player">
            {p.text}
          </ChatBubble>
        ))}
        {busy && (
          <p className={styles.pending} role="status">
            {t("chat.thinking")}
            <LoadingDots />
          </p>
        )}
      </div>
      {/* Fuori dal thread: a chat vuota il thread resta vuoto e non aggiunge spazio sotto lo stato vuoto centrato. */}
      <div ref={endRef} />
    </Screen>
  );
}
