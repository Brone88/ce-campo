import { useQuery } from "@tanstack/react-query";
import type { ServiceState } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { api } from "../../core/api";
import { dateOf, priceOf } from "../../core/format";
import type { CopyKey } from "../../copy/it";
import { useBillingRedirect } from "../../lib/useBillingRedirect";
import { useCheckoutReturn } from "../../lib/useCheckoutReturn";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { StructurePicker } from "./Account";
import g from "./Gestore.module.css";
import { GK, useActiveStructure } from "./hooks";
import { SERVICE_BADGE, SHOWS_DAYS } from "./service";

const RETURN_COPY = {
  success: "gestore.subscription.return.success",
  pending: "gestore.subscription.return.pending",
  cancelled: "gestore.subscription.return.cancelled",
} as const satisfies Record<string, CopyKey>;

/** UC22 «Abbonamento»: stato del servizio e azioni di pagamento (Checkout / portale Stripe). */
export function GestoreSubscription() {
  const t = useCopy();
  const { active } = useActiveStructure();
  const q = useQuery({ queryKey: GK.service(active?.id), queryFn: () => api.gestore.serviceState(active?.id), enabled: !!active });
  const s = q.data;
  const state: ServiceState | undefined = s?.serviceState;
  const result = useCheckoutReturn(state === "active", q.refetch);

  const sub = s?.billing.subscription ?? null;
  const cancelling = !!sub?.cancelAtPeriodEnd;
  const pastDue = sub?.status === "past_due";
  const price = s ? priceOf(s.priceEur) : "";
  const trialEnd = s?.trialEndsAt ? dateOf(s.trialEndsAt) : "";
  const periodEnd = sub?.currentPeriodEnd ? dateOf(sub.currentPeriodEnd) : "";
  const hasPeriod = !!sub?.currentPeriodEnd;

  /** Paragrafi dello stato: corpo, cosa comprende, prezzo e nota (questi ultimi solo dove si può acquistare). */
  const body: string[] = [];
  let badge: string | undefined;
  let action: { label: string; variant: "primary" | "tertiary" } | undefined;
  if (s && state) {
    badge = t(SERVICE_BADGE[state]);
    const buy = [t("gestore.subscription.includes"), t("gestore.subscription.price", { price }), t("gestore.subscription.priceNote")];
    if (state === "setup") body.push(t("gestore.subscription.completa-struttura-campi-e-canali-la"), t("gestore.subscription.nessuna-carta-o-dato-di-fatturazione"), ...buy);
    if (state === "setup") action = { label: t("gestore.subscription.attiva-l-abbonamento"), variant: "tertiary" };
    if (state === "trial") {
      body.push(t("gestore.subscription.trialBody", { days: s.trialDays, date: trialEnd }), ...buy);
      action = { label: t("gestore.subscription.attiva-l-abbonamento"), variant: "tertiary" };
    }
    if (state === "ending") {
      body.push(t("gestore.subscription.endingBody", { date: trialEnd }), ...buy);
      action = { label: t("gestore.subscription.continua-con-un-abbonamento"), variant: "primary" };
    }
    if (state === "expired") {
      if (s.endedAfterPaid) badge = t("gestore.subscription.ended");
      body.push(t("gestore.subscription.le-nuove-operazioni-di-agentname-son"), t("gestore.subscription.expiredKeeps"), ...buy);
      action = { label: t("gestore.subscription.attiva-l-abbonamento"), variant: "primary" };
    }
    if (state === "active") {
      if (cancelling) {
        badge = t("gestore.subscription.cancellingBadge", { date: periodEnd });
        body.push(t("gestore.subscription.cancellingBody", { date: periodEnd }), t("gestore.subscription.includes"));
        action = { label: t("gestore.subscription.resume"), variant: "primary" };
      } else {
        if (hasPeriod) body.push(t("gestore.subscription.activeBody", { date: periodEnd, price }));
        body.push(t("gestore.subscription.includes"));
        // attivo a mano dall'admin, senza abbonamento Stripe: niente portale da aprire
        action = sub ? { label: t(pastDue ? "gestore.subscription.fixPayment" : "gestore.subscription.manage"), variant: pastDue ? "primary" : "tertiary" } : undefined;
      }
      if (sub && pastDue && cancelling) action = { label: t("gestore.subscription.fixPayment"), variant: "primary" };
    }
  }
  const billingReady = !!s?.billing.available;
  const redirect = useBillingRedirect("gestore.subscription.notConfigured", q.refetch);
  /** Apre Checkout (setup, trial, ending, expired) o il portale (active, cancelling, past_due). */
  const onAction = () => void redirect.go(() => (state === "active" ? api.billing.portal({ structureId: active?.id }) : api.billing.checkout({ plan: "gestore", structureId: active?.id })));

  return (
    <GestoreFrame width="wide">
      <BackLink to="/gestore/account">{t("account.back")}</BackLink>
      <section>
        <p className={g.heading}>{t("gestore.subscription.account-gestore")}</p>
        <h1 className={page.title}>{t("gestore.subscription.abbonamento")}</h1>
        <p className={page.lede}>{t("gestore.subscription.un-segretario-digitale-per-la-tua-st")}</p>
      </section>

      <div className={`${g.stack} ${g.cols}`}>
        <StructurePicker />
        {state && s && (
          <section className={g.card} data-state={state}>
            {result && <InfoNote>{t(RETURN_COPY[result])}</InfoNote>}
            {pastDue && <InfoNote>{t("gestore.subscription.pastDue")}</InfoNote>}
            {redirect.error && <InfoNote>{t(redirect.error)}</InfoNote>}
            <h2 className={g.cardTitle}>{t("gestore.subscription.il-tuo-segretario-digitale")}</h2>
            <div className={g.badges}>
              <span className={`${g.badge} ${g.primary}`}>{badge}</span>
              {SHOWS_DAYS.has(state) && s.daysRemaining !== null && <span className={g.badge}>{t("gestore.daysLeft", { n: s.daysRemaining })}</span>}
            </div>
            {body.map((text) => (
              <p key={text} className={g.muted}>
                {text}
              </p>
            ))}

            {state === "setup" && (
              <>
                <h3 className={g.heading}>{t("gestore.subscription.attiva-quando-sei-pronto")}</h3>
                <p className={g.muted}>{t("gestore.subscription.conferma-di-aver-configurato-struttu")}</p>
              </>
            )}
            {action && (
              <>
                <ActionButton variant={action.variant} disabled={!billingReady || redirect.busy} onClick={onAction}>
                  {action.label}
                </ActionButton>
                {!billingReady && <p className={g.muted}>{t("gestore.subscription.notConfigured")}</p>}
              </>
            )}
          </section>
        )}
      </div>
    </GestoreFrame>
  );
}
