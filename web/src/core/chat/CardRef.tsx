import { useId } from "react";
import { useCopy } from "../../lib/useCopy";
import styles from "./CardRef.module.css";

export interface CardRefRow {
  /** Il nome della scheda («Sporting Club»). */
  title: string;
  /** Lo stato di allora: l'etichetta salvata nella scheda, altrimenti quella dello stato. */
  status: string;
}

interface CardRefProps {
  rows: CardRefRow[];
  /** Tocco: apre la scheda fissata, oppure la pagina della pratica se non è più fissata. */
  onOpen: () => void;
}

/** Riga di riferimento: al posto di una scheda già mostrata più in alto o più in basso; dice com'era allora, il tocco porta allo stato di adesso. */
export function CardRef({ rows, onOpen }: CardRefProps) {
  const t = useCopy();
  const descId = useId();
  return (
    <button type="button" className={styles.ref} aria-label={t("chat.ref.open")} aria-describedby={descId} onClick={onOpen}>
      <span id={descId} className={styles.rows}>
        {rows.map((r, i) => (
          <span key={i} className={styles.row}>
            <span className={styles.name}>{r.title}</span>
            <span className={styles.status}>{r.status}</span>
          </span>
        ))}
      </span>
    </button>
  );
}
