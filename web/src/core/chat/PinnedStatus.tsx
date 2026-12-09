import { useEffect, useId } from "react";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Icon } from "../../components/Icon/Icon";
import { BookingStatusCard } from "../../components/ResultCard/BookingStatusCard";
import { SearchOptionCard } from "../../components/ResultCard/SearchOptionCard";
import { useCopy } from "../../lib/useCopy";
import { dayOf, rangeOf } from "../format";
import { useStructureNotices } from "../notices";
import chat from "./Chat.module.css";
import styles from "./PinnedStatus.module.css";
import type { PinnedData } from "./useBookingGroups";

interface PinnedStatusProps {
  pinned: PinnedData;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** La pratica di cui si parla adesso, sempre in cima alla chat: barra chiusa di una riga, e sotto, aperta, le schede vive. */
export function PinnedStatus({ pinned, open, onOpenChange }: PinnedStatusProps) {
  const t = useCopy();
  const panelId = useId();
  const search = pinned.kind === "search" ? pinned.search : null;
  const { byStructure } = useStructureNotices((search?.options ?? []).map((o) => o.structureId), { enabled: open && search !== null });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onOpenChange(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  let state: "pending" | "available" | "booked" | "conflict";
  let eyebrow: string;
  let title: string;
  if (search) {
    const first = search.options[0];
    const available = search.options.some((o) => o.state === "available");
    state = available ? "available" : "pending";
    eyebrow = t(available ? "result.status.available" : "result.status.pending");
    const what = search.options.length > 1 ? t("chat.pinned.structures", { n: search.options.length }) : first?.structureName;
    title = [what, dayOf(search.startAt), rangeOf(search.startAt, search.endAt)].filter(Boolean).join(" · ");
  } else {
    const b = pinned.kind === "booking" ? pinned.booking : null;
    state = b?.status === "CONFLICT_REPORTED" ? "conflict" : "booked";
    eyebrow = t(state === "conflict" ? "result.status.conflict" : "result.status.booked");
    title = b ? [`${b.structureName}`, b.fieldName, dayOf(b.startAt), rangeOf(b.startAt, b.endAt)].join(" · ") : "";
  }

  return (
    <section className={styles.pinned} aria-label={t("chat.pinned.label")}>
      <button type="button" className={styles.bar} data-state={state} aria-expanded={open} aria-controls={panelId} onClick={() => onOpenChange(!open)}>
        <span className={styles.text}>
          <span className={styles.eyebrow} aria-live="polite">
            {eyebrow}
          </span>
          <span className={styles.title}>{title}</span>
        </span>
        <span className={styles.chevron}>
          <Icon name="chevron-down" />
        </span>
        <span className={chat.srOnly}>{t(open ? "chat.pinned.hide" : "chat.pinned.show")}</span>
      </button>
      {open && (
        <div id={panelId} className={styles.panel}>
          {search ? (
            <>
              {search.options.map((o) => (
                <SearchOptionCard key={o.structureId} option={o} searchStatus={search.status} notices={byStructure} />
              ))}
              <ActionButton variant="tertiary" size="sm" to={`/prenota/ricerca/${search.id}`}>
                {t("chat.pinned.openSearch")}
              </ActionButton>
            </>
          ) : (
            pinned.kind === "booking" && (
              <>
                <BookingStatusCard booking={pinned.booking} />
                <ActionButton variant="tertiary" size="sm" to={`/storico/${pinned.booking.id}`}>
                  {t("action.visualizza-prenotazione")}
                </ActionButton>
              </>
            )
          )}
        </div>
      )}
    </section>
  );
}
