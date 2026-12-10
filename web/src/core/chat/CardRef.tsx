import { useCopy } from "../../lib/useCopy";
import chat from "./Chat.module.css";
import styles from "./CardRef.module.css";

export interface CardRefRow {
  /** Il nome della scheda («Sporting Club»). */
  title: string;
  /** Lo stato di adesso (quello vivo, altrimenti il salvato): l'etichetta, altrimenti quella dello stato. */
  status: string;
  /** Verifica in corso (stato vivo): una fascia leggera scorre sullo sfondo della riga. */
  pending?: boolean;
}

interface CardRefProps {
  rows: CardRefRow[];
  /** Tocco: apre la scheda fissata, oppure la pagina della pratica se non è più fissata. */
  onOpen: () => void;
}

/** Riga di riferimento: al posto di una scheda già mostrata più in alto o più in basso; dice lo stato di adesso (a parlare, per chi non vede, è l'occhiello della barra fissata), il tocco porta alla scheda o alla pratica. */
export function CardRef({ rows, onOpen }: CardRefProps) {
  const t = useCopy();
  return (
    <button type="button" className={styles.ref} aria-live="off" onClick={onOpen}>
      <span className={styles.rows}>
        {rows.map((r, i) => (
          <span key={i} className={styles.row} data-pending={r.pending || undefined}>
            <span className={styles.name}>{r.title}</span>
            <span className={styles.status}>{r.status}</span>
          </span>
        ))}
      </span>
      <span className={chat.srOnly}>{t("chat.ref.open")}</span>
    </button>
  );
}
