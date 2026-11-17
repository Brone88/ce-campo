import type { ButtonHTMLAttributes, HTMLAttributes } from "react";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon/Icon";
import styles from "./RadioChoice.module.css";

/** Gruppo di scelte in riga: per le scelte a due sole voci («Giorno / Settimana», «Automatica / Scelta manuale»). */
export function RadioChoiceGroup({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div role="radiogroup" className={cx(styles.group, className)} {...rest}>
      {children}
    </div>
  );
}

interface RadioChoiceProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role"> {
  /** La voce scelta (pallino pieno) rispetto all'altra (pallino vuoto). */
  selected: boolean;
}

/** Radio senza pulsante attorno: pallino (Circle vuoto / pieno) + parola, come «● Giorno ○ Settimana» delle Tavole. */
export function RadioChoice({ selected, className, children, ...rest }: RadioChoiceProps) {
  return (
    <button type="button" role="radio" aria-checked={selected} className={cx(styles.choice, className)} {...rest}>
      <span className={styles.dot}>
        <Icon name={selected ? "radio-on" : "radio-off"} />
      </span>
      <span className={styles.label}>{children}</span>
    </button>
  );
}
