import { NavLink } from "react-router-dom";
import { Icon } from "../Icon/Icon";
import styles from "./Bell.module.css";

interface BellProps {
  /** Pagina delle notifiche. */
  to: string;
  /** Nome accessibile del link. */
  label: string;
  /** Pallino acceso: c'è qualcosa che aspetta una decisione. */
  on: boolean;
}

/** Campanella dell'intestazione, condivisa da giocatore e gestore. */
export function Bell({ to, label, on }: BellProps) {
  return (
    <NavLink to={to} className={styles.bell} aria-label={label}>
      <Icon name="bell" />
      {on && <span className={styles.dot} data-testid="bell-dot" aria-hidden="true" />}
    </NavLink>
  );
}
