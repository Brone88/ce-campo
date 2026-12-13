import { useEffect, useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SearchView } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { Icon } from "../../components/Icon/Icon";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { BookingStatusCard } from "../../components/ResultCard/BookingStatusCard";
import { SearchOptionCard } from "../../components/ResultCard/SearchOptionCard";
import { useCopy } from "../../lib/useCopy";
import { dayOf, rangeOf } from "../format";
import { useStructureNotices } from "../notices";
import chat from "./Chat.module.css";
import styles from "./PinnedStatus.module.css";
import type { PinnedData } from "./useBookingGroups";
import { useSearchActions } from "./useSearchActions";

const POLL_MS = 10_000;

/** Le schede della ricerca fissata, aperte: scelta, interruzione; a ricerca prenotata, solo l'opzione prenotata con il suo collegamento. */
function SearchPanel({ search, notices, onClose }: { search: SearchView; notices: ReturnType<typeof useStructureNotices>["byStructure"]; onClose: () => void }) {
  const t = useCopy();
  const qc = useQueryClient();
  const { accept, decline, stop } = useSearchActions(search.id, onClose);
  const [confirmStop, setConfirmStop] = useState(false);
  const active = search.status === "SEARCHING" || search.status === "OPTIONS_AVAILABLE";

  // l'SSE rinfresca la ricerca; finché il pannello è aperto e la ricerca viva, ogni 10 secondi anche a mano
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => void qc.invalidateQueries({ queryKey: ["search"] }), POLL_MS);
    return () => window.clearInterval(id);
  }, [active, qc]);

  const booked = search.options.find((o) => o.state === "booked");
  if (booked || search.bookingId) {
    return booked ? <SearchOptionCard option={booked} searchStatus={search.status} notices={notices} to={search.bookingId ? `/storico/${search.bookingId}` : undefined} linkLabel={t("action.visualizza-prenotazione")} /> : null;
  }
  return (
    <>
      {search.options.map((o) => (
        <SearchOptionCard
          key={o.structureId}
          option={o}
          searchStatus={search.status}
          notices={notices}
          // senza azioni la scheda porta al dettaglio della ricerca, come la riga dello Storico
          {...(o.state === "available" && o.optionId ? {} : { to: `/prenota/ricerca/${search.id}`, linkLabel: t("search.detail.open") })}
        >
          {o.state === "available" && o.optionId && (
            <>
              <ActionButton disabled={accept.isPending || decline.isPending} onClick={() => accept.mutate(o.optionId!)}>
                {t("action.si-prenota")}
              </ActionButton>
              <ActionButton variant="secondary" disabled={accept.isPending || decline.isPending} onClick={() => decline.mutate(o.optionId!)}>
                {t("action.no-continua")}
              </ActionButton>
            </>
          )}
        </SearchOptionCard>
      ))}
      {active && (
        <>
          <InfoNote>{t("search.progress.disponibile-non-significa-riservato")}</InfoNote>
          <ActionButton variant="tertiary" onClick={() => setConfirmStop(true)}>
            {t("chat.pinned.stop")}
          </ActionButton>
          <Dialog
            open={confirmStop}
            title={t("chat.pinned.stop.title")}
            onClose={() => setConfirmStop(false)}
            actions={
              <>
                <ActionButton disabled={stop.isPending} onClick={() => stop.mutate()}>
                  {t("chat.pinned.stop")}
                </ActionButton>
                <ActionButton variant="secondary" onClick={() => setConfirmStop(false)}>
                  {t("action.mantieni-la-ricerca-attuale")}
                </ActionButton>
              </>
            }
          >
            <p>{t("chat.pinned.stop.body")}</p>
          </Dialog>
        </>
      )}
    </>
  );
}

interface PinnedStatusProps {
  pinned: PinnedData;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** La pratica di cui si parla adesso, sempre in cima ai tab Chat e Calendario: barra chiusa di una riga, e sotto, aperta, le schede vive. */
export function PinnedStatus({ pinned, open, onOpenChange }: PinnedStatusProps) {
  const t = useCopy();
  const panelId = useId();
  const search = pinned.kind === "search" ? pinned.search : null;
  const { byStructure } = useStructureNotices((search?.options ?? []).map((o) => o.structureId), { enabled: open && search !== null });

  useEffect(() => {
    if (!open) return;
    // Esc dentro un dialog (interrompi, conferme del calendario) chiude il dialog, non la barra
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("dialog[open]") && onOpenChange(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  let state: "pending" | "available" | "booked" | "conflict";
  let eyebrow: string;
  let title: string;
  if (search) {
    const first = search.options[0];
    // la ricerca già finita in una prenotazione (barra di passaggio, la prenotazione è in arrivo): si dice prenotata
    const booked = search.options.some((o) => o.state === "booked");
    const available = search.options.some((o) => o.state === "available");
    state = booked ? "booked" : available ? "available" : "pending";
    eyebrow = t(booked ? "result.status.booked" : available ? "result.status.available" : "result.status.pending");
    const what = search.options.length > 1 ? t("chat.pinned.structures", { n: search.options.length }) : first?.structureName;
    title = [what, dayOf(search.startAt), rangeOf(search.startAt, search.endAt)].filter(Boolean).join(" · ");
  } else {
    const b = pinned.kind === "booking" ? pinned.booking : null;
    state = b?.status === "CONFLICT_REPORTED" ? "conflict" : "booked";
    eyebrow = t(state === "conflict" ? "result.status.conflict" : "result.status.booked");
    title = b ? [`${b.structureName}`, b.fieldName, dayOf(b.startAt), rangeOf(b.startAt, b.endAt)].join(" · ") : "";
  }

  return (
    <section className={styles.pinned} data-open={open} aria-label={t("chat.pinned.label")}>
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
            <SearchPanel search={search} notices={byStructure} onClose={() => onOpenChange(false)} />
          ) : (
            pinned.kind === "booking" && <BookingStatusCard booking={pinned.booking} to={`/storico/${pinned.booking.id}`} linkLabel={t("action.visualizza-prenotazione")} />
          )}
        </div>
      )}
    </section>
  );
}
