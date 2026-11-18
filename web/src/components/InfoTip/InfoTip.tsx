import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCopy } from "../../lib/useCopy";
import { Dialog } from "../Dialog/Dialog";
import { Icon } from "../Icon/Icon";
import styles from "./InfoTip.module.css";

interface InfoTipProps {
  /** Etichetta del controllo: titolo del bottom sheet. */
  title: string;
  /** Il testo dell'istruzione. */
  children: ReactNode;
  /** Id del testo (per l'`aria-describedby` del controllo). */
  id?: string;
}

const FINE_POINTER = "(hover: hover) and (pointer: fine)";
const GAP = 8;
const EDGE = 12;

/** Tooltip solo con puntatore fine e Popover API; altrimenti bottom sheet. */
const wantsTooltip = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  typeof HTMLElement.prototype.showPopover === "function" &&
  window.matchMedia(FINE_POINTER).matches;

const isOpenPopover = (el: HTMLElement | null): boolean => {
  try {
    return !!el?.matches(":popover-open");
  } catch {
    return false;
  }
};

/** Icona info accanto all'etichetta: apre il testo in un tooltip (mouse) o in un bottom sheet (touch). */
export function InfoTip({ title, children, id }: InfoTipProps) {
  const t = useCopy();
  const ownId = useId();
  const tipId = id ?? ownId;
  const [tooltip, setTooltip] = useState(wantsTooltip);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  /** Aperto da hover o da focus: si chiude da solo. Un click lo fissa. */
  const transient = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(FINE_POINTER);
    const update = () => setTooltip(wantsTooltip());
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    const tip = tipRef.current;
    if (!trigger || !tip) return;
    const a = trigger.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const below = a.bottom + GAP + h <= window.innerHeight - EDGE || a.top - GAP - h < EDGE;
    const center = a.left + a.width / 2;
    const left = Math.min(Math.max(center - w / 2, EDGE), Math.max(EDGE, window.innerWidth - EDGE - w));
    tip.style.left = `${left}px`;
    tip.style.top = `${below ? a.bottom + GAP : a.top - GAP - h}px`;
    tip.style.setProperty("--arrow-x", `${center - left}px`);
    tip.dataset.side = below ? "bottom" : "top";
    tip.dataset.ready = "";
  }, []);

  const show = () => {
    const tip = tipRef.current;
    if (tip && !isOpenPopover(tip)) tip.showPopover();
  };
  const hide = () => {
    const tip = tipRef.current;
    if (tip && isOpenPopover(tip)) tip.hidePopover();
  };
  const later = (fn: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // il sheet si smonta alla chiusura: il focus torna al trigger (il <dialog> nativo lo farebbe solo con close())
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open && !tooltip) triggerRef.current?.focus();
    wasOpen.current = open;
  }, [open, tooltip]);

  // si chiude a scroll (anche quello del dialog) e resize, finché è aperto
  useEffect(() => {
    if (!open || !tooltip) return;
    const close = () => {
      const tip = tipRef.current;
      if (tip && isOpenPopover(tip)) tip.hidePopover();
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open, tooltip]);

  const onToggle = (e: { nativeEvent: Event }) => {
    const isOpen = (e.nativeEvent as Event & { newState?: string }).newState === "open";
    setOpen(isOpen);
    if (isOpen) place();
    else {
      transient.current = false;
      delete tipRef.current?.dataset.ready;
    }
  };

  const leave = () => {
    clearTimeout(timer.current);
    if (!transient.current) return;
    later(() => {
      if (transient.current) hide();
    }, 100);
  };

  const triggerProps = tooltip
    ? {
        popoverTarget: tipId,
        "aria-controls": tipId,
        onClick: (e: { preventDefault: () => void }) => {
          clearTimeout(timer.current);
          if (transient.current && isOpenPopover(tipRef.current)) {
            // già aperto da hover o focus: il click lo fissa invece di chiuderlo
            e.preventDefault();
            transient.current = false;
          }
        },
        onPointerEnter: (e: { pointerType: string }) => {
          if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
          later(() => {
            if (!isOpenPopover(tipRef.current)) {
              transient.current = true;
              show();
            }
          }, 150);
        },
        onPointerLeave: leave,
        onFocus: () => {
          let visible = false;
          try {
            visible = !!triggerRef.current?.matches(":focus-visible");
          } catch {
            visible = false;
          }
          if (visible && !isOpenPopover(tipRef.current)) {
            transient.current = true;
            show();
          }
        },
        onBlur: () => {
          if (transient.current) hide();
        },
      }
    : { "aria-haspopup": "dialog" as const, onClick: () => setOpen(true) };

  return (
    <>
      <button ref={triggerRef} type="button" className={styles.trigger} aria-label={t("ui.infoLabel")} aria-expanded={open} aria-describedby={tipId} {...triggerProps}>
        <Icon name="info" />
      </button>
      <span ref={tipRef} id={tipId} className={styles.tip} role="tooltip" popover="auto" onToggle={onToggle} onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
        {children}
      </span>
      {/* nel body: l'icona sta dentro titoli e paragrafi, dove un <dialog> non è ammesso */}
      {!tooltip &&
        open &&
        createPortal(
          <Dialog variant="sheet" open={open} title={title} onClose={() => setOpen(false)}>
            {children}
          </Dialog>,
          document.body,
        )}
    </>
  );
}
