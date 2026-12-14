import type { api } from "../../core/api";
import { PlanMeter } from "../../components/PlanMeter/PlanMeter";
import { useCopy } from "../../lib/useCopy";
import g from "./Gestore.module.css";
import { SERVICE_ACTION, SERVICE_BADGE, SUBSCRIPTION_PATH } from "./service";

/** Avviso di prova (UC18, UC22): giorni rimanenti, prova o abbonamento terminati, pagamento non riuscito; rimanda all'abbonamento. */
export type ServiceState = Awaited<ReturnType<typeof api.gestore.serviceState>>;

export function TrialNotice({ s }: { s: ServiceState | undefined }) {
  const t = useCopy();
  if (!s) return null;
  const pastDue = s.billing.subscription?.status === "past_due";
  if (pastDue) {
    return (
      <section className={g.card}>
        <PlanMeter line={t("gestore.trial.pastDue")} link={{ to: SUBSCRIPTION_PATH, label: t("gestore.subscription.fixPayment") }} />
      </section>
    );
  }
  if (s.serviceState === "expired") {
    return (
      <section className={g.card}>
        <PlanMeter line={t("gestore.trial.expired")} link={{ to: SUBSCRIPTION_PATH, label: t(SERVICE_ACTION.expired) }} />
      </section>
    );
  }
  if ((s.serviceState !== "trial" && s.serviceState !== "ending") || s.daysRemaining === null) return null;
  return (
    <section className={g.card}>
      <PlanMeter
        eyebrow={t("gestore.trial.eyebrow", { state: t(SERVICE_BADGE[s.serviceState]) })}
        max={s.trialDays}
        value={s.trialDays - s.daysRemaining}
        barLabel={t("gestore.trial.progress")}
        line={t("gestore.daysLeft", { n: s.daysRemaining })}
        link={{ to: SUBSCRIPTION_PATH, label: t(SERVICE_ACTION[s.serviceState]) }}
      />
    </section>
  );
}
