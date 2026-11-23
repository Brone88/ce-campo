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
  /** Motivo sotto la card («Motivo: …»). */
  note?: string;
  /** Domanda sotto la card, in grassetto. */
  question?: string;
  /** Azioni sotto la card («Sì, prenota» / «No, continua»…). */
  children?: ReactNode;
}

export function ResultCard({ state, title, field, dateTime, price, statusLabel, note, question, visual, children }: ResultCardProps) {
  const t = useCopy();
  const foot = (note || question || children) && (
    <div className={styles.foot}>
      {note && <p className={styles.note}>{note}</p>}
      {question && <p className={styles.question}>{question}</p>}
      {children && <div className={styles.actions}>{children}</div>}
    </div>
  );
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
        {foot}
      </article>
    );
  }
  return (
    <article className={cx(styles.card, styles.withVisual, styles[state])} data-state={state}>
      <div className={styles.head}>
        <FieldVisual variant="card" className={styles.visual} footballType={visual.footballType} photoUrl={visual.photoUrl} />
        <div className={styles.body}>{body}</div>
      </div>
      {foot}
    </article>
  );
}
