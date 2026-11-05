import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "../../lib/cx";
import styles from "./Row.module.css";

interface RowProps {
  /** «Indicatore»: posizione, data o simbolo. */
  indicator: string;
  /** «Dettagli»: titolo e sottotitolo. */
  title: string;
  subtitle?: string;
  /** Riga non attiva (es. campo escluso): il riempimento sta sul contenitore. */
  muted?: boolean;
  to?: string;
  /** Riga selezionabile (es. candidato di una ricerca): diventa un pulsante. */
  onSelect?: () => void;
  /** Controlli a destra dei dettagli (es. ↑ ↓ delle preferenze). Con `to` non vanno usati: un link non contiene pulsanti. */
  controls?: ReactNode;
}

export function Row({ indicator, title, subtitle, muted, to, onSelect, controls }: RowProps) {
  const body = (
    <>
      <span className={styles.indicator} aria-hidden="true">{indicator}</span>
      <span className={styles.details}>
        <span className={styles.title}>{title}</span>
        {subtitle && <span className={styles.subtitle}>{subtitle}</span>}
      </span>
    </>
  );
  const cls = cx(styles.row, muted && styles.muted);
  if (onSelect && !to) {
    return (
      <button type="button" className={cls} onClick={onSelect}>
        {body}
      </button>
    );
  }
  return to ? (
    <Link to={to} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>
      {body}
      {controls && <span className={styles.controls}>{controls}</span>}
    </div>
  );
}
