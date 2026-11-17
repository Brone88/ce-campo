import type { ReactNode } from "react";
import { useBrand } from "../../config/ConfigProvider";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import styles from "./AppHeader.module.css";

interface AppHeaderProps {
  variant?: "player" | "gestore";
  /** Azione a destra dell'intestazione: la passa solo la chat. */
  action?: ReactNode;
  /** Campanella delle notifiche (gestore): sempre l'ultimo elemento a destra. */
  bell?: ReactNode;
}

/** Campanella decorativa del giocatore: nessun link, nessun pallino (Figma 71:1274). */
export function HeaderBell() {
  return (
    <span className={styles.bell} aria-hidden="true">
      <Icon name="bell" />
    </span>
  );
}

export function AppHeader({ variant = "player", action, bell }: AppHeaderProps) {
  const t = useCopy();
  const { serviceName } = useBrand();

  return (
    <header className={styles.header}>
      <div className={styles.line}>
        <span className={styles.wordmark} title={serviceName}>
          {t("app.wordmark")}
        </span>
        <span className={styles.context}>{variant === "gestore" ? t("header.gestore") : t("app.withAgent")}</span>
        {(action || bell) && (
          <span className={styles.actions}>
            {action}
            {bell}
          </span>
        )}
      </div>
    </header>
  );
}
