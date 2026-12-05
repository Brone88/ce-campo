import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { useLocation } from "react-router-dom";
import { Bell as SharedBell } from "../../components/Bell/Bell";
import { useCopy } from "../../lib/useCopy";
import { useChecks, useMoveRequests, useNewBookings } from "./checks";
import g from "./Gestore.module.css";
import { useNotificationsMenu } from "./menu";
import { NotificationsList } from "./NotificationsList";

const EDGE = 12;
const GAP = 8;

const isOpenPopover = (el: HTMLElement | null): boolean => {
  try {
    return !!el?.matches(":popover-open");
  } catch {
    return false;
  }
};

/** Menu a tendina delle notifiche (da 1024px, con la Popover API): `popover="auto"` chiude su Esc e clic fuori. */
function BellMenu({ label, count, maxLabel }: { label: string; count: number; maxLabel: string }) {
  const t = useCopy();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** Stato del menu al `pointerdown`: il clic fuori lo chiude prima del `click`, che non deve riaprirlo. */
  const wasOpen = useRef<boolean | null>(null);
  const { pathname, search } = useLocation();

  const hide = useCallback(() => {
    const panel = panelRef.current;
    if (panel && isOpenPopover(panel)) panel.hidePopover();
  }, []);

  const place = () => {
    const button = buttonRef.current;
    const panel = panelRef.current;
    if (!button || !panel) return;
    const a = button.getBoundingClientRect();
    const w = panel.offsetWidth;
    const top = (button.closest("header") ?? button).getBoundingClientRect().bottom + GAP;
    panel.style.left = `${Math.min(Math.max(a.right - w, EDGE), Math.max(EDGE, window.innerWidth - EDGE - w))}px`;
    panel.style.top = `${top}px`;
    panel.style.maxHeight = `${Math.max(0, Math.min(560, window.innerHeight - top - EDGE))}px`;
    panel.dataset.ready = "";
  };

  const onToggle = (e: { nativeEvent: Event }) => {
    const isOpen = (e.nativeEvent as Event & { newState?: string }).newState === "open";
    setOpen(isOpen);
    if (isOpen) place();
    else delete panelRef.current?.dataset.ready;
  };

  // cambio pagina: si chiude (anche sullo stesso indirizzo, dove il clic su una riga lo chiude da sé)
  useEffect(hide, [pathname, search, hide]);

  // da aperto: Esc riporta il focus al campanello; resize e un dialog che si apre chiudono il menu
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      hide();
      buttonRef.current?.focus();
    };
    const onDialog = () => {
      if (document.querySelector("dialog[open]")) hide();
    };
    const observer = new MutationObserver(onDialog);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", hide);
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", hide);
    };
  }, [open, hide]);

  const toggle = (e: MouseEvent) => {
    // il pointerdown vale solo per un clic vero (detail > 0); da tastiera conta lo stato attuale
    const was = e.detail > 0 && wasOpen.current !== null ? wasOpen.current : isOpenPopover(panelRef.current);
    wasOpen.current = null;
    const panel = panelRef.current;
    if (!panel) return;
    if (was) hide();
    else if (!isOpenPopover(panel)) panel.showPopover();
  };

  const headingId = `${panelId}-title`;
  return (
    <>
      <SharedBell
        to="/gestore/notifiche"
        label={label}
        count={count}
        maxLabel={maxLabel}
        onToggle={toggle}
        onPointerDown={() => (wasOpen.current = isOpenPopover(panelRef.current))}
        expanded={open}
        controls={panelId}
        buttonRef={buttonRef}
      />
      <div
        ref={panelRef}
        id={panelId}
        className={g.bellPanel}
        popover="auto"
        role="group"
        aria-labelledby={headingId}
        onToggle={onToggle}
        onClick={(e) => {
          if ((e.target as Element).closest("a")) hide();
        }}
      >
        <h2 id={headingId} className={g.bellPanelTitle}>
          {t("gestore.notifiche.title")}
        </h2>
        {/* le query dell'elenco partono solo a menu aperto */}
        {open && <NotificationsList level={3} />}
      </div>
    </>
  );
}

/** Campanella del gestore: il numero è quello delle verifiche e delle richieste di spostamento in attesa più le prenotazioni nuove non ancora lette (Trello #119). Da 1024px apre un menu; altrimenti porta alla pagina delle notifiche. */
export function Bell() {
  const t = useCopy();
  const checks = useChecks().data?.total ?? 0;
  const moves = useMoveRequests().data?.total ?? 0;
  const fresh = useNewBookings().data?.total ?? 0;
  const pendingTotal = checks + moves;
  const total = pendingTotal + fresh;
  const menu = useNotificationsMenu();
  // l'etichetta dice cosa aspetta: solo verifiche, solo richieste di spostamento, o entrambe
  const pending =
    pendingTotal === 0
      ? t("gestore.notifiche.title")
      : moves === 0
        ? checks === 1
          ? t("gestore.notifiche.bell-one")
          : t("gestore.notifiche.bell-many", { n: checks })
        : checks === 0
          ? moves === 1
            ? t("gestore.notifiche.bell.moves-one")
            : t("gestore.notifiche.bell.moves-many", { n: moves })
          : t("gestore.notifiche.bell.mixed", {
              checks: checks === 1 ? t("gestore.notifiche.bell.part-checks-one") : t("gestore.notifiche.bell.part-checks-many", { n: checks }),
              moves: moves === 1 ? t("gestore.notifiche.bell.part-moves-one") : t("gestore.notifiche.bell.part-moves-many", { n: moves }),
            });
  // con prenotazioni nuove si aggiungono in coda: «Notifiche, 1 nuova prenotazione»
  const label = fresh === 0 ? pending : t("gestore.notifiche.bell.with-bookings", { pending, bookings: fresh === 1 ? t("gestore.notifiche.bell.part-bookings-one") : t("gestore.notifiche.bell.part-bookings-many", { n: fresh }) });
  const maxLabel = t("gestore.notifiche.count-max");
  if (menu) return <BellMenu label={label} count={total} maxLabel={maxLabel} />;
  return <SharedBell to="/gestore/notifiche" label={label} count={total} maxLabel={maxLabel} />;
}
