import type { ReactNode } from "react";
import type { ViewOptionState } from "@cecampo/shared";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { FieldVisual } from "../FieldVisual/FieldVisual";
import styles from "./ResultCard.module.css";

export interface ResultCardProps {
  state: ViewOptionState;
  title: string;
  /** Campo / struttura. */
  field?: string;
  dateTime?: string;
  price?: string;
  /** Sostituisce l'etichetta di stato ricavata dal catalogo. */
  statusLabel?: string;
  /** Visual del campo: colonna a sinistra della testa. Senza, la card resta quella di sempre. */
  visual?: { footballType: number; photoUrl?: string | null };
  /** Azioni sotto la card («Sì, prenota» / «No, continua»…). */
  children?: ReactNode;
}

export function ResultCard({ state, title, field, dateTime, price, statusLabel, visual, children }: ResultCardProps) {
  const t = useCopy();
  const body = (
    <>
      <p className={styles.status}>{statusLabel ?? t(`result.status.${state}`)}</p>
      <h3 className={styles.title}>{title}</h3>
      {field && <p className={styles.field}>{field}</p>}
      {(dateTime || price) && (
        <p className={styles.meta}>
          {dateTime && <span className={styles.part}>{dateTime}</span>}
          {price && <span className={styles.part}>{price}</span>}
        </p>
      )}
    </>
  );
  if (!visual) {
    return (
      <article className={cx(styles.card, styles[state])} data-state={state}>
        {body}
        {children && <div className={styles.actions}>{children}</div>}
      </article>
    );
  }
  return (
    <article className={cx(styles.card, styles.withVisual, styles[state])} data-state={state}>
      <div className={styles.head}>
        <FieldVisual variant="card" className={styles.visual} footballType={visual.footballType} photoUrl={visual.photoUrl} />
        <div className={styles.body}>{body}</div>
      </div>
      {children && <div className={styles.actions}>{children}</div>}
    </article>
  );
}
