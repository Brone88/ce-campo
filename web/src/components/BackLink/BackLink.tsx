import type { ReactNode, Ref } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../Icon/Icon";
import styles from "./BackLink.module.css";

/** Collegamento di ritorno alla sezione precedente: chevron e testo. Bloccato, non porta da nessuna parte. */
export function BackLink({ to, children, locked, ref }: { to: string; children: ReactNode; locked?: boolean; ref?: Ref<HTMLAnchorElement> }) {
  return (
    <Link ref={ref} to={to} className={styles.back} {...(locked ? { "aria-disabled": true, onClick: (e: { preventDefault: () => void }) => e.preventDefault() } : {})}>
      <span className={styles.icon}>
        <Icon name="chevron-left" />
      </span>
      {children}
    </Link>
  );
}
