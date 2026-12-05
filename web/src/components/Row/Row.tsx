import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "../../lib/cx";
import { Icon, type IconName } from "../Icon/Icon";
import styles from "./Row.module.css";

interface RowProps {
  /** «Indicatore»: posizione, data o simbolo. */
  indicator?: string;
  /** Colonna di testa a tutta altezza (es. visual del campo) al posto dell'indicatore: senza bordo né padding, non nascosta ai lettori di schermo. */
  visual?: ReactNode;
  /** Con `visual`: riga compatta (88px) per le liste di ricerca. */
  dense?: boolean;
  /** Icona di testa al posto dell'indicatore di testo (colonna «Indicatore»). */
  icon?: IconName;
  /** Freccia decorativa a fine riga. */
  arrow?: boolean;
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
  /** I controlli riempiono l'altezza della riga (colonne a tutta altezza, senza margini): la riga ha l'altezza minima per due bersagli da 44px. */
  withControls?: boolean;
  /** Etichetta breve a destra dei dettagli (es. «Nuova»); entra nel nome accessibile della riga. */
  tag?: string;
}

export function Row({ indicator, icon, visual, dense, arrow, title, subtitle, muted, to, onSelect, controls, withControls, tag }: RowProps) {
  const body = (
    <>
      {visual ?? (
        <span className={styles.indicator} aria-hidden="true">
          {icon ? (
            <span className={styles.indicatorIcon}>
              <Icon name={icon} />
            </span>
          ) : (
            <span className={styles.indicatorText}>{indicator}</span>
          )}
        </span>
      )}
      <span className={styles.details}>
        <span className={styles.title}>{title}</span>
        {subtitle && <span className={styles.subtitle}>{subtitle}</span>}
      </span>
      {tag && <span className={styles.tag}>{tag}</span>}
      {arrow && (
        <span className={styles.arrow} aria-hidden="true">
          <Icon name="arrow-right" />
        </span>
      )}
    </>
  );
  const cls = cx(styles.row, !!visual && styles.withVisual, !!visual && dense && styles.dense, muted && styles.muted, !!controls && withControls && styles.withControls);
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
      {controls && <span className={cx(styles.controls, withControls && styles.controlsFlush)}>{controls}</span>}
    </div>
  );
}
