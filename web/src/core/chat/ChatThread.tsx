import type { ReactNode } from "react";
import type { ChatAction, ChatActionInput, ChatMessage, ChatWidget } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { ChatBubble } from "../../components/ChatBubble/ChatBubble";
import { Dialog } from "../../components/Dialog/Dialog";
import { LoadingDots } from "../../components/LoadingDots/LoadingDots";
import { useCopy } from "../../lib/useCopy";
import { useMe } from "../session";
import styles from "./Chat.module.css";
import type { ChatController } from "./useChatController";
import { WidgetView } from "./WidgetView";

/** Scheda (o pulsanti) «Completa il tuo accesso», marcata dal server. */
export const isAccessWidget = (w: ChatWidget): boolean => (w.type === "result_card" && w.refs?.access === true) || (w.type === "actions" && w.access === true);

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

/** Dialog «Nuova chat», introduzione, conversazione e segnaposto di fondo: stessi pezzi per la chat intera e per quella fissa. */
export function ChatThread({ chat, intro }: { chat: ChatController; intro?: ReactNode }) {
  const t = useCopy();
  const { history, messages, visiblePending, onAction, reset, confirmReset, setConfirmReset, ready, busy, endRef } = chat;
  return (
    <>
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
      {intro}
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
    </>
  );
}
