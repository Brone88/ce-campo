import type { ReactNode } from "react";
import type { OptionState } from "@cecampo/shared";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import styles from "./ResultCard.module.css";

export interface ResultCardProps {
  state: OptionState;
  title: string;
  /** Campo / struttura. */
  field?: string;
  dateTime?: string;
  price?: string;
  /** Sostituisce l'etichetta di stato ricavata dal catalogo. */
  statusLabel?: string;
  /** Azioni sotto la card («Sì, prenota» / «No, continua»…). */
  children?: ReactNode;
}

export function ResultCard({ state, title, field, dateTime, price, statusLabel, children }: ResultCardProps) {
  const t = useCopy();
  return (
    <article className={cx(styles.card, styles[state])} data-state={state}>
      <p className={styles.status}>{statusLabel ?? t(`result.status.${state}`)}</p>
      <h3 className={styles.title}>{title}</h3>
      {field && <p className={styles.field}>{field}</p>}
      {(dateTime || price) && (
        <p className={styles.meta}>
          {dateTime && <span className={styles.part}>{dateTime}</span>}
          {price && <span className={styles.part}>{price}</span>}
        </p>
      )}
      {children && <div className={styles.actions}>{children}</div>}
    </article>
  );
}
