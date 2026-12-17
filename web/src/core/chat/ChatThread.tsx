import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { ChatMessage, ChatWidget } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { ChatBubble } from "../../components/ChatBubble/ChatBubble";
import { MessageText } from "./MessageText";
import { Dialog } from "../../components/Dialog/Dialog";
import { LoadingDots } from "../../components/LoadingDots/LoadingDots";
import { useCopy } from "../../lib/useCopy";
import { useMe } from "../session";
import styles from "./Chat.module.css";
import type { ChatController } from "./useChatController";
import { cardKey, isAccessWidget, pathOfGroup, planKey, type ThreadPlan } from "./bookingGroups";
import type { ResultCardWidget } from "./buttonsUsable";
import { CardRef, CardRefAccordion } from "./CardRef";
import { isActiveSearch } from "../searchOption";
import { liveStatus, type LiveSource } from "./liveStatus";
import { WidgetView, type ActionHandler } from "./WidgetView";

/** Come la chat del giocatore mostra le pratiche (Trello #125): il piano della cronologia e la scheda fissata. Assente = ogni scheda intera. */
export interface ThreadGroups {
  plan: ThreadPlan;
  /** Lo stato vivo di una scheda: le righe di riferimento dicono lo stato di adesso. */
  source: (w: ResultCardWidget) => LiveSource | undefined;
  /** I gruppi delle pratiche fissate. */
  pinnedGroups: ReadonlySet<string>;
  /** Il tocco su una riga di una pratica fissata apre la sua barra. */
  onOpenPinned: (group: string) => void;
  /** Una riga a fisarmonica si apre o si chiude. */
  onToggleListing: () => void;
}

type Block = { kind: "widget"; widget: ChatWidget; index: number } | { kind: "listing"; widget: ResultCardWidget; index: number } | { kind: "ref"; group: string; index: number; widgets: ResultCardWidget[] };

function MessageView({ message, onAction, disabled, groups }: { message: ChatMessage; onAction: ActionHandler; disabled: boolean; groups: ThreadGroups | null }) {
  const t = useCopy();
  const navigate = useNavigate();
  const canBook = useMe().data?.canBook === true;
  if (message.role === "user") return message.text ? <ChatBubble from="player">{message.text}</ChatBubble> : null;
  // la scheda «Completa il tuo accesso» sparisce appena le verifiche sono complete; il testo del messaggio resta
  const entries = message.widgets.map((widget, index) => ({ widget, index })).filter((e) => !canBook || !isAccessWidget(e.widget));
  if (!message.text && entries.length === 0) return null;
  // le schede già mostrate altrove diventano righe di riferimento; quelle di fila della stessa pratica, un solo pulsante
  const blocks: Block[] = [];
  for (const { widget, index } of entries) {
    const group = groups?.plan.groups.get(planKey(message, index));
    const plan = groups?.plan.plans.get(planKey(message, index));
    if (groups && widget.type === "result_card" && plan === "listing") blocks.push({ kind: "listing", widget, index });
    else if (groups && widget.type === "result_card" && group && plan === "ref") {
      const last = blocks[blocks.length - 1];
      if (last?.kind === "ref" && last.group === group) last.widgets.push(widget);
      else blocks.push({ kind: "ref", group, index, widgets: [widget] });
    } else blocks.push({ kind: "widget", widget, index });
  }
  const rowOf = (w: ResultCardWidget) => {
    const src = groups?.source(w);
    const { state, label } = liveStatus(w, src, t);
    // la fascia che scorre solo con lo stato vivo «in verifica» di una ricerca attiva: quello salvato non dice niente di adesso
    // l'opzione di una ricerca da cui è nata la prenotazione: resta come storico, neutra; il verde è della riga della prenotazione
    if (state === "booked" && w.refs?.searchId) return { title: w.title, status: t("result.status.chosen") };
    return { title: w.title, status: label ?? t(`result.status.${state}`), pending: state === "pending" && src !== undefined && "option" in src && isActiveSearch(src.status), booked: state === "booked" };
  };
  // fissata: apre la sua barra; altrimenti il dettaglio della ricerca o della prenotazione
  const openOf = (group: string): (() => void) | undefined => {
    if (groups?.pinnedGroups.has(group)) return () => groups.onOpenPinned(group);
    const path = pathOfGroup(group);
    return path ? () => navigate(path) : undefined;
  };
  return (
    <div className={styles.message}>
      {message.text && <ChatBubble from="agent"><MessageText text={message.text} /></ChatBubble>}
      {blocks.map((b) =>
        b.kind === "listing" ? (
          <CardRefAccordion key={`listing-${b.index}`} row={rowOf(b.widget)} onToggle={groups?.onToggleListing}>
            <WidgetView widget={b.widget} onAction={onAction} disabled={disabled} liveBooking />
          </CardRefAccordion>
        ) : b.kind === "ref" ? (
          <CardRef key={`ref-${b.index}`} rows={b.widgets.map(rowOf)} onOpen={openOf(b.group)} />
        ) : (
          <WidgetView key={cardKey(b.widget) ? `${cardKey(b.widget)}#${b.index}` : b.index} widget={b.widget} onAction={onAction} disabled={disabled} liveBooking={groups !== null} />
        ),
      )}
    </div>
  );
}

/** Dialog «Nuova chat», introduzione, conversazione e segnaposto di fondo: stessi pezzi per la chat intera e per quella fissa. */
export function ChatThread({ chat, intro, groups = null }: { chat: ChatController; intro?: ReactNode; groups?: ThreadGroups | null }) {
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
          <MessageView key={m.id} message={m} onAction={onAction} disabled={busy} groups={groups} />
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
