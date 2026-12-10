import type { ButtonHTMLAttributes, Ref } from "react";
import { Link } from "react-router-dom";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon/Icon";
import styles from "./ActionButton.module.css";

type Variant = "primary" | "secondary" | "tertiary" | "radio";
type Size = "md" | "sm" | "xs";

interface ActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: Variant;
  size?: Size;
  /** Solo con primary e secondary: il rosso. */
  danger?: boolean;
  /** A tutta larghezza: predefinito true con size "md", false con "sm" e "xs". */
  block?: boolean;
  /** Solo `radio`: la voce scelta (pallino pieno) rispetto alle altre (pallino vuoto). */
  selected?: boolean;
  /** Se presente il pulsante è un collegamento interno. */
  to?: string;
  /** Se presente il pulsante è un normale collegamento (navigazione completa, es. /identity/spid/start). */
  href?: string;
  /** Solo con href: passato all'<a>. */
  download?: boolean | string;
  type?: "button" | "submit";
  /** Solo quando è un <button>: con `to` o `href` (e non disattivato) il componente rende un collegamento e il ref non viene inoltrato. Serve a chi deve portarci il fuoco. */
  ref?: Ref<HTMLButtonElement>;
}

export function ActionButton({ variant = "primary", size = "md", danger = false, block, selected, to, href, download, className, children, disabled, type = "button", ...rest }: ActionButtonProps) {
  const cls = cx(
    styles.action,
    styles[variant],
    size !== "md" && styles[size],
    danger && styles.danger,
    (block ?? size === "md") && styles.block,
    variant === "radio" && selected && styles.selected,
    className,
  );
  if (href && !disabled) {
    return (
      <a href={href} className={cls} download={download}>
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
