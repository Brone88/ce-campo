import { useId } from "react";
import { Navigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChatEmptyState } from "../../components/ChatEmptyState/ChatEmptyState";
import { DeletionCancelledNote } from "../../components/AccountDeletion/AccountDeletion";
import { api } from "../../core/api";
import { useMe } from "../../core/session";
import { ChatView } from "../../core/chat/ChatView";
import { useCopy } from "../../lib/useCopy";
import g from "./Gestore.module.css";
import { Bell } from "./Bell";
import { GK, useActiveStructure } from "./hooks";
import { SERVICE_BADGE, SHOWS_DAYS } from "./service";

/** Avviso di prova (UC18, UC22): solo negli stati con giorni rimanenti; stato simulato della struttura selezionata. */
type ServiceState = Awaited<ReturnType<typeof api.gestore.serviceState>>;

function TrialNotice({ s }: { s: ServiceState | undefined }) {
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

function Intro({ empty, settled, service }: { empty: boolean; settled: boolean; service: ServiceState | undefined }) {
  const t = useCopy();
  return (
    <>
      <ChatEmptyState
        visible={settled && empty}
        className={g.emptyState}
        eyebrow={t("gestore.home.emptyEyebrow")}
        title={t("gestore.home.emptyTitle")}
        lede={t("gestore.home.emptyLede")}
      />
      {settled && (
        <div className={g.stack}>
          <DeletionCancelledNote />
          <TrialNotice s={service} />
        </div>
      )}
    </>
  );
}

/** UC18: chat del gestore. Verifiche e prenotazioni sono nelle Notifiche (campanella). */
export function GestoreHome() {
  const t = useCopy();
  const me = useMe().data;
  const { active } = useActiveStructure();
  // Lo stato del servizio (scheda della prova) arriva insieme a cronologia e intro: la scheda non arriva dopo e non sposta niente.
  // Cambiando struttura resta il dato precedente finché arriva il nuovo, senza tornare allo stato di attesa.
  const service = useQuery({
    queryKey: GK.service(active?.id),
    queryFn: () => api.gestore.serviceState(active?.id),
    enabled: !!active,
    placeholderData: keepPreviousData,
    retry: 1, // la conversazione la aspetta: un solo nuovo tentativo
  });
  // senza telefono verificato la struttura non e' attiva: la verifica si fa in /gestore/verifiche (che non rimanda qui)
  if (me && !me.verification.phone) return <Navigate to="/gestore/verifiche" replace />;
  return (
    <ChatView
      variant="gestore"
      bell={<Bell />}
      composerPlaceholder={t("gestore.home.comunica-una-variazione")}
      pageReady={!!me && !service.isLoading}
      intro={({ empty, ready }) => <Intro empty={empty} settled={ready} service={service.data} />}
    />
  );
}
