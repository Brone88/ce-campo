import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import styles from "./Screen.module.css";

interface ScreenProps {
  header?: ReactNode;
  /**
   * Avviso del piano: striscia fissa sotto l'intestazione, sopra le barre fissate. Solo chat del giocatore e del gestore sotto i 1024px:
   * la shell del gestore (da 1024px) non la prevede nella griglia, quindi lì non si passa.
   */
  notice?: ReactNode;
  /** Stato dell'avviso: il riempimento sta sul contenitore della striscia. */
  noticeState?: "reached" | "alert";
  /**
   * Fisso tra intestazione e contenuto, fuori dall'area che scorre (la scheda fissata della chat). Solo il giocatore:
   * la shell del gestore (da 1024px) ha una griglia a tre righe e non lo prevede, quindi con `shell="gestore"` non si passa.
   */
  pinned?: ReactNode;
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
  /** Modificatore sulla radice (la pagina di manutenzione del gestore, senza shell). */
  className?: string;
}

/** Intestazione fissa, contenuto scorrevole, area inferiore persistente (composer e navigazione). */
export function Screen({ header, notice, noticeState, pinned, composer, nav, children, shell, width = "column", docked = false, className: extra }: ScreenProps) {
  const className = cx(styles.screen, shell === "gestore" && styles.gestore, shell === "gestore" && width === "wide" && styles.wide, shell === "gestore" && docked && styles.docked, extra);
  return (
    <div className={className}>
      {header}
      {notice && (
        <div className={styles.notice} data-state={noticeState}>
          {notice}
        </div>
      )}
      {pinned && <div className={styles.pinned}>{pinned}</div>}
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
