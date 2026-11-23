import type { ReactNode } from "react";
import { useBrand } from "../../config/ConfigProvider";
import { useCopy } from "../../lib/useCopy";
import styles from "./AppHeader.module.css";

interface AppHeaderProps {
  variant?: "player" | "gestore";
  /** Azione a destra dell'intestazione: la passa solo la chat. */
  action?: ReactNode;
  /** Campanella delle notifiche (giocatore e gestore): sempre l'ultimo elemento a destra. */
  bell?: ReactNode;
  /** Menu «Chat / Modulo» sotto la riga (solo giocatore che può prenotare). */
  tabs?: ReactNode;
}

export function AppHeader({ variant = "player", action, bell, tabs }: AppHeaderProps) {
  const t = useCopy();
  const { serviceName } = useBrand();

  return (
    <header className={tabs ? `${styles.header} ${styles.withTabs}` : styles.header}>
      <div className={styles.line}>
        <span className={styles.wordmark} title={serviceName}>
          {t("app.wordmark")}
        </span>
        {variant === "gestore" && <span className={styles.context}>{t("header.gestore")}</span>}
        {(action || bell) && (
          <span className={styles.actions}>
            {action}
            {bell}
          </span>
        )}
      </div>
      {tabs}
    </header>
  );
}
