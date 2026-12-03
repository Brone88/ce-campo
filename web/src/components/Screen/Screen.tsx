import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import styles from "./Screen.module.css";

interface ScreenProps {
  header?: ReactNode;
  /** Composer persistente, sopra la navigazione. */
  composer?: ReactNode;
  nav?: ReactNode;
  children: ReactNode;
  /** Da 1024px: navigazione laterale e contenuto a sinistra. Solo gestore. */
  shell?: "gestore";
  /** Larghezza del contenuto nella shell: `column` (720px) o `wide`, tutto lo spazio (Calendario, Notifiche e pagine dell'Account). */
  width?: "column" | "wide";
  /** Da 1280px lascia a destra lo spazio della chat fissa. Solo nella shell gestore. */
  docked?: boolean;
}

/** Intestazione fissa, contenuto scorrevole, area inferiore persistente (composer e navigazione). */
export function Screen({ header, composer, nav, children, shell, width = "column", docked = false }: ScreenProps) {
  const className = cx(styles.screen, shell === "gestore" && styles.gestore, shell === "gestore" && width === "wide" && styles.wide, shell === "gestore" && docked && styles.docked);
  return (
    <div className={className}>
      {header}
      <main className={styles.content}>{children}</main>
      {(composer || nav) && (
        <div className={styles.bottom}>
          {composer}
          {nav}
        </div>
      )}
    </div>
  );
}
