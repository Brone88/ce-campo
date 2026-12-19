import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { NoticeList } from "../../components/NoticeList/NoticeList";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { useFeatures } from "../../config/ConfigProvider";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { conflictReasonText } from "../../core/conflictReason";
import { relevantNotices, useStructureNotices } from "../../core/notices";
import { dayOf, euro, minutesBetween, rangeOf, timeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

/** UC12 dettaglio e UC17 lato giocatore: «Problema segnalato dalla struttura» con alternative da autorizzare esplicitamente. */
export function BookingDetail() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { bookingId = "" } = useParams();
  const moveRequests = useFeatures().moveRequests;

  const query = useQuery({ queryKey: ["bookings", bookingId], queryFn: async () => (await api.player.booking(bookingId)).booking });
  const b = query.data;
  const conflict = b?.status === "CONFLICT_REPORTED";
  // gli avvisi attivi servono a chi deve ancora giocare: prenotazione confermata e non finita
  const upcoming = b?.status === "BOOKED" && new Date(b.endAt).getTime() > Date.now();
  const { byStructure: noticesByStructure } = useStructureNotices([upcoming ? b.structureId : null]);
  const notices = b && upcoming ? relevantNotices(noticesByStructure[b.structureId], [b.fieldId], { startAt: b.startAt, endAt: b.endAt }) : [];
  const alternatives = useQuery({
    queryKey: ["bookings", bookingId, "alternatives"],
    queryFn: () => api.player.alternatives(bookingId),
    enabled: conflict,
  });
  const accept = useMutation({
    mutationFn: (fieldId: string) => api.player.acceptAlternative(bookingId, { fieldId, authorized: true }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["bookings"] });
      navigate(`/storico/${r.newBookingId}`);
    },
    onError: () => toast(t("err.generic")),
  });

  const decline = useMutation({
    mutationFn: () => api.player.declineAlternatives(bookingId),
    onSuccess: () => {
      // la prenotazione non è più in conflitto: le alternative non si rileggono (sarebbe un 409)
      qc.removeQueries({ queryKey: ["bookings", bookingId, "alternatives"] });
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
    onError: () => toast(t("err.generic")),
  });

  // «Annulla la prenotazione» (prima dell'inizio): conferma in pagina; una chiave per tentativo, riusata nei retry
  const [confirming, setConfirming] = useState(false);
  const cancelKey = useRef(newIdempotencyKey());
  const cancel = useMutation({
    mutationFn: () => api.player.cancelBooking(bookingId, cancelKey.current),
    onSuccess: () => {
      toast(t("player.cancel.done"));
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
    onError: (e) => {
      const code = errorCode(e);
      if (code === "already_started") toast(t("player.cancel.started"));
      else if (code === "not_active") toast(t("player.cancel.notActive"));
      else toast(t("err.generic"));
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
  });

  // «Ritira la richiesta» di spostamento: una chiave per tentativo
  const withdrawKey = useRef(newIdempotencyKey());
  const withdraw = useMutation({
    mutationFn: (requestId: string) => api.moveRequests.cancel(requestId, withdrawKey.current),
    onSuccess: () => {
      toast(t("player.move.withdrawn"));
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
    onError: () => {
      toast(t("err.generic"));
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
  });

  // risposta alla richiesta della struttura: una chiave per tentativo e risposta
  const answerKey = useRef(newIdempotencyKey());
  const answer = useMutation({
    mutationFn: (a: { requestId: string; answer: "accept" | "decline" }) => api.moveRequests.answer(a.requestId, { answer: a.answer, ...(a.answer === "decline" && b?.moveRequest?.onDecline === "cancel" ? { cancelBooking: true } : {}) }, `${answerKey.current}:${a.answer}`),
    onSuccess: (r, a) => {
      toast(r.cancelled ? t("player.move.declinedCancelled") : r.status === "declined" || a.answer === "decline" ? t("player.move.declined") : t("player.move.accepted"));
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
    onError: (e) => {
      const code = errorCode(e);
      toast(code === "not_available" ? t("player.move.notAvailable") : code === "not_pending" || code === "expired" ? t("player.move.stale") : t("err.generic"));
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
  });

  // «Cerca un altro campo» (S3b): nuova ricerca per lo stesso orario con le altre strutture della ricerca d'origine
  const retry = useMutation({
    mutationFn: () => api.player.retrySearch(bookingId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["bookings"] });
      void qc.invalidateQueries({ queryKey: ["search"] });
      // la nuova ricerca compare in chat come barra fissata chiusa (D60: si apre da sola solo arrivando dalla vecchia URL)
      navigate("/prenota");
    },
    onError: (e) => {
      const code = errorCode(e);
      toast(code === "active_search_exists" ? t("history.retryActiveSearch") : code === "in_progress" ? t("history.retryInProgress") : code === "no_eligible_fields" ? t("history.retryNoFields") : code === "too_many_searches" ? t("search.err.tooMany") : t("err.generic"));
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
  });

  if (!b) {
    return (
      <PlayerFrame>
        <BackLink to="/storico">{t("history.back")}</BackLink>
        <p className={styles.lede} role="status">
          {query.isError ? t("err.generic") : t("common.loading")}
        </p>
      </PlayerFrame>
    );
  }

  const a = b.structureAddress;
  const where = [[a.street, a.streetNumber].filter(Boolean).join(" "), a.city].filter(Boolean).join(", ");
  const directions = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([b.structureName, where].filter(Boolean).join(", "))}`;
  const cancelled = b.status === "CANCELLED";
  // iniziata: non si annulla più (il server risponde già_iniziata comunque)
  const started = new Date(b.startAt).getTime() <= Date.now();
  const alts = alternatives.data?.options ?? [];
  const reasonText = conflictReasonText(t, b.conflict ? { code: b.conflict.reasonCode, details: b.conflict.details } : null, "player");
  // niente punto doppio: «Campo chiuso.» + «.» -> «Campo chiuso.»
  const structureReasonText = conflictReasonText(t, b.cancellation?.structureReason ?? null, "player")?.replace(/[.!?\s]+$/, "") || null;

  return (
    <PlayerFrame>
      <BackLink to="/storico">{t("history.back")}</BackLink>
      <section>
        <h1 className={styles.title}>{conflict ? t("conflict.problema-segnalato-dalla-struttura") : cancelled ? t("history.bookingCancelled") : t("history.prenotazione-confermata")}</h1>
        <p className={styles.lede}>{b.code}</p>
        {conflict && reasonText && <p className={styles.lede}>{t("conflict.reasonLine", { reason: reasonText })}</p>}
        {cancelled && b.cancellation?.reason === "replaced" && (
          <p className={styles.lede}>{structureReasonText ? t("history.replacedAfterConflictReason", { reason: structureReasonText }) : t("history.replacedAfterConflict")}</p>
        )}
        {cancelled && b.cancellation?.by === "player" && b.cancellation.reason === "player" && <p className={styles.lede}>{t("history.cancelledByPlayer")}</p>}
        {cancelled && b.cancellation?.reason === "structure" && <p className={styles.lede}>{structureReasonText ? t("history.cancelledByStructureReason", { reason: structureReasonText }) : t("history.cancelledByStructure")}</p>}
        {cancelled && b.cancellation?.reason !== "replaced" && b.cancellation?.reason !== "player" && b.cancellation?.reason !== "structure" && (b.cancellation?.reason === "conflict" || b.cancelledAfterConflict) && (
          <p className={styles.lede}>{structureReasonText ? t("history.cancelledAfterConflictReason", { reason: structureReasonText }) : t("history.cancelledAfterConflict")}</p>
        )}
      </section>

      <div className={form.form}>
        <FieldBox label={b.structureName} value={b.fieldName} />
        <FieldBox label={t("history.quando")} value={`${dayOf(b.startAt)} · ${t("booking.when", { range: rangeOf(b.startAt, b.endAt), min: minutesBetween(b.startAt, b.endAt) })}`} />
        <FieldBox label={t("history.prezzo")} value={`${euro(b.priceCents)} · ${t("history.prezzo-del-campo")}`} />
        {where && <FieldBox label={t("history.dove")} value={where} />}
      </div>

      {notices.length > 0 && (
        <section>
          <h2 id="booking-notices" className={styles.heading}>
            {t("player.notice.title")}
          </h2>
          <NoticeList notices={notices} boxed labelledBy="booking-notices" />
        </section>
      )}

      {b.notes.length > 0 && (
        <section>
          <h2 className={styles.heading}>{t("player.notes.title")}</h2>
          <div className={form.form}>
            {b.notes.map((n) => (
              <Row key={n.id} indicator={timeOf(n.createdAt)} title={n.text} subtitle={dayOf(n.createdAt)} />
            ))}
          </div>
        </section>
      )}

      {conflict && (
        <section className={form.form}>
          <InfoNote>{t("conflict.vuoi-che-cerchi-un-alternativa-con-g")}</InfoNote>
          {alternatives.isSuccess && alts.length === 0 && <InfoNote>{t("alt.none")}</InfoNote>}
          {alts.map((o) => (
            <ResultCard
              key={o.fieldId}
              state={o.availability === "available" ? "available" : "pending"}
              statusLabel={o.availability === "available" ? t("conflict.valuta-l-alternativa") : t("alt.toVerify")}
              title={o.structureName}
              field={o.fieldName}
              dateTime={`${dayOf(o.startAt)} · ${rangeOf(o.startAt, o.endAt)}`}
              price={euro(o.priceCents)}
              visual={{ footballType: o.footballType, photoUrl: o.photoUrl }}
            >
              <InfoNote>{t("alt.line", { from: `${b.structureName}`, old: euro(b.priceCents), to: o.structureName, new: euro(o.priceCents) })}</InfoNote>
              <ActionButton disabled={accept.isPending} onClick={() => accept.mutate(o.fieldId)}>
                {t("action.autorizza-questa-alternativa")}
              </ActionButton>
            </ResultCard>
          ))}
          <ActionButton variant="secondary" disabled={decline.isPending} onClick={() => decline.mutate()}>
            {t("conflict.cancelBooking")}
          </ActionButton>
        </section>
      )}

      {cancelled && (
        <div className={form.form}>
          {b.retrySearchAvailable && (
            <ActionButton variant="secondary" disabled={retry.isPending} onClick={() => retry.mutate()}>
              {t("history.retrySearch")}
            </ActionButton>
          )}
          <ActionButton to="/prenota/calendario">{t("action.organizza-un-altra-partita")}</ActionButton>
        </div>
      )}

      {!conflict && !cancelled && (
        <div className={form.form}>
          <ActionButton href={directions}>{t("action.apri-indicazioni")}</ActionButton>
          {moveRequests && !started && !b.moveRequest && (
            <ActionButton variant="secondary" to={`/storico/${b.id}/sposta`}>
              {t("player.move.action")}
            </ActionButton>
          )}
          {moveRequests && b.moveRequest?.requestedBy === "player" && (
            <>
              <InfoNote>{t("player.move.pending", { slot: `${dayOf(b.moveRequest.toStartAt)} · ${rangeOf(b.moveRequest.toStartAt, b.moveRequest.toEndAt)}` })}</InfoNote>
              <ActionButton variant="tertiary" disabled={withdraw.isPending} onClick={() => withdraw.mutate(b.moveRequest!.id)}>
                {t("player.move.withdraw")}
              </ActionButton>
            </>
          )}
          {moveRequests && b.moveRequest?.requestedBy === "gestore" && (
            <>
              <InfoNote>
                {[
                  t("player.move.fromStructure", {
                    slot: [
                      `${dayOf(b.moveRequest.toStartAt)} · ${rangeOf(b.moveRequest.toStartAt, b.moveRequest.toEndAt)}`,
                      b.moveRequest.toFieldId !== b.fieldId ? b.moveRequest.toFieldName : "",
                      b.moveRequest.toPriceCents !== b.priceCents ? euro(b.moveRequest.toPriceCents) : "",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  }),
                  b.moveRequest.note ? t("player.move.note", { note: b.moveRequest.note }) : "",
                  b.moveRequest.onDecline === "cancel" ? t("player.move.cancelWarning") : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              </InfoNote>
              <ActionButton disabled={answer.isPending} onClick={() => answer.mutate({ requestId: b.moveRequest!.id, answer: "accept" })}>
                {t("player.move.accept")}
              </ActionButton>
              <ActionButton variant="secondary" disabled={answer.isPending} onClick={() => answer.mutate({ requestId: b.moveRequest!.id, answer: "decline" })}>
                {b.moveRequest.onDecline === "cancel" ? t("player.move.declineCancel") : t("player.move.decline")}
              </ActionButton>
            </>
          )}
          <ActionButton variant="secondary" to="/prenota/calendario">
            {t("action.organizza-un-altra-partita")}
          </ActionButton>
          {!started && !confirming && (
            <ActionButton variant="tertiary" onClick={() => setConfirming(true)}>
              {t("player.cancel.action")}
            </ActionButton>
          )}
          {!started && confirming && (
            <>
              <InfoNote>{t("player.cancel.note")}</InfoNote>
              <ActionButton disabled={cancel.isPending} onClick={() => cancel.mutate()}>
                {t("player.cancel.confirm")}
              </ActionButton>
              <ActionButton variant="tertiary" disabled={cancel.isPending} onClick={() => setConfirming(false)}>
                {t("player.cancel.back")}
              </ActionButton>
            </>
          )}
        </div>
      )}
    </PlayerFrame>
  );
}
