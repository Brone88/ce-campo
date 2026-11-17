import { useId } from "react";
import styles from "./CheckField.module.css";

interface CheckFieldProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}

/** Casella con etichetta e nota: stesso disegno del consenso ai termini, senza bordo né fondo. */
export function CheckField({ checked, onChange, label, hint, disabled }: CheckFieldProps) {
  const hintId = useId();
  return (
    <div className={styles.check}>
      <input id={`${hintId}-box`} type="checkbox" checked={checked} disabled={disabled} aria-describedby={hint ? hintId : undefined} onChange={(e) => onChange(e.target.checked)} />
      <div>
        <label htmlFor={`${hintId}-box`} className={styles.label}>
          {label}
        </label>
        {hint && (
          <span id={hintId} className={styles.hint}>
            {hint}
          </span>
        )}
      </div>
    </div>
  );
}
