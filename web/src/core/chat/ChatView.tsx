/**
 * Chat dell'agente: cronologia (GET /api/chat/history), invio (POST /api/chat/messages) e dettatura.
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
import type { ChatAction, ChatActionInput, ChatMessage, ChatPostBody, ChatTranscribeResponse } from "@cecampo/shared";
import { AppHeader } from "../../components/AppHeader/AppHeader";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BottomNav } from "../../components/BottomNav/BottomNav";
import { ChatBubble } from "../../components/ChatBubble/ChatBubble";
import { Composer } from "../../components/Composer/Composer";
import { Dialog } from "../../components/Dialog/Dialog";
import { Screen } from "../../components/Screen/Screen";
import { useToast } from "../../components/Toast/Toast";
import { useVapidPublicKey } from "../../config/ConfigProvider";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { chatApi } from "../api";
import { ensurePushSubscription } from "../push";
import styles from "./Chat.module.css";
import { useDictation } from "./useDictation";
import { WidgetView } from "./WidgetView";

export const CHAT_KEY = ["chat", "history"] as const;

interface ChatViewProps {
  variant?: "player" | "gestore";
  /** `info`: chi non può ancora prenotare («Chiedi informazioni a …»). */
  composerVariant?: "default" | "info";
  /** Segnaposto del composer (gestore: «Comunica una variazione…»). */
  composerPlaceholder?: string;
  /** Nota sotto il composer: `undefined` = quella predefinita della variante, `null` = nessuna. */
  note?: string | null;
  /** Mostrato in cima alla conversazione (saluto, azioni rapide, gate). */
  intro?: ReactNode | ((api: { send: (text: string) => void; empty: boolean }) => ReactNode);
}

interface Pending {
  id: number;
  text: string;
}

function MessageView({ message, onAction, disabled }: { message: ChatMessage; onAction: (a: ChatAction, i?: ChatActionInput) => void; disabled: boolean }) {
  if (message.role === "user") return message.text ? <ChatBubble from="player">{message.text}</ChatBubble> : null;
  return (
    <div className={styles.message}>
      {message.text && <ChatBubble from="agent">{message.text}</ChatBubble>}
      {message.widgets.map((w, i) => (
        <WidgetView key={i} widget={w} onAction={onAction} disabled={disabled} />
      ))}
    </div>
  );
}

export function ChatView({ variant = "player", composerVariant = "default", composerPlaceholder, note, intro }: ChatViewProps) {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const vapid = useVapidPublicKey();
  const endRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);
  const [pending, setPending] = useState<Pending[]>([]);
  const [transcript, setTranscript] = useState<ChatTranscribeResponse["transcript"] | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const history = useQuery({ queryKey: CHAT_KEY, queryFn: () => chatApi.history({ limit: 100 }) });
  const messages = history.data?.messages ?? [];

  const post = useMutation({
    mutationFn: (body: ChatPostBody) => chatApi.post(body),
    onSettled: () => void qc.invalidateQueries({ queryKey: CHAT_KEY }),
  });

  const send = useCallback(
    (text: string) => {
      const value = text.trim();
      if (!value) return;
      const id = nextId.current++;
      setTranscript(null);
      setPending((cur) => [...cur, { id, text: value }]);
      post.mutate(
        { text: value },
        {
          onError: () => toast(t("chat.sendError")),
          onSettled: () => setPending((cur) => cur.filter((p) => p.id !== id)),
        },
      );
    },
    [post, toast, t],
  );

  /** Nuova chat: il server cancella cronologia e stato; qui si svuota anche cio che e solo locale. */
  const reset = useMutation({
    mutationFn: () => chatApi.reset(),
    onSuccess: () => {
      setPending([]);
      setTranscript(null);
      setConfirmReset(false);
      qc.setQueryData(CHAT_KEY, { messages: [], nextBefore: null });
      void qc.invalidateQueries({ queryKey: CHAT_KEY });
    },
    onError: () => toast(t("chat.newChatError")),
  });

  const dictation = useDictation({
    onTranscript: setTranscript,
    onError: (key: CopyKey) => toast(t(key)),
  });

  const onAction = useCallback(
    (a: ChatAction, input?: ChatActionInput) => {
      const p = a.action;
      switch (p.type) {
        case "command":
          if (p.command === "authorize_search") void ensurePushSubscription(vapid);
          post.mutate({ type: "action", actionId: a.id, ...(input ? { input } : {}) }, { onError: () => toast(t("chat.sendError")) });
          break;
        case "text":
          send(p.text);
          break;
        case "navigate":
          navigate(p.target);
          break;
        case "client":
          if (p.op === "record_again") {
            setTranscript(null);
            dictation.start();
          }
          break;
      }
    },
    [vapid, post, send, navigate, toast, t, dictation],
  );

  const shown = messages.length + pending.length + (transcript ? 1 : 0);
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [shown, post.isPending, dictation.state]);

  const busy = post.isPending;
  const intro_ = typeof intro === "function" ? intro({ send, empty: messages.length === 0 && pending.length === 0 }) : intro;

  return (
    <Screen
      header={
        <AppHeader
          variant={variant}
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
            onMic={dictation.toggle}
            listening={dictation.state === "recording"}
            disabled={dictation.state === "transcribing"}
            placeholder={composerPlaceholder}
            note={note}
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
            <ActionButton variant="secondary" onClick={() => setConfirmReset(false)}>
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
        {history.isError && <p className={styles.pending}>{t("chat.loadError")}</p>}
        {messages.map((m) => (
          <MessageView key={m.id} message={m} onAction={onAction} disabled={busy} />
        ))}
        {pending.map((p) => (
          <ChatBubble key={p.id} from="player">
            {p.text}
          </ChatBubble>
        ))}
        {transcript && (
          <div className={styles.message}>
            <WidgetView widget={transcript} onAction={onAction} disabled={busy} />
          </div>
        )}
        {busy && (
          <p className={styles.pending} role="status">
            {t("chat.thinking")}
          </p>
        )}
        {dictation.state === "recording" && (
          <p className={styles.pending} role="status">
            {t("dictation.recording")}
          </p>
        )}
        {dictation.state === "transcribing" && (
          <p className={styles.pending} role="status">
            {t("dictation.transcribing")}
          </p>
        )}
        <div ref={endRef} />
      </div>
    </Screen>
  );
}
