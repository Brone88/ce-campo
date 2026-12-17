import type { ReactNode } from "react";
import type { SearchView, StructureNoticeView } from "@cecampo/shared";
import { dayOf, rangeOf, timeOf } from "../../core/format";
import { relevantNotices } from "../../core/notices";
import { optionFieldLabel, optionOutcomeLabel, optionPriceLabel, optionProgressLabel } from "../../core/searchOption";
import { useCopy } from "../../lib/useCopy";
import { ResultCard } from "./ResultCard";

interface SearchOptionCardProps {
  option: SearchView["options"][number];
  searchStatus: SearchView["status"];
  /** Avvisi attivi delle strutture, per `structureId` (`useStructureNotices`). */
  notices: Record<string, readonly StructureNoticeView[] | undefined>;
  /** Tutta la scheda è un collegamento a questa pagina (senza azioni sotto), con `linkLabel` come nome per chi non vede. */
  to?: string;
  linkLabel?: string;
  /** Azioni sotto la scheda («Sì, prenota» / «No, continua»). */
  children?: ReactNode;
}

/** Una scheda per struttura di una ricerca, dallo stato vivo: la pagina della ricerca e la scheda fissata della chat la disegnano allo stesso modo. */
export function SearchOptionCard({ option: o, searchStatus, notices, to, linkLabel, children }: SearchOptionCardProps) {
  const t = useCopy();
  const progressLabel = optionProgressLabel(o, searchStatus, t);
  return (
    <ResultCard
      state={o.state}
      title={o.structureName}
      // il formato finché il gestore non ha scelto il campo, poi il campo
      field={optionFieldLabel(o, t("form.sportOption", { n: o.footballType }))}
      dateTime={`${dayOf(o.startAt)} · ${rangeOf(o.startAt, o.endAt)}`}
      price={optionPriceLabel(o)}
      alternative={o.alternativeTo ? t("progress.alternativeTime", { requestedTime: timeOf(o.alternativeTo) }) : undefined}
      statusLabel={optionOutcomeLabel(o, t)}
      progress={progressLabel ? { label: progressLabel } : undefined}
      to={to}
      linkLabel={linkLabel}
      visual={{ footballType: o.footballType, photoUrl: o.photoUrl }}
      notices={relevantNotices(notices[o.structureId], o.fieldId ? [o.fieldId] : o.fieldIds, { startAt: o.startAt, endAt: o.endAt })}
    >
      {children}
    </ResultCard>
  );
}
