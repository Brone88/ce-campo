import { useState, type InputHTMLAttributes } from "react";
import { useCopy } from "../../lib/useCopy";
import { FieldInput } from "../FieldBox/FieldBox";
import { Icon } from "../Icon/Icon";
import styles from "./PasswordInput.module.css";

/** Campo password dentro un FieldBox: occhio in coda per mostrare o nascondere quanto scritto. */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const t = useCopy();
  const [shown, setShown] = useState(false);
  return (
    <div className={styles.row}>
      <FieldInput {...props} type={shown ? "text" : "password"} className={styles.input} />
      <button type="button" className={styles.toggle} disabled={props.disabled} aria-label={shown ? t("form.hidePassword") : t("form.showPassword")} onClick={() => setShown((s) => !s)}>
        <Icon name={shown ? "eye-off" : "eye"} />
      </button>
    </div>
  );
}
