import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { PlanMeter } from "../../components/PlanMeter/PlanMeter";
import { useCopy } from "../../lib/useCopy";
import { planQuery } from "./queries";

/** Ultimi giorni di prova in cui la chat avvisa. */
export const TRIAL_NOTICE_DAYS = 3;
/** Quota di utilizzo del piano Free da cui la chat avvisa (resta a 100%). */
export const FREE_NOTICE_PCT = 70;

/**
 * Avviso del piano per la striscia sotto l'intestazione della chat: solo con la prova agli ultimi giorni, il piano Free quasi al limite
 * o un pagamento non riuscito. `content` è null quando non c'è nulla da dire (nessuna striscia); `state` colora il contenitore.
 */
export function usePlanNotice(): { content: ReactNode | null; state?: "reached" | "alert" } {
  const t = useCopy();
  const p = useQuery(planQuery()).data;
  if (!p) return { content: null };
  const link = { to: "/account/piano", label: t("player.plan.meter.link") };

  if (p.billing.subscription?.status === "past_due") {
    return { content: <PlanMeter layout="inline" line={t("player.plan.meter.pastDue")} link={{ to: "/account/piano", label: t("player.plan.meter.pastDueLink") }} />, state: "alert" };
  }
  if (p.plan === "trial" && p.daysRemaining !== null && p.daysRemaining <= TRIAL_NOTICE_DAYS) {
    return {
      content: (
        <PlanMeter
          layout="inline"
          max={p.trialDays}
          value={p.trialDays - p.daysRemaining}
          barLabel={t("player.plan.meter.trial.aria")}
          line={p.daysRemaining <= 1 ? t("player.plan.badge.trialLast") : t("player.plan.badge.trial", { n: p.daysRemaining })}
          link={link}
        />
      ),
    };
  }
  if (p.plan === "free" && p.usage && p.usage.pct >= FREE_NOTICE_PCT) {
    return {
      content: (
        <PlanMeter
          layout="inline"
          max={100}
          value={p.usage.pct}
          barLabel={t("player.plan.meter.free.aria")}
          line={p.usage.reached ? t("player.plan.meter.free.reached") : t("player.plan.meter.free.line", { pct: p.usage.pct })}
          link={link}
        />
      ),
      state: p.usage.reached ? "reached" : undefined,
    };
  }
  return { content: null };
}
