import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ServiceState } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { api } from "../../core/api";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { StructurePicker } from "./Account";
import g from "./Gestore.module.css";
import { GK, useActiveStructure } from "./hooks";
import { SERVICE_ACTION, SERVICE_BADGE, SHOWS_DAYS } from "./service";

/** Testi di ciascuno stato (UC22): tutti dal design, nessun pagamento reale. */
const BODY: Record<ServiceState, CopyKey[]> = {
  setup: ["gestore.subscription.completa-struttura-campi-e-canali-la", "gestore.subscription.nessuna-carta-o-dato-di-fatturazione"],
  trial: [
    "gestore.subscription.esempio-su-30-giorni-durata-definiti",
    "gestore.subscription.agentname-sta-gestendo-le-prenotazio",
    "gestore.subscription.nessun-metodo-di-pagamento-richiesto",
    "gestore.subscription.nessun-rinnovo-automatico-della-prov",
  ],
  ending: [
    "gestore.subscription.esempio-su-30-giorni-durata-definiti",
    "gestore.subscription.agentname-sta-gestendo-le-prenotazio",
    "gestore.subscription.nessun-rinnovo-automatico-della-prov",
  ],
  active: ["gestore.subscription.agentname-e-attiva-per-la-tua-strutt", "gestore.subscription.piano-periodicita-e-prossima-scadenz"],
  expired: ["gestore.subscription.le-nuove-operazioni-di-agentname-son", "gestore.subscription.le-prenotazioni-esistenti-non-vengon"],
};

/** Dettaglio aperto da «Gestisci abbonamento» / «Continua con un abbonamento» / «Attiva l'abbonamento». */
const MANAGE: Record<ServiceState, CopyKey[]> = {
  setup: [],
  trial: ["gestore.subscription.un-solo-abbonamento-per-struttura-pr", "gestore.subscription.prima-di-aderire-vedrai-prezzo-perio"],
  ending: ["gestore.subscription.un-solo-abbonamento-per-struttura-pr", "gestore.subscription.prima-di-aderire-vedrai-prezzo-perio"],
  active: ["gestore.subscription.rinnovo-fatture-e-metodo-di-pagament"],
  expired: ["gestore.subscription.un-solo-abbonamento-per-struttura-pr", "gestore.subscription.prima-di-aderire-vedrai-prezzo-perio"],
};

/** UC22 «Abbonamento»: stato del servizio in sola lettura (nessun pagamento reale). */
export function GestoreSubscription() {
  const t = useCopy();
  const { active } = useActiveStructure();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: GK.service(active?.id), queryFn: () => api.gestore.serviceState(active?.id), enabled: !!active });
  const s = q.data;

  const state = s?.serviceState;
  const purchase = state === "ending" || state === "expired";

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
            <h2 className={g.cardTitle}>{t("gestore.subscription.il-tuo-segretario-digitale")}</h2>
            <div className={g.badges}>
              <span className={`${g.badge} ${g.primary}`}>{t(SERVICE_BADGE[state])}</span>
              {SHOWS_DAYS.has(state) && s.daysRemaining !== null && <span className={g.badge}>{t("gestore.daysLeft", { n: s.daysRemaining })}</span>}
            </div>
            {BODY[state].map((k) => (
              <p key={k} className={g.muted}>
                {t(k)}
              </p>
            ))}

            {state === "setup" ? (
              <>
                <h3 className={g.heading}>{t("gestore.subscription.attiva-quando-sei-pronto")}</h3>
                <p className={g.muted}>{t("gestore.subscription.conferma-di-aver-configurato-struttu")}</p>
              </>
            ) : (
              <>
                <ActionButton variant="tertiary" disabled={purchase} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
                  {t(SERVICE_ACTION[state])}
                </ActionButton>
                {purchase && <p className={g.muted}>{t("gestore.subscription.acquisto-disponibile-dopo-la-definiz")}</p>}
                {(open || purchase) && MANAGE[state].map((k) => <InfoNote key={k}>{t(k)}</InfoNote>)}
              </>
            )}
          </section>
        )}
      </div>
    </GestoreFrame>
  );
}
