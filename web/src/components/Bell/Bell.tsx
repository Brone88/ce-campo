import type { MouseEvent, Ref } from "react";
import { NavLink } from "react-router-dom";
import { Icon } from "../Icon/Icon";
import styles from "./Bell.module.css";

interface BellBase {
  /** Nome accessibile del link. */
  label: string;
  /** Pallino acceso: c'è qualcosa che aspetta una decisione. */
  on?: boolean;
  /** Numero al posto del pallino: nascosto a zero, «99+» oltre 99 (`maxLabel`). Il nome accessibile lo dà `label`. */
  count?: number;
  maxLabel?: string;
}
type BellProps =
  | (BellBase & {
      /** Pagina delle notifiche. */
      to: string;
      onToggle?: undefined;
      onPointerDown?: undefined;
      expanded?: undefined;
      controls?: undefined;
      buttonRef?: undefined;
    })
  | (BellBase & {
      to?: string;
      onToggle: (e: MouseEvent<HTMLButtonElement>) => void;
      onPointerDown?: () => void;
      expanded?: boolean;
      controls?: string;
      buttonRef?: Ref<HTMLButtonElement>;
    });

/** Campanella dell'intestazione, condivisa da giocatore e gestore. */
export function Bell({ to, label, on, count, maxLabel, onToggle, onPointerDown, expanded, controls, buttonRef }: BellProps) {
  const mark =
    count === undefined ? (
      on && <span className={styles.dot} data-testid="bell-dot" aria-hidden="true" />
    ) : (
      count > 0 && (
        <span className={styles.badge} data-testid="bell-count" aria-hidden="true">
          <span className={styles.badgeText}>{count > 99 ? (maxLabel ?? "99+") : count}</span>
        </span>
      )
    );
  if (onToggle) {
    return (
      <button ref={buttonRef} type="button" className={styles.bell} aria-label={label} aria-expanded={!!expanded} aria-controls={controls} onPointerDown={onPointerDown} onClick={onToggle}>
        <Icon name="bell" />
        {mark}
      </button>
    );
  }
  return (
    <NavLink to={to!} className={styles.bell} aria-label={label}>
      <Icon name="bell" />
      {mark}
    </NavLink>
  );
}
