import { useId } from "react";
import type { api } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import g from "./Gestore.module.css";
import { SERVICE_BADGE, SHOWS_DAYS } from "./service";

/** Avviso di prova (UC18, UC22): solo negli stati con giorni rimanenti; stato simulato della struttura selezionata. */
export type ServiceState = Awaited<ReturnType<typeof api.gestore.serviceState>>;

export function TrialNotice({ s }: { s: ServiceState | undefined }) {
  const t = useCopy();
  const id = useId();
  if (!s || !SHOWS_DAYS.has(s.serviceState) || s.daysRemaining === null) return null;
  const label = t("gestore.trial.eyebrow", { state: t(SERVICE_BADGE[s.serviceState]) });
  return (
    <section className={g.card} aria-labelledby={id}>
      <p id={id} className={g.eyebrow}>{label}</p>
      <progress className={g.trialBar} max={s.trialDays} value={s.trialDays - s.daysRemaining} aria-label={t("gestore.trial.progress")} />
      <p className={g.muted}>{t("gestore.trial.daysLeft", { n: s.daysRemaining })}</p>
    </section>
  );
}
