import { useRef, useState, type ReactNode } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConflictReport, MoveOnDecline, MoveRequestView, OldSlotOutcome } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { conflictReasonText } from "../../core/conflictReason";
import { useFeatures } from "../../config/ConfigProvider";
import { dayOf, euro, isoToLocal, localToIso, rangeOf, shortWhen, timeOf } from "../../core/format";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import g from "./Gestore.module.css";
import { useMoveAnswer } from "./MoveRequestCard";
import { GK, useAllStructures, useStructureData } from "./hooks";
import { bookingCalendarHref } from "./time";

const withHash = (code: string) => (code.startsWith("#") ? code : `#${code}`);

/** Voci della cronologia della prenotazione con un testo nel design (UC17). */
const TIMELINE: Record<string, CopyKey> = {
  "availability.check.answered": "conflict.risposta-della-struttura",
  "booking.committed": "conflict.prenotazione-registrata",
  "external.booking.recorded": "conflict.occupazione-esterna",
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

/** Richiesta di spostamento del giocatore: la frase (con il campo e il prezzo, se cambiano) e le due risposte. */
function PlayerMoveBanner({ request, fieldId, priceCents }: { request: MoveRequestView; fieldId: string; priceCents: number }) {
  const t = useCopy();
  const answer = useMoveAnswer(request.id);
  const slot = `${dayOf(request.toStartAt)} · ${rangeOf(request.toStartAt, request.toEndAt)}${request.toFieldId !== fieldId ? ` · ${request.toFieldName}` : ""}`;
  return (
    <section className={g.stack}>
      <InfoNote>
        {[t("gestore.move.request", { slot }), request.note ? t("gestore.move.note", { note: request.note }) : "", request.toPriceCents !== priceCents ? t("gestore.move.newPrice", { price: euro(request.toPriceCents) }) : ""].filter(Boolean).join(" ")}
      </InfoNote>
      <ActionButton disabled={answer.isPending} onClick={() => answer.mutate("accept")}>
        {t("gestore.move.accept")}
      </ActionButton>
      <ActionButton variant="secondary" disabled={answer.isPending} onClick={() => answer.mutate("decline")}>
        {t("gestore.move.decline")}
      </ActionButton>
    </section>
  );
}

/** UC20 Stato 1 e UC14 Stato 2: «Prenotazione effettuata» con una sola azione, «Segnala variazione». */
export function GestoreBookingDetail() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const { id = "" } = useParams();
  const q = useGestoreBooking(id);
  const b = q.data;
  const structures = useAllStructures();
  const moveRequests = useFeatures().moveRequests;
  const removeNote = useMutation({
    mutationFn: (noteId: string) => api.gestore.removeBookingNote(id, noteId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: GK.bookings }),
    onError: () => toast(t("err.generic")),
  });

  // «Ritira la proposta»: una chiave per tentativo
  const withdrawKey = useRef(newIdempotencyKey());
  const withdraw = useMutation({
    mutationFn: (requestId: string) => api.moveRequests.cancel(requestId, withdrawKey.current),
    onSuccess: () => {
      toast(t("gestore.move.withdrawn"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
    onError: () => {
      toast(t("err.generic"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
  });

  if (!b) {
    return (
      <GestoreFrame>
        <BackLink to="/gestore/calendario">{t("gestore.calendar.torna-al-calendario")}</BackLink>
        <p className={page.lede} role="status">
          {q.isError ? t("gestore.booking.notFound") : t("common.loading")}
        </p>
      </GestoreFrame>
    );
  }

  const conflict = b.status === "CONFLICT_REPORTED";
  const cancelled = b.status === "CANCELLED";
  const structureReason = conflictReasonText(t, b.cancellation?.structureReason ? { code: b.cancellation.structureReason.code, details: b.cancellation.structureReason.details } : null, "gestore");
  // chiusura della struttura (Trello #82): il motivo è quello scritto dal gestore, senza il prefisso «Chiusura: »; una «Chiusura» segnalata (fromClosure falso) resta una segnalazione
  const closureReason = (b.cancellation?.reason === "conflict" || b.cancellation?.reason === "structure") && b.cancellation.structureReason?.code === "closure" && b.cancellation.structureReason.fromClosure ? (b.cancellation.structureReason.details ?? "") : null;
  const cancelledLine =
    closureReason !== null
      ? closureReason
        ? t("gestore.booking.cancelledByClosureReason", { reason: closureReason })
        : t("gestore.booking.cancelledByClosure")
      : b.cancellation?.reason === "conflict" || b.cancellation?.reason === "structure"
      ? structureReason && t("gestore.booking.cancelledAfterReport", { reason: structureReason })
      : b.cancellation?.reason === "replaced"
        ? t("gestore.booking.cancelledReplaced")
        : b.cancellation?.reason === "player"
          ? t("gestore.booking.cancelledByPlayer")
          : null;
  // si agisce (segnalazione, spostamento, note) solo su una prenotazione confermata e non ancora finita
  const active = b.status === "BOOKED" && new Date(b.endAt).getTime() > Date.now();
  const phone = b.player?.phone ?? null;
  const notes = b.notes;
  // «Problema segnalato · <motivo>»: da annullata il motivo è quello della struttura, da sospesa quello dell'ultima segnalazione
  const reported = b.conflicts[0];
  const reportedReason = structureReason ?? conflictReasonText(t, reported ? { code: reported.reasonCode, details: reported.details } : null, "gestore");
  const reportedLabel = closureReason !== null
    ? closureReason
      ? t("gestore.booking.timeline.closureReason", { reason: closureReason })
      : t("gestore.booking.timeline.closure")
    : reportedReason ? t("gestore.booking.timeline.problemReported", { reason: reportedReason }) : t("conflict.problema-segnalato");
  const timeline = b.timeline.flatMap((x) => (x.type === "booking.conflict.reported" ? [{ ...x, label: reportedLabel }] : TIMELINE[x.type] ? [{ ...x, label: t(TIMELINE[x.type]!) }] : []));
  // la cronologia c'è con il problema aperto e dopo l'annullamento della struttura
  const showTimeline = conflict || (cancelled && (b.cancellation?.reason === "structure" || b.cancellation?.reason === "conflict"));
  return (
    <GestoreFrame>
      {/* campo e giorno d'inizio, nel fuso della struttura (come il Calendario) */}
      <BackLink to={bookingCalendarHref(b, structures.data)}>{t("gestore.calendar.torna-al-calendario")}</BackLink>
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
        {moveRequests && active && b.moveRequest && (
          <p className={g.badges}>
            <span className={g.badge}>{t(b.moveRequest.requestedBy === "player" ? "gestore.move.badge.player" : "gestore.move.badge.gestore")}</span>
          </p>
        )}
        {showTimeline && timeline.length > 0 && (
          <div className={g.stack}>
            {timeline.map((x, i) => (
              <Row key={i} indicator={timeOf(x.at)} title={x.label} />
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
                  active ? (
                    <ActionButton variant="tertiary" size="xs" disabled={removeNote.isPending} onClick={() => removeNote.mutate(n.id)}>
                      {t("gestore.note.remove")}
                    </ActionButton>
                  ) : undefined
                }
              />
            ))}
          </section>
        )}
        {moveRequests && active && b.moveRequest?.requestedBy === "player" && <PlayerMoveBanner request={b.moveRequest} fieldId={b.fieldId} priceCents={b.priceCents} />}
        {moveRequests && active && b.moveRequest?.requestedBy === "gestore" && (
          <section className={g.stack}>
            <InfoNote>{t("gestore.move.proposed", { slot: `${dayOf(b.moveRequest.toStartAt)} · ${rangeOf(b.moveRequest.toStartAt, b.moveRequest.toEndAt)}${b.moveRequest.toFieldId !== b.fieldId ? ` · ${b.moveRequest.toFieldName}` : ""}` })}</InfoNote>
            {b.moveRequest.onDecline && <FieldBox label={t("gestore.move.onDecline.summary")} value={t(b.moveRequest.onDecline === "cancel" ? "gestore.move.onDecline.summaryCancel" : "gestore.move.onDecline.summaryKeep")} />}
            {b.moveRequest.oldSlot && (
              <FieldBox
                label={t(b.moveRequest.onDecline === "cancel" ? "gestore.move.oldSlot.summaryCancel" : "gestore.move.oldSlot.summary")}
                value={lines(t(OLD_SLOT_OPTIONS.find((o) => o.value === b.moveRequest!.oldSlot!.outcome)!.label), b.moveRequest.oldSlot.note ?? undefined)}
              />
            )}
            <ActionButton variant="tertiary" disabled={withdraw.isPending} onClick={() => withdraw.mutate(b.moveRequest!.id)}>
              {t("gestore.move.withdraw")}
            </ActionButton>
          </section>
        )}
        {!conflict && active && (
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
  const moveRequests = useFeatures().moveRequests;
  return (
    <GestoreFrame>
      <BackLink to={`/gestore/prenotazioni/${id}`}>{t("gestore.booking.torna-alla-prenotazione")}</BackLink>
      <section>
        <h1 className={page.title}>{t("conflict.che-cosa-e-cambiato")}</h1>
        {b && <p className={page.lede}>{t("conflict.header", { code: b.code, field: b.fieldName, when: shortWhen(b.startAt).split(" · ")[0] ?? "" })}</p>}
      </section>
      <div className={g.stack}>
        <ActionButton variant="secondary" to={`/gestore/prenotazioni/${id}/variazione/avviso`}>
          {t("gestore.variation.notify")}
        </ActionButton>
        {moveRequests && (
          <ActionButton variant="secondary" to={`/gestore/prenotazioni/${id}/variazione/sposta`}>
            {t("gestore.variation.move")}
          </ActionButton>
        )}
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
      <BackLink to={`/gestore/prenotazioni/${id}`}>{t("gestore.booking.torna-alla-prenotazione")}</BackLink>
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
        <FieldBox label={t("gestore.note.label")} info={t("gestore.note.info")}>
          {(fid) => <FieldTextarea id={fid} maxLength={300} aria-required aria-describedby={`${fid}-info`} value={text} onChange={(e) => (setText(e.target.value), (key.current = newIdempotencyKey()))} placeholder={t("gestore.note.placeholder")} />}
        </FieldBox>
        <ActionButton type="submit" disabled={!b || text.trim().length < 3 || send.isPending}>
          {t("gestore.note.submit")}
        </ActionButton>
      </form>
    </GestoreFrame>
  );
}

const OLD_SLOT_OPTIONS: Array<{ value: OldSlotOutcome; label: CopyKey }> = [
  { value: "busy", label: "gestore.move.oldSlot.busy" },
  { value: "closed", label: "gestore.move.oldSlot.closed" },
  { value: "open", label: "gestore.move.oldSlot.open" },
];

/** «Proponi un altro orario»: nuovo giorno e ora (ed eventuale altro campo dello stesso formato); la richiesta va al giocatore. */
export function GestoreMoveForm() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id = "" } = useParams();
  const enabled = useFeatures().moveRequests;
  const q = useGestoreBooking(id);
  const b = q.data;
  const structure = useStructureData(b?.structureId);
  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [fieldId, setFieldId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  // cosa succede alla prenotazione se il giocatore rifiuta: «annullata» è la scelta di partenza
  const [onDecline, setOnDecline] = useState<MoveOnDecline>("cancel");
  const cancelOnDecline = onDecline === "cancel";
  const questionLabel = t(cancelOnDecline ? "gestore.move.oldSlot.questionCancel" : "gestore.move.oldSlot.question");
  // cosa succede all'orario attuale se il giocatore accetta: facoltativo, nessuna scelta di partenza (toccare di nuovo la scelta la toglie)
  const [outcome, setOutcome] = useState<OldSlotOutcome | null>(null);
  const [oldNote, setOldNote] = useState("");
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // una chiave per tentativo, riusata nei retry: un doppio tocco non manda due richieste
  const key = useRef(newIdempotencyKey());
  const touch = () => {
    key.current = newIdempotencyKey();
    setError(null);
  };

  const [startDay = "", startTime = ""] = b ? isoToLocal(b.startAt).split("T") : [];
  const dayValue = day ?? startDay;
  const timeValue = time ?? startTime;
  const when = dayValue && timeValue ? `${dayValue}T${timeValue}` : "";
  const chosen = when !== "" ? new Date(when).getTime() : NaN;
  const toField = fieldId ?? b?.fieldId ?? "";
  // campi attivi con lo stesso formato del campo della prenotazione
  const current = structure.data?.fields.find((f) => f.id === b?.fieldId);
  const options = (structure.data?.fields ?? []).filter((f) => f.status === "active" && current !== undefined && f.footballType === current.footballType);
  // lo stesso minuto sullo stesso campo non e' uno spostamento
  const sameSlot = b !== undefined && !Number.isNaN(chosen) && toField === b.fieldId && Math.floor(chosen / 60_000) === Math.floor(new Date(b.startAt).getTime() / 60_000);
  // «È già l'orario della prenotazione.» solo dopo che l'utente ha cambiato qualcosa (all'apertura i campi partono dall'orario attuale)
  const touched = day !== null || time !== null || fieldId !== null;
  const missingOldNote = outcome === "closed" && oldNote.trim().length === 0;
  const dateOk = !Number.isNaN(chosen) && chosen > Date.now() && !sameSlot;
  const valid = dateOk;

  const send = useMutation({
    mutationFn: () => api.gestore.requestMove(id, { startAt: localToIso(when), ...(fieldId && fieldId !== b?.fieldId ? { fieldId } : {}), ...(note.trim() ? { note: note.trim() } : {}), onDecline, ...(outcome !== null ? { oldSlot: { outcome, ...(outcome !== "open" && oldNote.trim() ? { note: oldNote.trim() } : {}) } } : {}) }, key.current),
    onSuccess: () => {
      toast(t("gestore.move.sent"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      navigate(`/gestore/prenotazioni/${id}`, { replace: true });
    },
    onError: (e) => {
      const code = errorCode(e);
      if (code === "slot_not_free") setError(t("gestore.move.slotTaken"));
      else if (code === "request_pending") setError(t("gestore.move.alreadyPending"));
      else if (code === "same_slot") setError(t("gestore.move.sameSlot"));
      else if (code === "start_in_past" || code === "invalid_start") setError(t("form.invalidDate"));
      else if (code === "start_not_aligned") setError(t("form.startNotAligned"));
      else if (code === "outside_hours") setError(t("form.outsideHours"));
      else if (code === "old_slot_note_required") setTried(true);
      else if (code === "booking_not_active") toast(t("gestore.note.notActive"));
      else if (code === "no_player") toast(t("gestore.note.noPlayer"));
      else toast(t("err.generic"));
      if (code === "request_pending" || code === "booking_not_active") void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
  });

  // funzione spenta: nessuna pagina da mostrare
  if (!enabled) return <Navigate to={`/gestore/prenotazioni/${id}`} replace />;
  return (
    <GestoreFrame>
      <BackLink to={`/gestore/prenotazioni/${id}`}>{t("gestore.booking.torna-alla-prenotazione")}</BackLink>
      <section>
        <h1 className={page.title}>{t("gestore.variation.move")}</h1>
        {b && <p className={page.lede}>{t("conflict.header", { code: b.code, field: b.fieldName, when: shortWhen(b.startAt).split(" · ")[0] ?? "" })}</p>}
      </section>
      <form
        className={g.stack}
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || send.isPending) return;
          if (missingOldNote) return setTried(true);
          send.mutate();
        }}
      >
        <FieldBox label={t("gestore.move.day")}>{(fid) => <FieldInput id={fid} type="date" value={dayValue} onChange={(e) => (setDay(e.target.value), touch())} />}</FieldBox>
        <FieldBox label={t("gestore.move.time")} error={error ?? (sameSlot && touched ? t("gestore.move.sameSlot") : when !== "" && !dateOk ? t("form.invalidDate") : undefined)}>
          {(fid) => <FieldInput id={fid} type="time" step={1800} value={timeValue} onChange={(e) => (setTime(e.target.value), touch())} />}
        </FieldBox>
        {options.length > 1 && (
          <FieldBox label={t("gestore.move.field")}>
            {(fid) => (
              <div id={fid} role="radiogroup" aria-label={t("gestore.move.field")} className={g.stack}>
                {options.map((f) => (
                  <ActionButton variant="radio" key={f.id} selected={toField === f.id} disabled={send.isPending} onClick={() => (setFieldId(f.id), touch())}>
                    {f.price90Cents !== b?.priceCents ? `${f.name} · ${euro(f.price90Cents)}` : f.name}
                  </ActionButton>
                ))}
              </div>
            )}
          </FieldBox>
        )}
        <FieldBox label={t("gestore.move.onDecline.label")} info={t(cancelOnDecline ? "gestore.move.formInfoCancel" : "gestore.move.formInfo")}>
          {(fid) => (
            <div id={fid} role="radiogroup" aria-label={t("gestore.move.onDecline.label")} aria-describedby={`${fid}-info`} className={g.stack}>
              <ActionButton variant="radio" selected={cancelOnDecline} disabled={send.isPending} onClick={() => (setOnDecline("cancel"), touch())}>
                {t("gestore.move.onDecline.cancel")}
              </ActionButton>
              <ActionButton variant="radio" selected={!cancelOnDecline} disabled={send.isPending} onClick={() => (setOnDecline("keep"), touch())}>
                {t("gestore.move.onDecline.keep")}
              </ActionButton>
            </div>
          )}
        </FieldBox>
        <FieldBox label={questionLabel} info={t(cancelOnDecline ? "gestore.move.oldSlot.infoCancel" : "gestore.move.oldSlot.info")} error={outcome === "closed" && tried && missingOldNote ? t("gestore.move.oldSlot.noteRequired") : undefined}>
          {(fid) => (
            <div className={g.stack}>
              <div id={fid} role="radiogroup" aria-label={questionLabel} aria-describedby={`${fid}-info`} className={g.stack}>
                {OLD_SLOT_OPTIONS.map((o) => (
                  <ActionButton variant="radio" key={o.value} selected={outcome === o.value} disabled={send.isPending} onClick={() => (setOutcome(outcome === o.value ? null : o.value), touch())}>
                    {t(o.label)}
                  </ActionButton>
                ))}
              </div>
              {(outcome === "busy" || outcome === "closed") && (
                <FieldBox plain label={t(outcome === "closed" ? "gestore.move.oldSlot.reasonLabel" : "gestore.move.oldSlot.busyNoteLabel")} info={outcome === "closed" ? t("gestore.move.oldSlot.noteHelp") : undefined}>
                  {(nid) => (
                    <FieldInput
                      id={nid}
                      type="text"
                      maxLength={300}
                      aria-required={outcome === "closed"}
                      aria-invalid={outcome === "closed" && tried && missingOldNote ? true : undefined}
                      aria-describedby={[outcome === "closed" && `${nid}-info`, outcome === "closed" && tried && missingOldNote && `${fid}-error`].filter(Boolean).join(" ") || undefined}
                      value={oldNote}
                      onChange={(e) => (setOldNote(e.target.value), touch())}
                    />
                  )}
                </FieldBox>
              )}
            </div>
          )}
        </FieldBox>
        <FieldBox label={t("gestore.move.noteLabel")}>{(fid) => <FieldTextarea id={fid} maxLength={300} value={note} onChange={(e) => (setNote(e.target.value), touch())} />}</FieldBox>
        <ActionButton type="submit" disabled={!b || !valid || send.isPending}>
          {t("gestore.move.submit")}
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
      <BackLink to={`/gestore/prenotazioni/${id}`}>{t("gestore.booking.torna-alla-prenotazione")}</BackLink>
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
