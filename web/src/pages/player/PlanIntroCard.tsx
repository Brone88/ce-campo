import { useQuery } from "@tanstack/react-query";
import { PlanMeter } from "../../components/PlanMeter/PlanMeter";
import { useCopy } from "../../lib/useCopy";
import form from "./Form.module.css";
import { planQuery } from "./queries";

/** Ultimi giorni di prova in cui la chat avvisa. */
export const TRIAL_NOTICE_DAYS = 3;
/** Quota di utilizzo del piano Free da cui la chat avvisa (resta a 100%). */
export const FREE_NOTICE_PCT = 70;

/** Scheda compatta nell'intro della chat: solo con la prova agli ultimi giorni, il piano Free quasi al limite o un pagamento non riuscito. */
export function PlanIntroCard() {
  const t = useCopy();
  const p = useQuery(planQuery()).data;
  if (!p) return null;
  const link = { to: "/account/piano", label: t("player.plan.meter.link") };

  if (p.billing.subscription?.status === "past_due") {
    return (
      <section className={form.channelCard}>
        <PlanMeter line={t("player.plan.meter.pastDue")} link={{ to: "/account/piano", label: t("player.plan.meter.pastDueLink") }} />
      </section>
    );
  }
  if (p.plan === "trial" && p.daysRemaining !== null && p.daysRemaining <= TRIAL_NOTICE_DAYS) {
    return (
      <section className={form.channelCard}>
        <PlanMeter
          eyebrow={t("player.plan.meter.trial.eyebrow")}
          max={p.trialDays}
          value={p.trialDays - p.daysRemaining}
          barLabel={t("player.plan.meter.trial.aria")}
          line={p.daysRemaining <= 1 ? t("player.plan.meter.trial.lastDay") : t("player.plan.meter.trial.days", { n: p.daysRemaining })}
          link={link}
        />
      </section>
    );
  }
  if (p.plan === "free" && p.usage && p.usage.pct >= FREE_NOTICE_PCT) {
    return (
      <section className={form.channelCard}>
        <PlanMeter
          eyebrow={t("player.plan.meter.free.eyebrow")}
          max={100}
          value={p.usage.pct}
          barLabel={t("player.plan.meter.free.aria")}
          line={p.usage.reached ? t("player.plan.meter.free.reached") : t("player.plan.meter.free.line", { pct: p.usage.pct })}
          reached={p.usage.reached}
          link={link}
        />
      </section>
    );
  }
  return null;
}
