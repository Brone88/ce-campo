import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ViewOptionState } from "@cecampo/shared";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { FieldVisual } from "../FieldVisual/FieldVisual";
import { NoticeList, type Notice } from "../NoticeList/NoticeList";
import styles from "./ResultCard.module.css";

export interface ResultCardProps {
  state: ViewOptionState;
  title: string;
  /** Campo / struttura. */
  field?: string;
  dateTime?: string;
  price?: string;
  /** Proposta a un altro orario da quello chiesto: nota sotto data e ora. */
  alternative?: string;
  /** Sostituisce l'etichetta di stato ricavata dal catalogo. */
  statusLabel?: string;
  /** Visual del campo: colonna a sinistra della testa. Senza, la card resta quella di sempre. */
  visual?: { footballType: number; photoUrl?: string | null };
  /** Motivo sotto la card («Motivo: …»). */
  note?: string;
  /** Domanda sotto la card, in grassetto. */
  question?: string;
  /** Aspetto al posto di quello dello stato: «proposal» = card base, «closed» = esito di una chiusura (riempimento grigio). */
  look?: "proposal" | "closed";
  /** Righe del corpo, una per riga. */
  lines?: string[];
  /** Conseguenze della conferma: titolo in grassetto, una riga per voce, chiusa in tono attenuato. */
  impact?: { title: string; rows?: string[]; foot?: string };
  /** Campo da compilare nel piede, prima dei pulsanti. */
  form?: ReactNode;
  /** Avvisi attivi della struttura o del campo: solo negli stati in cui la card è ancora una proposta o una prenotazione. */
  notices?: Notice[];
  /** Contatto con la struttura in corso: etichetta sopra una barra indeterminata, in fondo al corpo della card. */
  progress?: { label: string };
  /** Tutta la card è un collegamento interno: senza piede (note, domanda, modulo, azioni), che dentro un collegamento non possono stare. */
  to?: string;
  /** Con `to`: il nome del collegamento per chi non vede, letto dopo il contenuto della card. */
  linkLabel?: string;
  /** Azioni sotto la card («Sì, prenota» / «No, continua»…). */
  children?: ReactNode;
}

/** Stati in cui la card mostra gli avvisi: chi la legge deve ancora decidere o giocare. */
export const NOTICE_STATES: ReadonlySet<ViewOptionState> = new Set<ViewOptionState>(["pending", "available", "booked", "conflict"]);

export function ResultCard({ state, title, field, dateTime, price, statusLabel, alternative, note, question, visual, look, lines, impact, form, notices, progress, to, linkLabel, children }: ResultCardProps) {
  const t = useCopy();
  const noticeList = notices && notices.length > 0 && NOTICE_STATES.has(state) && (
    <div className={styles.notices}>
      <NoticeList notices={notices} max={3} />
    </div>
  );
  // con `look` l'aspetto non viene dallo stato
  const tone = look ? look === "closed" && styles.closed : styles[state];
  const foot = !to && (note || question || form || children) && (
    <div className={styles.foot}>
      {note && <p className={styles.note}>{note}</p>}
      {question && <p className={styles.question}>{question}</p>}
      {form}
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
      {alternative && <p className={styles.alternative}>{alternative}</p>}
      {lines && lines.length > 0 && (
        <div className={styles.lines}>
          {lines.map((l, i) => (
            <p key={i}>{l}</p>
          ))}
        </div>
      )}
      {impact && (
        <div className={styles.impact}>
          <p className={styles.impactTitle}>{impact.title}</p>
          {impact.rows?.map((r, i) => <p key={i}>{r}</p>)}
          {impact.foot && <p className={styles.impactFoot}>{impact.foot}</p>}
        </div>
      )}
      {progress && (
        <div className={styles.contact}>
          <p className={styles.contactLabel} role="status">
            {progress.label}
          </p>
          <div className={styles.contactTrack} aria-hidden="true">
            <span />
          </div>
        </div>
      )}
    </>
  );
  const inner = visual ? (
    <>
      <div className={styles.head}>
        <FieldVisual variant="card" className={styles.visual} footballType={visual.footballType} photoUrl={visual.photoUrl} />
        <div className={styles.body}>{body}</div>
      </div>
      {noticeList}
      {foot}
    </>
  ) : (
    <>
      {body}
      {noticeList}
      {foot}
    </>
  );
  const cls = cx(styles.card, visual && styles.withVisual, tone);
  if (to) {
    return (
      <Link to={to} className={cls} data-state={state}>
        {inner}
        {linkLabel && <span className={styles.srOnly}>{linkLabel}</span>}
      </Link>
    );
  }
  return (
    <article className={cls} data-state={state}>
      {inner}
    </article>
  );
}
