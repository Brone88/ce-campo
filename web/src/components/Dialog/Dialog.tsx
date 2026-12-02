import { useEffect, useId, useLayoutEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from "react";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import { registerDialog } from "./openDialogs";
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
  /** `sheet`: foglio ancorato al fondo (info touch); il click sul fondale lo chiude. */
  variant?: "sheet";
  /** Elemento che prende il focus all'apertura (al posto del primo focalizzabile, di norma la X). */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Va sul titolo (`h2`, `tabIndex={-1}`); senza `initialFocusRef` è lui a prendere il focus all'apertura. */
  titleRef?: RefObject<HTMLHeadingElement | null>;
  /** Dialog aperto da un evento in diretta: nel registro dei dialog aperti non conta come «altro». */
  live?: boolean;
  /** Se restituisce true Esc e X sono ignorati, senza disattivare la X (l'evento c'è per i clic). */
  blockClose?: (e?: Event) => boolean;
}

/** Il padding del <dialog> ha target === dialog: il fondale si riconosce dalle coordinate, non dal target. */
function clickOnBackdrop(e: MouseEvent<HTMLDialogElement>, onClose: () => void) {
  if (e.target !== e.currentTarget) return;
  const r = e.currentTarget.getBoundingClientRect();
  const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  if (outside) onClose();
}

/** Dialog modale su <dialog>: focus intrappolato, Esc chiude, il focus torna all'origine. */
export function Dialog({ open, title, onClose, children, actions, icon, hideClose, eyebrow, locked, variant, initialFocusRef, titleRef, live, blockClose }: DialogProps) {
  const t = useCopy();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // iscrizione al registro dei dialog aperti: una sola alla volta, tolta alla chiusura (anche forzata) e allo smontaggio
  const unregister = useRef<(() => void) | null>(null);
  const leave = () => {
    unregister.current?.();
    unregister.current = null;
  };

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
      unregister.current ??= registerDialog(live);
      // showModal() porta il focus sul primo focalizzabile: l'elemento voluto lo si sceglie dopo
      const el = initialFocusRef?.current ?? titleRef?.current;
      if (el) {
        el.focus();
        if (el instanceof HTMLInputElement && el.value !== "") el.select();
      }
    } else if (!open && d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
      leave();
    }
  }, [open]);

  // allo smontaggio con il dialog ancora aperto lo si chiude: il browser riporta il focus a chi l'aveva aperto
  useLayoutEffect(() => {
    const d = ref.current;
    return () => {
      leave();
      if (d?.open && typeof d.close === "function") d.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={cx(styles.dialog, variant === "sheet" && styles.sheet)}
      aria-labelledby={titleId}
      // React propaga close/cancel lungo l'albero anche se gli eventi nativi non risalgono: un dialog annidato non deve far agire il padre.
      onClose={(e) => {
        if (e.target !== e.currentTarget) return;
        leave();
        onClose();
      }}
      onCancel={(e) => {
        if (e.target === e.currentTarget && (locked || blockClose?.())) e.preventDefault();
      }}
      onClick={variant === "sheet" ? (e) => clickOnBackdrop(e, onClose) : undefined}
    >
      {icon && <div className={styles.icon}>{icon}</div>}
      {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
      <div className={styles.head}>
        <h2 id={titleId} ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={styles.title}>
          {title}
        </h2>
        {!hideClose && (
          <button type="button" className={styles.close} disabled={locked} onClick={(e) => (blockClose?.(e.nativeEvent) ? undefined : onClose())} aria-label={t("ui.closeLabel")}>
            <span className={styles.glyph}><Icon name="close" /></span>
          </button>
        )}
      </div>
      <div className={styles.body}>{children}</div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </dialog>
  );
}
