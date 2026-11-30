import { useId, useRef } from "react";
import { Composer } from "../../components/Composer/Composer";
import { ChatThread } from "../../core/chat/ChatThread";
import { useChatController } from "../../core/chat/useChatController";
import { DeletionCancelledInfo } from "../../components/AccountDeletion/AccountDeletion";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import chatStyles from "../../core/chat/Chat.module.css";
import { useDock, useDraftProps } from "../../core/chat/dockContext";
import g from "./Gestore.module.css";
import { GestoreEmptyState } from "./GestoreEmptyState";
import { useServiceState } from "./hooks";
import { useEventNav } from "./eventNav";
import { TrialNotice } from "./TrialNotice";
import screenStyles from "../../components/Screen/Screen.module.css";
import styles from "./ChatDock.module.css";

/** Chat fissa a destra (da 1280px): la stessa conversazione della chat grande, accanto alla pagina. Invia senza cambiare pagina. */
export function ChatDock() {
  const t = useCopy();
  const titleId = useId();
  const body = useRef<HTMLDivElement>(null);
  // come la chat grande: la conversazione aspetta anche lo stato del servizio, così la scheda della prova non sposta niente
  const service = useServiceState();
  const resolveNav = useEventNav();
  const chat = useChatController({ variant: "gestore", pageReady: !service.isLoading, scroller: body, resolveNav });
  const draft = useDraftProps(true);
  const { draft: shared, deletionCancelled } = useDock();
  const { history, messages, visiblePending, send, ready, busy, setConfirmReset } = chat;
  // con un invio in corso (anche avviato prima di un rimontaggio) la chat non è vuota
  const empty = history.isSuccess && messages.length === 0 && visiblePending.length === 0 && !busy;

  return (
    <aside className={styles.dock} aria-labelledby={titleId}>
      <div className={styles.head}>
        <h2 id={titleId} className={styles.title}>
          {t("chat.heading")}
        </h2>
        <button type="button" className={chatStyles.newChat} onClick={() => setConfirmReset(true)} disabled={busy}>
          {t("chat.newChat")}
        </button>
      </div>
      {/* Avvisi in una riga fissa, fuori dallo scroll: prima l'eliminazione annullata, poi la prova. Sempre presente (vuota non ha spazi). */}
      <div className={cx(g.stack, styles.notices)}>
        {deletionCancelled && <DeletionCancelledInfo />}
        {ready && <TrialNotice s={service.data} />}
      </div>
      {/* Come il contenuto di una pagina: stessi spazi, stato vuoto al centro, scroll proprio. */}
      <div ref={body} className={screenStyles.content}>
        <ChatThread chat={chat} intro={<GestoreEmptyState visible={ready && empty} level={3} />} />
      </div>
      <Composer onSubmit={(text) => { if (shared) shared.current = ""; send(text); }} placeholder={t("gestore.home.comunica-una-variazione")} {...draft} />
    </aside>
  );
}
