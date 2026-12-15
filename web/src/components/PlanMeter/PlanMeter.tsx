import { Link } from "react-router-dom";
import { ActionButton } from "../ActionButton/ActionButton";
import styles from "./PlanMeter.module.css";

interface PlanMeterProps {
  eyebrow?: string;
  /** Senza barra (`max`/`value` assenti) resta una riga e il link. */
  max?: number;
  value?: number;
  barLabel?: string;
  line: string;
  link?: { to: string; label: string };
  reached?: boolean;
  /** `inline`: striscia sotto l'intestazione: riga e link affiancati, barra sottile, niente occhiello né riempimento (sta sul contenitore). */
  layout?: "inline";
}

/** Misuratore del piano (prova del gestore, prova e utilizzo del giocatore): occhiello, barra, riga e link opzionale. */
export function PlanMeter({ eyebrow, max, value, barLabel, line, link, reached, layout }: PlanMeterProps) {
  if (layout === "inline") {
    return (
      <div className={styles.inline}>
        <div className={styles.row}>
          <p className={styles.line}>{line}</p>
          {link && (
            <Link className={styles.link} to={link.to}>
              {link.label}
            </Link>
          )}
        </div>
        {max !== undefined && value !== undefined && <progress className={styles.bar} max={max} value={value} aria-label={barLabel} />}
      </div>
    );
  }
  return (
    <div className={styles.meter} data-state={reached ? "reached" : undefined}>
      {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
      {max !== undefined && value !== undefined && <progress className={styles.bar} max={max} value={value} aria-label={barLabel} />}
      <p className={styles.line}>{line}</p>
      {link && (
        <ActionButton variant="tertiary" to={link.to}>
          {link.label}
        </ActionButton>
      )}
    </div>
  );
}
