import { useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConflictReport } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { conflictReasonText } from "../../core/conflictReason";
import { useFeatures } from "../../config/ConfigProvider";
import { dayOf, rangeOf, shortWhen, timeOf } from "../../core/format";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

const withHash = (code: string) => (code.startsWith("#") ? code : `#${code}`);

/** Voci della cronologia della prenotazione con un testo nel design (UC17). */
const TIMELINE: Record<string, CopyKey> = {
  "availability.check.answered": "conflict.risposta-della-struttura",
  "booking.committed": "conflict.prenotazione-registrata",
  "external.booking.recorded": "conflict.occupazione-esterna",
  "booking.conflict.reported": "conflict.segnalazione-da-verificare",
  "booking.conflict.declined": "conflict.declinedTimeline",
};

export function useGestoreBooking(id: string) {
  return useQuery({ queryKey: [...GK.bookings, id], queryFn: async () => (await api.gestore.booking(id)).booking, enabled: !!id });
}

const lines = (...nodes: ReactNode[]) => (
  <>
    {nodes.filter(Boolean).map((n, i) => (
      <span key={i} className={i === 0 ? g.block : `${g.block} ${g.small}`}>
        {n}
      </span>
    ))}
  </>
);

/** UC20 Stato 1 e UC14 Stato 2: «Prenotazione effettuata» con una sola azione, «Segnala variazione». */
export function GestoreBookingDetail() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const { id = "" } = useParams();
  const q = useGestoreBooking(id);
  const b = q.data;
  const moveRequests = useFeatures().moveRequests;
  const removeNote = useMutation({
    mutationFn: (noteId: string) => api.gestore.removeBookingNote(id, noteId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: GK.bookings }),
    onError: () => toast(t("err.generic")),
  });

  // risposta alla richiesta di spostamento del giocatore: una chiave per tentativo
  const answerKey = useRef(newIdempotencyKey());
  const answer = useMutation({
    mutationFn: (a: { requestId: string; answer: "accept" | "decline" }) => api.moveRequests.answer(a.requestId, { answer: a.answer }, `${answerKey.current}:${a.answer}`),
    onSuccess: (r, a) => {
      toast(r.status === "declined" || a.answer === "decline" ? t("gestore.move.declined") : t("gestore.move.accepted"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
    onError: (e) => {
      const code = errorCode(e);
      toast(code === "not_available" ? t("gestore.move.notAvailable") : code === "not_pending" || code === "expired" ? t("gestore.move.stale") : t("err.generic"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
  });

  if (!b) {
    return (
      <GestoreFrame>
        <p className={page.lede} role="status">
          {q.isError ? t("gestore.booking.notFound") : t("common.loading")}
        </p>
      </GestoreFrame>
    );
  }

  const conflict = b.status === "CONFLICT_REPORTED";
  const cancelled = b.status === "CANCELLED";
  const structureReason = conflictReasonText(t, b.cancellation?.structureReason ? { code: b.cancellation.structureReason.code, details: b.cancellation.structureReason.details } : null, "gestore");
  const cancelledLine =
    b.cancellation?.reason === "conflict" || b.cancellation?.reason === "structure"
      ? structureReason && t("gestore.booking.cancelledAfterReport", { reason: structureReason })
      : b.cancellation?.reason === "replaced"
        ? t("gestore.booking.cancelledReplaced")
        : b.cancellation?.reason === "player"
          ? t("gestore.booking.cancelledByPlayer")
          : null;
  const phone = b.player?.phone ?? null;
  const notes = b.notes;
  const timeline = b.timeline.flatMap((x) => (TIMELINE[x.type] ? [{ ...x, label: TIMELINE[x.type]! }] : []));
  return (
    <GestoreFrame>
      <section>
        <h1 className={page.title}>{conflict ? t("conflict.problema-segnalato") : cancelled ? t("gestore.booking.cancelled") : t("gestore.booking.prenotazione-effettuata")}</h1>
        <p className={page.lede}>{withHash(b.code)}</p>
        {cancelledLine && <p className={page.lede}>{cancelledLine}</p>}
      </section>
      <div className={g.stack}>
        <FieldBox label={t("gestore.booking.dove")} value={lines(`${b.structureName} · ${b.fieldName}`, `${dayOf(b.startAt)} · ${rangeOf(b.startAt, b.endAt)}`)} />
        {b.player && (
          <FieldBox label={t("gestore.booking.chi")} value={lines(b.player.name, phone ? t("gestore.booking.phoneAuthorized", { phone }) : undefined)} />
        )}
        <FieldBox label={t("gestore.booking.origine")} value={t("gestore.booking.assignedAt", { time: timeOf(b.createdAt) })} />
        {conflict && timeline.length > 0 && (
          <div className={g.stack}>
            {timeline.map((x, i) => (
              <Row key={i} indicator={timeOf(x.at)} title={t(x.label)} />
            ))}
          </div>
        )}
        {notes.length > 0 && (
          <section className={g.stack}>
            <h2 className={g.heading}>{t("gestore.note.sectionTitle")}</h2>
            {notes.map((n) => (
              <Row
                key={n.id}
                indicator={timeOf(n.createdAt)}
                title={n.text}
                subtitle={dayOf(n.createdAt)}
                controls={
                  b.status === "BOOKED" ? (
                    <ActionButton variant="tertiary" size="xs" disabled={removeNote.isPending} onClick={() => removeNote.mutate(n.id)}>
                      {t("gestore.note.remove")}
                    </ActionButton>
                  ) : undefined
                }
              />
            ))}
          </section>
        )}
        {moveRequests && b.status === "BOOKED" && b.moveRequest?.requestedBy === "player" && (
          <section className={g.stack}>
            <InfoNote>
              {[
                t("gestore.move.request", { slot: `${dayOf(b.moveRequest.toStartAt)} · ${rangeOf(b.moveRequest.toStartAt, b.moveRequest.toEndAt)}` }),
                b.moveRequest.note ? t("gestore.move.note", { note: b.moveRequest.note }) : "",
              ]
                .filter(Boolean)
                .join(" ")}
            </InfoNote>
            <ActionButton disabled={answer.isPending} onClick={() => answer.mutate({ requestId: b.moveRequest!.id, answer: "accept" })}>
              {t("gestore.move.accept")}
            </ActionButton>
            <ActionButton variant="secondary" disabled={answer.isPending} onClick={() => answer.mutate({ requestId: b.moveRequest!.id, answer: "decline" })}>
              {t("gestore.move.decline")}
            </ActionButton>
          </section>
        )}
        {!conflict && b.status === "BOOKED" && (
          <>
            <InfoNote>{t("gestore.booking.se-e-tutto-corretto-non-devi-fare-nu")}</InfoNote>
            <ActionButton to={`/gestore/prenotazioni/${b.id}/variazione`}>{t("action.segnala-variazione")}</ActionButton>
          </>
        )}
      </div>
    </GestoreFrame>
  );
}

/** «Che cosa è cambiato?»: avviso al giocatore (la prenotazione resta valida) o annullamento. */
export function GestoreVariationChoice() {
  const t = useCopy();
  const { id = "" } = useParams();
  const q = useGestoreBooking(id);
  const b = q.data;
  return (
    <GestoreFrame>
      <section>
        <h1 className={page.title}>{t("conflict.che-cosa-e-cambiato")}</h1>
        {b && <p className={page.lede}>{t("conflict.header", { code: b.code, field: b.fieldName, when: shortWhen(b.startAt).split(" · ")[0] ?? "" })}</p>}
      </section>
      <div className={g.stack}>
        <ActionButton variant="secondary" to={`/gestore/prenotazioni/${id}/variazione/avviso`}>
          {t("gestore.variation.notify")}
        </ActionButton>
        <ActionButton variant="secondary" to={`/gestore/prenotazioni/${id}/variazione/annulla`}>
          {t("conflict.cancelBooking")}
        </ActionButton>
      </div>
    </GestoreFrame>
  );
}

/** Avviso sulla prenotazione: un messaggio al giocatore, la prenotazione resta valida. */
export function GestoreNoteForm() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id = "" } = useParams();
  const q = useGestoreBooking(id);
  const [text, setText] = useState("");
  // una chiave per tentativo, riusata nei retry: un doppio tocco non manda due avvisi
  const key = useRef(newIdempotencyKey());
  const b = q.data;
  const send = useMutation({
    mutationFn: () => api.gestore.addBookingNote(id, { text: text.trim() }, key.current),
    onSuccess: () => {
      toast(t("gestore.note.sent"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      navigate(`/gestore/prenotazioni/${id}`, { replace: true });
    },
    onError: (e) => {
      const code = errorCode(e);
      toast(code === "booking_not_active" ? t("gestore.note.notActive") : code === "no_player" ? t("gestore.note.noPlayer") : t("err.generic"));
    },
  });
  return (
    <GestoreFrame>
      <section>
        <h1 className={page.title}>{t("gestore.variation.notify")}</h1>
        {b && <p className={page.lede}>{t("conflict.header", { code: b.code, field: b.fieldName, when: shortWhen(b.startAt).split(" · ")[0] ?? "" })}</p>}
      </section>
      <form
        className={g.stack}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length >= 3) send.mutate();
        }}
      >
        <FieldBox label={t("gestore.note.label")}>
          {(fid) => <FieldTextarea id={fid} maxLength={300} aria-required value={text} onChange={(e) => (setText(e.target.value), (key.current = newIdempotencyKey()))} placeholder={t("gestore.note.placeholder")} />}
        </FieldBox>
        <InfoNote>{t("gestore.note.info")}</InfoNote>
        <ActionButton type="submit" disabled={!b || text.trim().length < 3 || send.isPending}>
          {t("gestore.note.submit")}
        </ActionButton>
      </form>
    </GestoreFrame>
  );
}

const CONFLICT_REASONS: Array<{ value: ConflictReport["reason"]; label: CopyKey }> = [
  { value: "closure", label: "action.chiusura" },
  { value: "already_busy", label: "conflict.reasonExternal" },
  { value: "other", label: "action.altro" },
];

/** UC17: «Che cosa è cambiato?» → «Invia segnalazione». */
export function GestoreConflictForm() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id = "" } = useParams();
  const q = useGestoreBooking(id);
  // nessuna scelta di partenza: il gestore deve decidere, e con «Altro» il motivo è obbligatorio (lo legge il giocatore)
  const [reason, setReason] = useState<ConflictReport["reason"] | null>(null);
  const [details, setDetails] = useState("");
  const [tried, setTried] = useState(false);
  // il server ha rifiutato il testo (422 details_required, es. un segnaposto): l'errore resta finché il testo cambia
  const [serverRejected, setServerRejected] = useState(false);
  const b = q.data;
  const missingReason = reason === "other" && details.trim().length < 3;

  const send = useMutation({
    mutationFn: () => api.gestore.reportConflict(id, { reason: reason!, ...(details.trim() ? { details: details.trim() } : {}) }),
    onSuccess: () => {
      toast(t("conflict.sent"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      navigate(`/gestore/prenotazioni/${id}`, { replace: true });
    },
    onError: (e) => {
      const code = errorCode(e);
      if (code === "details_required") setServerRejected(true);
      else toast(code === "booking_not_active" ? t("gestore.checks.stale") : t("err.generic"));
    },
  });

  return (
    <GestoreFrame>
      <section>
        <h1 className={page.title}>{t("conflict.che-cosa-e-cambiato")}</h1>
        {b && <p className={page.lede}>{t("conflict.header", { code: b.code, field: b.fieldName, when: shortWhen(b.startAt).split(" · ")[0] ?? "" })}</p>}
      </section>
      <form
        className={g.stack}
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason) return;
          if (missingReason) return setTried(true);
          send.mutate();
        }}
      >
        <div role="radiogroup" className={g.stack}>
          {CONFLICT_REASONS.map((r) => (
            <ActionButton variant="radio" key={r.value} selected={reason === r.value} onClick={() => setReason(r.value)}>
              {t(r.label)}
            </ActionButton>
          ))}
        </div>
        <FieldBox label={reason === "other" ? t("conflict.reasonLabel") : t("conflict.dettagli")} error={(tried && missingReason) || serverRejected ? t("conflict.reasonRequired") : undefined}>
          {(fid) => <FieldTextarea id={fid} maxLength={1000} aria-required={reason === "other"} value={details} onChange={(e) => (setDetails(e.target.value), setServerRejected(false))} placeholder={reason === "other" ? t("conflict.reasonPlaceholder") : t("conflict.campo-occupato-da-stefano-prenotato")} />}
        </FieldBox>
        <InfoNote>{t("conflict.formNote")}</InfoNote>
        <ActionButton type="submit" disabled={!b || !reason || send.isPending}>
          {t("conflict.submit")}
        </ActionButton>
      </form>
    </GestoreFrame>
  );
}
