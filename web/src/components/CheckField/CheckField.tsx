import { useId } from "react";
import { InfoTip } from "../InfoTip/InfoTip";
import styles from "./CheckField.module.css";

interface CheckFieldProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  /** Istruzione: dietro un'icona info accanto all'etichetta (tooltip o bottom sheet). */
  hint?: string;
  disabled?: boolean;
  /** Solo la casella, con l'etichetta come nome accessibile (dentro una riga che ha già il testo). */
  hideLabel?: boolean;
}

/** Casella con etichetta e nota: stesso disegno del consenso ai termini, senza bordo né fondo. */
export function CheckField({ checked, onChange, label, hint, disabled, hideLabel }: CheckFieldProps) {
  const hintId = useId();
  if (hideLabel) {
    // casella sola (la riga ha già il testo): niente etichetta ne contenitore, il nome sta sull'input
    return <input type="checkbox" className={styles.bare} checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />;
  }
  return (
    <div className={styles.check}>
      <input id={`${hintId}-box`} type="checkbox" checked={checked} disabled={disabled} aria-describedby={hint ? hintId : undefined} onChange={(e) => onChange(e.target.checked)} />
      <div>
        <label htmlFor={`${hintId}-box`} className={styles.label}>
          {label}
        </label>
        {hint && (
          <InfoTip title={label} id={hintId}>
            {hint}
          </InfoTip>
        )}
      </div>
    </div>
  );
}
