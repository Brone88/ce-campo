import { useEffect, useId, useRef, type ReactNode } from "react";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import styles from "./Dialog.module.css";

interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Azioni in fondo (ActionButton). */
  actions?: ReactNode;
  /** Elemento decorativo sopra il titolo (es. ✓ di conferma). */
  icon?: ReactNode;
  /** Nasconde la X in testa: si chiude dai pulsanti o con Esc. */
  hideClose?: boolean;
  /** Occhiello sopra il titolo (es. «ACCOUNT GIOCATORE»). */
  eyebrow?: string;
  /** Esc non chiude (es. richiesta in corso). */
  locked?: boolean;
}

/** Dialog modale su <dialog>: focus intrappolato, Esc chiude, il focus torna all'origine. */
export function Dialog({ open, title, onClose, children, actions, icon, hideClose, eyebrow, locked }: DialogProps) {
  const t = useCopy();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
    } else if (!open && d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
    }
  }, [open]);

  return (
    <dialog ref={ref} className={styles.dialog} aria-labelledby={titleId} onClose={onClose} onCancel={(e) => locked && e.preventDefault()}>
      {icon && <div className={styles.icon}>{icon}</div>}
      {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
      <div className={styles.head}>
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        {!hideClose && (
          <button type="button" className={styles.close} onClick={onClose} aria-label={t("ui.closeLabel")}>
            <span className={styles.glyph}><Icon name="close" /></span>
          </button>
        )}
      </div>
      <div className={styles.body}>{children}</div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </dialog>
  );
}
