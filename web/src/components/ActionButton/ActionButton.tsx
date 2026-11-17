import type { ButtonHTMLAttributes } from "react";
import { Link } from "react-router-dom";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon/Icon";
import styles from "./ActionButton.module.css";

type Variant = "primary" | "secondary" | "radio" | "danger" | "danger-secondary" | "tertiary";

interface ActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: Variant;
  /** Solo `radio`: la voce scelta (pallino pieno) rispetto alle altre (pallino vuoto). */
  selected?: boolean;
  /** Se presente il pulsante è un collegamento interno. */
  to?: string;
  /** Se presente il pulsante è un normale collegamento (navigazione completa, es. /identity/spid/start). */
  href?: string;
  type?: "button" | "submit";
}

export function ActionButton({ variant = "primary", selected, to, href, className, children, disabled, type = "button", ...rest }: ActionButtonProps) {
  const cls = cx(styles.action, styles[variant === "danger-secondary" ? "dangerSecondary" : variant], variant === "radio" && selected && styles.selected, className);
  if (href && !disabled) {
    return (
      <a href={href} className={cls}>
        {children}
      </a>
    );
  }
  if (to && !disabled) {
    return (
      <Link to={to} className={cls}>
        {children}
      </Link>
    );
  }
  const radioProps = variant === "radio" ? { role: "radio" as const, "aria-checked": !!selected } : {};
  return (
    <button type={type} className={cls} disabled={disabled} {...radioProps} {...rest}>
      {variant === "radio" && (
        <span className={styles.radioIcon}>
          <Icon name={selected ? "radio-on" : "radio-off"} />
        </span>
      )}
      {children}
    </button>
  );
}
