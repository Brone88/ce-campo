import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { PlanMeter } from "../../components/PlanMeter/PlanMeter";
import { api } from "../../core/api";
import { dateOf, priceOf } from "../../core/format";
import type { CopyKey } from "../../copy/it";
import { useBillingRedirect } from "../../lib/useBillingRedirect";
import { useCheckoutReturn } from "../../lib/useCheckoutReturn";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";
import { planQuery } from "./queries";

const RETURN_COPY = {
  success: "player.plan.return.success",
  pending: "player.plan.return.pending",
  cancelled: "player.plan.return.cancelled",
} as const satisfies Record<string, CopyKey>;

/** «Il tuo piano» (`/account/piano`): prova, Free o Completo, utilizzo di oggi e acquisto o gestione del piano a pagamento. */
export function Plan() {
  const t = useCopy();
  const q = useQuery(planQuery());
  const p = q.data;
  const result = useCheckoutReturn(p?.plan === "paid", q.refetch);

  const sub = p?.billing.subscription ?? null;
  const cancelling = p?.plan === "paid" && !!sub?.cancelAtPeriodEnd;
  const pastDue = sub?.status === "past_due";
  const price = p ? priceOf(p.priceEur) : "";
  const periodEnd = sub?.currentPeriodEnd ? dateOf(sub.currentPeriodEnd) : "";
  const hasPeriod = !!sub?.currentPeriodEnd;
  const billingReady = !!p?.billing.available;
  const redirect = useBillingRedirect("player.plan.notConfigured", q.refetch);
  /** Apre Checkout (prova, Free) o il portale (Completo, disdetta, pagamento non riuscito). */
  const onAction = () => void redirect.go(() => (p?.plan === "paid" || pastDue ? api.billing.portal() : api.billing.checkout({ plan: "player" })));

  let badge = "";
  let body = "";
  let action: { label: string; variant: "primary" | "tertiary" } | null = { label: t("player.plan.subscribe"), variant: "primary" };
  if (p) {
    if (p.plan === "trial") {
      const n = p.daysRemaining ?? 0;
      badge = n <= 1 ? t("player.plan.badge.trialLast") : t("player.plan.badge.trial", { n });
      body = t("player.plan.body.trial");
    } else if (p.plan === "free") {
      badge = t("player.plan.badge.free");
      body = t("player.plan.body.free");
    } else if (cancelling) {
      badge = t("player.plan.badge.cancelling", { date: periodEnd });
      body = t("player.plan.body.cancelling", { date: periodEnd });
      action = { label: t("player.plan.resume"), variant: "primary" };
    } else {
      badge = t("player.plan.badge.paid");
      body = hasPeriod ? t("player.plan.body.paid", { date: periodEnd, price }) : "";
      // piano a pagamento senza abbonamento Stripe (attivato a mano dall'admin): niente portale da aprire
      action = sub ? { label: t("player.plan.manage"), variant: "tertiary" } : null;
    }
    if (pastDue) action = { label: t("player.plan.fixPayment"), variant: "primary" };
  }

  return (
    <PlayerFrame>
      <BackLink to="/account">{t("account.back")}</BackLink>
      <section>
        <p className={styles.heading}>{t("player.plan.eyebrow")}</p>
        <h1 className={styles.title}>{t("player.plan.title")}</h1>
      </section>
      {p && (
        <div className={form.form}>
          {result && <InfoNote>{t(RETURN_COPY[result])}</InfoNote>}
          {pastDue && <InfoNote>{t("player.plan.pastDue")}</InfoNote>}
          {redirect.error && <InfoNote>{t(redirect.error)}</InfoNote>}

          <section className={form.channelCard}>
            <h2 className={form.cardTitle}>{t("player.plan.account.row.title")}</h2>
            <p className={form.status}>{badge}</p>
            {body && <p className={form.status}>{body}</p>}
            {p.plan === "trial" && p.daysRemaining !== null && (
              <PlanMeter
                eyebrow={t("player.plan.meter.trial.eyebrow")}
                max={p.trialDays}
                value={p.trialDays - p.daysRemaining}
                barLabel={t("player.plan.meter.trial.aria")}
                line={p.daysRemaining <= 1 ? t("player.plan.meter.trial.lastDay") : t("player.plan.meter.trial.days", { n: p.daysRemaining })}
              />
            )}
            {p.plan === "free" && p.usage && (
              <PlanMeter
                eyebrow={t("player.plan.meter.free.eyebrow")}
                max={100}
                value={p.usage.pct}
                barLabel={t("player.plan.meter.free.aria")}
                line={p.usage.reached ? t("player.plan.meter.free.reached") : t("player.plan.meter.free.line", { pct: p.usage.pct })}
                reached={p.usage.reached}
              />
            )}
          </section>

          <section className={form.channelCard}>
            <h2 className={form.cardTitle}>{t("player.plan.free.title")}</h2>
            {p.plan === "free" && <p className={form.status}>{t("player.plan.current")}</p>}
            <p className={form.status}>{t("player.plan.free.includes")}</p>
          </section>

          <section className={form.channelCard}>
            <h2 className={form.cardTitle}>{t("player.plan.paid.title")}</h2>
            {p.plan === "paid" && <p className={form.status}>{t("player.plan.current")}</p>}
            <p className={form.status}>{t("player.plan.paid.includes")}</p>
            <p className={form.status}>{t("player.plan.price", { price })}</p>
            {p.plan !== "paid" && <p className={form.status}>{t("player.plan.priceNote")}</p>}
            {action && (
              <ActionButton variant={action.variant} disabled={!billingReady || redirect.busy} onClick={onAction}>
                {action.label}
              </ActionButton>
            )}
            {action && !billingReady && <p className={form.status}>{t("player.plan.notConfigured")}</p>}
            {p.plan === "paid" && billingReady && sub && <p className={form.status}>{t("player.plan.receipts")}</p>}
          </section>
        </div>
      )}
    </PlayerFrame>
  );
}
