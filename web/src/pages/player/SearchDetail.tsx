import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { SearchView } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { Dialog } from "../../components/Dialog/Dialog";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { SearchOptionCard } from "../../components/ResultCard/SearchOptionCard";
import { useSearchActions } from "../../core/chat/useSearchActions";
import { useStructureNotices } from "../../core/notices";
import { useCopy } from "../../lib/useCopy";
import { api } from "../../core/api";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

const ACTIVE = new Set(["SEARCHING", "OPTIONS_AVAILABLE"]);

/**
 * UC05–UC11: il dettaglio di una richiesta, in qualunque stato (Trello #129). Ci si arriva dalla scheda nella barra
 * fissata, dalle righe di riferimento della chat, dalla riga dello Storico e dai push. In corso: le schede con «Sì,
 * prenota» / «No, continua» e «Interrompi la ricerca»; finita senza prenotazione: lo stato e le schede; finita in una
 * prenotazione: il dettaglio della prenotazione.
 */
export function SearchDetail() {
  const t = useCopy();
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const [confirmStop, setConfirmStop] = useState(false);
  const { accept, decline, stop } = useSearchActions(id, () => setConfirmStop(false));

  const query = useQuery({
    queryKey: ["search", id],
    queryFn: async () => (await api.player.search(id)).search,
    refetchInterval: (q) => (q.state.data && ACTIVE.has(q.state.data.status) ? 10_000 : false),
  });
  const s: SearchView | undefined = query.data;
  const { byStructure: notices } = useStructureNotices((s?.options ?? []).map((o) => o.structureId));

  // una ricerca finita in una prenotazione ha come dettaglio quello della prenotazione
  const bookingId = s?.bookingId;
  useEffect(() => {
    if (bookingId) navigate(`/storico/${bookingId}`, { replace: true });
  }, [bookingId, navigate]);

  const back = <BackLink to="/storico">{t("history.back")}</BackLink>;
  if (!s || bookingId) {
    return (
      <PlayerFrame>
        {back}
        <p className={styles.lede} role="status">
          {query.isError ? t("err.generic") : t("common.loading")}
        </p>
      </PlayerFrame>
    );
  }

  const active = ACTIVE.has(s.status);
  const anyAvailable = s.options.some((o) => o.state === "available");
  const busy = accept.isPending || decline.isPending;
  const cards = s.options.map((o) => (
    <SearchOptionCard key={o.structureId} option={o} searchStatus={s.status} notices={notices}>
      {active && o.state === "available" && o.optionId && (
        <>
          <ActionButton disabled={busy} onClick={() => accept.mutate(o.optionId!)}>
            {t("action.si-prenota")}
          </ActionButton>
          <ActionButton variant="secondary" disabled={busy} onClick={() => decline.mutate(o.optionId!)}>
            {t("action.no-continua")}
          </ActionButton>
        </>
      )}
    </SearchOptionCard>
  ));

  if (!active) {
    const cancelled = s.status === "CANCELLED";
    return (
      <PlayerFrame>
        {back}
        <section>
          <h1 className={styles.title}>{cancelled ? t("search.change.ricerca-interrotta") : s.status === "NO_AVAILABILITY" ? t("search.progress.noAvailability") : t("result.none.per-ora-nessun-campo")}</h1>
          {cancelled && <p className={styles.lede}>{t("progress.stopped")}</p>}
        </section>
        <div className={form.form}>{cards}</div>
      </PlayerFrame>
    );
  }

  return (
    <PlayerFrame>
      {back}
      <section>
        <h1 className={styles.title}>{anyAvailable ? t("search.progress.un-alternativa-e-libera") : t("search.progress.sto-verificando")}</h1>
        {anyAvailable && <p className={styles.lede}>{t("search.progress.il-campo-e-disponibile-ma-non-riserv")}</p>}
      </section>
      <div className={form.form}>{cards}</div>
      <InfoNote>{t("search.progress.disponibile-non-significa-riservato")}</InfoNote>
      <ActionButton variant="tertiary" onClick={() => setConfirmStop(true)}>
        {t("chat.pinned.stop")}
      </ActionButton>
      <Dialog
        open={confirmStop}
        title={t("chat.pinned.stop.title")}
        onClose={() => setConfirmStop(false)}
        actions={
          <>
            <ActionButton disabled={stop.isPending} onClick={() => stop.mutate()}>
              {t("chat.pinned.stop")}
            </ActionButton>
            <ActionButton variant="secondary" onClick={() => setConfirmStop(false)}>
              {t("action.mantieni-la-ricerca-attuale")}
            </ActionButton>
          </>
        }
      >
        <p>{t("chat.pinned.stop.body")}</p>
      </Dialog>
    </PlayerFrame>
  );
}
