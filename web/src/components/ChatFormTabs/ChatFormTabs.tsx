import { NavLink } from "react-router-dom";
import { useCopy } from "../../lib/useCopy";
import styles from "./ChatFormTabs.module.css";

/** Menu «Chat / Calendario» sotto l'intestazione: le due modalità di prenotazione del giocatore. */
export function ChatFormTabs() {
  const t = useCopy();
  return (
    <nav className={styles.track} aria-label={t("nav.player.modeLabel")}>
      <NavLink to="/prenota" end replace className={styles.item}>
        {t("nav.player.modeChat")}
      </NavLink>
      <NavLink to="/prenota/calendario" replace className={styles.item}>
        {t("nav.player.modeForm")}
      </NavLink>
    </nav>
  );
}
