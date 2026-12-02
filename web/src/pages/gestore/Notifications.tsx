import { Navigate } from "react-router-dom";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { useDock } from "../../core/chat/dockContext";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import { GestoreFrame } from "../frames";
import g from "./Gestore.module.css";
import { useNotificationsMenu } from "./menu";
import { NotificationsList } from "./NotificationsList";

/** Verifiche in attesa e prenotazioni effettuate: ogni riga apre il Calendario sul suo dettaglio. Con il menu del campanello la pagina non serve: porta al Calendario. */
export function GestoreNotifications() {
  const t = useCopy();
  const { docked } = useDock();
  const menu = useNotificationsMenu();
  if (menu) return <Navigate to="/gestore/calendario" replace />;

  return (
    <GestoreFrame composer={false} width="wide">
      <div className={g.board}>
        <div className={g.boardHead}>
          <section>
            <h1 className={page.title}>{t("gestore.notifiche.title")}</h1>
            <p className={page.lede}>{t("gestore.notifiche.lede")}</p>
          </section>
          {!docked && (
            <ActionButton variant="tertiary" to="/gestore">
              {t("action.torna-alla-chat")}
            </ActionButton>
          )}
        </div>
        <NotificationsList />
      </div>
    </GestoreFrame>
  );
}
