import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../Icon/Icon";
import styles from "./BackLink.module.css";

/** Collegamento di ritorno alla sezione precedente: chevron e testo. */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className={styles.back}>
      <span className={styles.icon}>
        <Icon name="chevron-left" />
      </span>
      {children}
    </Link>
  );
}
