import { useId, useState, type ReactNode } from "react";
import { Icon } from "../../components/Icon/Icon";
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
  /** Prenotata: la riga prende bordo e fondo della barra fissata prenotata. */
  booked?: boolean;
}

interface CardRefProps {
  rows: CardRefRow[];
  /** Tocco: apre la scheda fissata, oppure la pagina della pratica se non è più fissata. Assente: la riga è solo un'informazione. */
  onOpen?: (() => void) | undefined;
}

/** Riga di riferimento: al posto di una scheda già mostrata più in alto o più in basso; dice lo stato di adesso (a parlare, per chi non vede, è l'occhiello della barra fissata), il tocco porta alla scheda o alla pratica. */
export function CardRef({ rows, onOpen }: CardRefProps) {
  const t = useCopy();
  const state = rows.length > 0 && rows.every((r) => r.booked) ? "booked" : undefined;
  const content = (
    <>
      <span className={styles.rows}>
        {rows.map((r, i) => (
          <span key={i} className={styles.row} data-pending={r.pending || undefined}>
            <span className={styles.name}>{r.title}</span>
            <span className={styles.status}>{r.status}</span>
          </span>
        ))}
      </span>
      {onOpen && <span className={chat.srOnly}>{t("chat.ref.open")}</span>}
    </>
  );
  return onOpen ? (
    <button type="button" className={styles.ref} data-state={state} data-ref aria-live="off" onClick={onOpen}>
      {content}
    </button>
  ) : (
    <div className={styles.ref} data-state={state} data-ref aria-live="off">
      {content}
    </div>
  );
}

interface CardRefAccordionProps {
  row: CardRefRow;
  /** La scheda intera, mostrata sotto la riga quando è aperta (con i suoi pulsanti, se ne ha). */
  children: ReactNode;
  /** Il tocco sulla riga: la chat non deve inseguire il fondo mentre la riga si apre. */
  onToggle?: () => void;
}

/** Variante della riga di riferimento per gli elenchi: il tocco apre e richiude la scheda intera subito sotto la riga; ogni riga si apre per conto suo. */
export function CardRefAccordion({ row, children, onToggle }: CardRefAccordionProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <div aria-live="off">
      <button
        type="button"
        className={styles.ref}
        data-state={row.booked ? "booked" : undefined}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => {
          onToggle?.();
          setOpen((o) => !o);
        }}
      >
        <span className={styles.row} data-pending={row.pending || undefined}>
          <span className={styles.name}>{row.title}</span>
          <span className={styles.status}>{row.status}</span>
          <span className={styles.chevron}>
            <Icon name="chevron-down" />
          </span>
        </span>
      </button>
      {open && (
        <div id={bodyId} className={styles.body}>
          {children}
        </div>
      )}
    </div>
  );
}
