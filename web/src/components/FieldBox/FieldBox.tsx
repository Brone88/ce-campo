import { useId, type InputHTMLAttributes, type Ref, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cx } from "../../lib/cx";
import styles from "./FieldBox.module.css";

interface FieldBoxProps {
  label: string;
  /** Variante di sola lettura («Campo / Data e ora esatta»). */
  value?: ReactNode;
  /** Variante modificabile: passare un FieldInput / FieldSelect / FieldTextarea. */
  children?: (id: string) => ReactNode;
  error?: string;
  disabled?: boolean;
}

export function FieldBox({ label, value, children, error, disabled }: FieldBoxProps) {
  const id = useId();
  const cls = cx(styles.box, error && styles.invalid, disabled && styles.disabled);
  if (children) {
    return (
      <div className={cls}>
        <label className={styles.label} htmlFor={id}>
          {label}
        </label>
        {children(id)}
        {error && (
          <p id={`${id}-error`} className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
  return (
    <dl className={cls}>
      <dt className={styles.label}>{label}</dt>
      <dd className={styles.value}>{value}</dd>
    </dl>
  );
}

export function FieldInput(props: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input {...props} className={cx(styles.control, props.className)} />;
}

export function FieldSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cx(styles.control, props.className)} />;
}

export function FieldTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={2} {...props} className={cx(styles.control, styles.multiline, props.className)} />;
}
