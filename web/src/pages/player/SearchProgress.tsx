import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SearchView } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { dayOf, rangeOf, shortWhen, timeOf } from "../../core/format";
import { relevantNotices, useStructureNotices } from "../../core/notices";
import { optionFieldLabel, optionOutcomeLabel, optionPriceLabel, optionProgressLabel } from "../../core/searchOption";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

const ACTIVE = new Set(["SEARCHING", "OPTIONS_AVAILABLE"]);

/**
 * UC05–UC10, UC30, UC11: la ricerca in corso. I dati arrivano da GET /api/searches/:id e si aggiornano
 * da soli quando l'SSE (core/realtime) invalida ["search", id]. «Sì, prenota» usa una Idempotency-Key
 * generata una volta per opzione e riusata se la richiesta viene ripetuta.
 */
export function SearchProgress() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id = "" } = useParams();
  const [confirmStop, setConfirmStop] = useState(false);
  const keys = useRef(new Map<string, string>());

  const query = useQuery({
    queryKey: ["search", id],
    queryFn: async () => (await api.player.search(id)).search,
    refetchInterval: (q) => (q.state.data && ACTIVE.has(q.state.data.status) ? 10_000 : false),
  });

  const { byStructure: notices } = useStructureNotices((query.data?.options ?? []).map((o) => o.structureId));

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["search"] });
    void qc.invalidateQueries({ queryKey: ["bookings"] });
  };
  const accept = useMutation({
    mutationFn: (optionId: string) => {
      const key = keys.current.get(optionId) ?? newIdempotencyKey();
      keys.current.set(optionId, key);
      return api.player.acceptOption(id, optionId, key);
    },
    onSuccess: (_r, optionId) => {
      keys.current.delete(optionId);
      refresh();
    },
    onError: (e, optionId) => {
      if (errorCode(e) === "not_available") {
        keys.current.delete(optionId);
        toast(t("progress.notAvailable"));
        refresh();
      } else toast(t("err.generic"));
    },
  });
  const decline = useMutation({
    mutationFn: (optionId: string) => api.player.declineOption(id, optionId),
    onSuccess: refresh,
    onError: () => toast(t("err.generic")),
  });
  const stop = useMutation({
    mutationFn: () => api.player.cancelSearch(id),
    onSuccess: () => {
      refresh();
      navigate("/prenota/modulo");
    },
    onError: () => toast(t("err.generic")),
  });

  const s: SearchView | undefined = query.data;
  if (!s) {
    return (
      <PlayerFrame>
        <p className={styles.lede} role="status">
          {query.isError ? t("err.generic") : t("common.loading")}
        </p>
      </PlayerFrame>
    );
  }

  const active = ACTIVE.has(s.status);
  const booked = s.options.find((o) => o.state === "booked");
  const cardFor = (o: SearchView["options"][number], withActions: boolean) => {
    const progressLabel = optionProgressLabel(o, s.status, t);
    return (
      <ResultCard
        key={o.structureId}
        state={o.state}
        title={o.structureName}
        // il formato finché il gestore non ha scelto il campo, poi il campo
        field={optionFieldLabel(o, t("form.sportOption", { n: o.footballType }))}
        dateTime={`${dayOf(o.startAt)} · ${rangeOf(o.startAt, o.endAt)}`}
        price={optionPriceLabel(o)}
        alternative={o.alternativeTo ? t("progress.alternativeTime", { requestedTime: timeOf(o.alternativeTo) }) : undefined}
        statusLabel={optionOutcomeLabel(o, t)}
        progress={progressLabel ? { label: progressLabel } : undefined}
        visual={{ footballType: o.footballType, photoUrl: o.photoUrl }}
        notices={relevantNotices(notices[o.structureId], o.fieldId ? [o.fieldId] : o.fieldIds)}
      >
        {withActions && o.state === "available" && o.optionId && (
          <>
            <ActionButton disabled={accept.isPending} onClick={() => accept.mutate(o.optionId!)}>
              {t("action.si-prenota")}
            </ActionButton>
            <ActionButton variant="secondary" disabled={decline.isPending} onClick={() => decline.mutate(o.optionId!)}>
              {t("action.no-continua")}
            </ActionButton>
          </>
        )}
      </ResultCard>
    );
  };

  if (booked || s.bookingId) {
    const first = booked && s.effectiveFirstChoiceStructureId === booked.structureId;
    return (
      <PlayerFrame>
        <section>
          <h1 className={styles.title}>{first ? t("result.auto.il-tuo-preferito-e-tuo") : t("result.simultaneous.ci-vediamo-in-campo")}</h1>
          <p className={styles.lede}>{first ? t("result.auto.ottimo-abbiamo-prenotato-il-tuo-camp") : t("result.simultaneous.la-ricerca-e-conclusa-hai-una-sola-p")}</p>
        </section>
        {booked && cardFor(booked, false)}
        <InfoNote>{t("result.auto.la-tua-ricerca-e-conclusa-le-altre-o")}</InfoNote>
        <div className={form.form}>
          {s.bookingId && <ActionButton to={`/storico/${s.bookingId}`}>{t("action.visualizza-prenotazione")}</ActionButton>}
          <ActionButton variant="secondary" to="/prenota/modulo">
            {t("action.organizza-un-altra-partita")}
          </ActionButton>
        </div>
      </PlayerFrame>
    );
  }

  if (!active) {
    const cancelled = s.status === "CANCELLED";
    const noAvailability = s.status === "NO_AVAILABILITY";
    return (
      <PlayerFrame>
        <section>
          <h1 className={styles.title}>{cancelled ? t("search.change.ricerca-interrotta") : noAvailability ? t("search.progress.noAvailability") : t("result.none.per-ora-nessun-campo")}</h1>
          {cancelled && <p className={styles.lede}>{t("progress.stopped")}</p>}
        </section>
        {s.options.map((o) => cardFor(o, false))}
        <ActionButton to="/prenota/modulo">{t("action.crea-una-nuova-richiesta")}</ActionButton>
      </PlayerFrame>
    );
  }

  const anyAvailable = s.options.some((o) => o.state === "available");
  const mode = s.mode === "auto" ? t("mode.auto") : t("mode.manual");
  return (
    <PlayerFrame>
      <section>
        <h1 className={styles.title}>{anyAvailable ? t("search.progress.un-alternativa-e-libera") : t("search.progress.sto-verificando")}</h1>
        <p className={styles.lede}>{anyAvailable ? t("search.progress.il-campo-e-disponibile-ma-non-riserv") : t("progress.meta", { mode, when: shortWhen(s.startAt) })}</p>
      </section>
      <div className={form.form}>{s.options.map((o) => cardFor(o, true))}</div>
      <InfoNote>{t("search.progress.disponibile-non-significa-riservato")}</InfoNote>
      <ActionButton variant="tertiary" onClick={() => setConfirmStop(true)}>
        {t("action.interrompi-e-prepara-nuova-richiesta")}
      </ActionButton>
      <Dialog
        open={confirmStop}
        title={t("search.change.vuoi-cambiare-orario")}
        onClose={() => setConfirmStop(false)}
        actions={
          <>
            <ActionButton disabled={stop.isPending} onClick={() => stop.mutate()}>
              {t("action.interrompi-e-prepara-nuova-richiesta")}
            </ActionButton>
            <ActionButton variant="secondary" onClick={() => setConfirmStop(false)}>
              {t("action.mantieni-la-ricerca-attuale")}
            </ActionButton>
          </>
        }
      >
        <p>{t("search.change.la-nuova-richiesta-avra-un-nuovo-rie")}</p>
      </Dialog>
    </PlayerFrame>
  );
}
