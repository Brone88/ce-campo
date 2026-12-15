import { Navigate } from "react-router-dom";
import { DeletionCancelledNote } from "../../components/AccountDeletion/AccountDeletion";
import { useDock } from "../../core/chat/dockContext";
import { useMe } from "../../core/session";
import { ChatView } from "../../core/chat/ChatView";
import { useCopy } from "../../lib/useCopy";
import { SHELL_QUERY, useMediaQuery } from "../../lib/useMediaQuery";
import g from "./Gestore.module.css";
import { Bell } from "./Bell";
import { useEventNav } from "./eventNav";
import { GestoreEmptyState } from "./GestoreEmptyState";
import { useServiceState } from "./hooks";
import { TrialNotice, type ServiceState } from "./TrialNotice";

function Intro({ empty, settled, service }: { empty: boolean; settled: boolean; service: ServiceState | undefined }) {
  // da 1024px la card del piano sta in fondo alla barra laterale
  const shell = useMediaQuery(SHELL_QUERY);
  return (
    <>
      <GestoreEmptyState visible={settled && empty} className={g.emptyState} />
      {settled && (
        <div className={g.stack}>
          <DeletionCancelledNote />
          {!shell && <TrialNotice s={service} />}
        </div>
      )}
    </>
  );
}

/** UC18: chat del gestore. Verifiche e prenotazioni sono nelle Notifiche (campanella). */
export function GestoreHome() {
  const t = useCopy();
  const me = useMe().data;
  const { docked } = useDock();
  const service = useServiceState();
  const resolveNav = useEventNav();
  // senza telefono verificato la struttura non e' attiva: la verifica si fa in /gestore/verifiche (che non rimanda qui)
  if (me && !me.verification.phone) return <Navigate to="/gestore/verifiche" replace />;
  // con la chat fissa (da 1280px) la chat grande non c'è: si va al Calendario, senza stato di navigazione
  if (docked) return <Navigate to="/gestore/calendario" replace />;
  return (
    <ChatView
      variant="gestore"
      bell={<Bell />}
      composerPlaceholder={t("gestore.home.comunica-una-variazione")}
      pageReady={!!me && !service.isLoading}
      resolveNav={resolveNav}
      intro={({ empty, ready }) => <Intro empty={empty} settled={ready} service={service.data} />}
    />
  );
}
