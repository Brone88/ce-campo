import type { ReactNode } from "react";
import type { api } from "../../core/api";
import { PlanMeter } from "../../components/PlanMeter/PlanMeter";
import { useCopy } from "../../lib/useCopy";
import { dateOf, priceOf } from "../../core/format";
import styles from "../../components/BottomNav/BottomNav.module.css";
import g from "./Gestore.module.css";
import { useServiceState } from "./hooks";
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
        line={daysLine(t, s.daysRemaining)}
        link={{ to: SUBSCRIPTION_PATH, label: t(SERVICE_ACTION[s.serviceState]) }}
      />
    </section>
  );
}

/** Avviso del piano per la striscia sotto l'intestazione della chat del gestore (sotto i 1024px): prova, prova terminata o pagamento non riuscito. */
export function useTrialStrip(s: ServiceState | undefined): { content: ReactNode | null; state?: "alert" } {
  const t = useCopy();
  if (!s) return { content: null };
  if (s.billing.subscription?.status === "past_due") {
    return { content: <PlanMeter layout="inline" line={t("gestore.trial.pastDue")} link={{ to: SUBSCRIPTION_PATH, label: t("gestore.subscription.fixPayment") }} />, state: "alert" };
  }
  if (s.serviceState === "expired") {
    return { content: <PlanMeter layout="inline" line={t("gestore.trial.expired")} link={{ to: SUBSCRIPTION_PATH, label: t(SERVICE_ACTION.expired) }} />, state: "alert" };
  }
  if ((s.serviceState !== "trial" && s.serviceState !== "ending") || s.daysRemaining === null) return { content: null };
  return {
    content: (
      <PlanMeter
        layout="inline"
        max={s.trialDays}
        value={s.trialDays - s.daysRemaining}
        barLabel={t("gestore.trial.progress")}
        line={s.daysRemaining <= 1 ? t("gestore.trial.lastDay") : t("gestore.trial.inline", { n: s.daysRemaining })}
        link={{ to: SUBSCRIPTION_PATH, label: t(SERVICE_ACTION[s.serviceState]) }}
      />
    ),
  };
}

function daysLine(t: ReturnType<typeof useCopy>, n: number): string {
  return n <= 1 ? t("gestore.trial.lastDay") : t("gestore.daysLeft", { n });
}

/** Card del piano in fondo alla sidebar del gestore desktop (da 1024px): stesso stato di TrialNotice, più rinnovo e disdetta. */
export function SidebarPlan() {
  const t = useCopy();
  const s = useServiceState().data;
  if (!s) return null;
  const sub = s.billing.subscription;
  const link = (label: string) => ({ to: SUBSCRIPTION_PATH, label });
  let alert = false;
  let eyebrow: string | undefined;
  let bar: { max: number; value: number } | undefined;
  let line: string;
  let action: { to: string; label: string };
  if (sub?.status === "past_due") {
    alert = true;
    line = t("gestore.trial.pastDue");
    action = link(t("gestore.subscription.fixPayment"));
  } else if (s.serviceState === "expired") {
    alert = true;
    eyebrow = t(s.endedAfterPaid ? "gestore.subscription.ended" : "gestore.subscription.prova-terminata");
    line = t("gestore.trial.expired");
    action = link(t(SERVICE_ACTION.expired));
  } else if ((s.serviceState === "trial" || s.serviceState === "ending") && s.daysRemaining !== null) {
    eyebrow = t(SERVICE_BADGE[s.serviceState]);
    bar = { max: s.trialDays, value: s.trialDays - s.daysRemaining };
    line = daysLine(t, s.daysRemaining);
    action = link(t(SERVICE_ACTION[s.serviceState]));
  } else if (s.serviceState === "active" && sub?.cancelAtPeriodEnd) {
    eyebrow = t(SERVICE_BADGE.active);
    line = t("gestore.subscription.cancellingBadge", { date: sub.currentPeriodEnd ? dateOf(sub.currentPeriodEnd) : "" });
    action = link(t("gestore.subscription.resume"));
  } else if (s.serviceState === "active" && sub?.currentPeriodEnd) {
    eyebrow = t(SERVICE_BADGE.active);
    line = t("gestore.subscription.activeBody", { date: dateOf(sub.currentPeriodEnd), price: priceOf(s.priceEur) });
    action = link(t(SERVICE_ACTION.active));
  } else {
    return null;
  }
  return (
    <section className={styles.plan} data-state={alert ? "alert" : undefined} aria-label={t("gestore.trial.cardLabel")}>
      <PlanMeter eyebrow={eyebrow} max={bar?.max} value={bar?.value} barLabel={t("gestore.trial.progress")} line={line} link={action} />
    </section>
  );
}
