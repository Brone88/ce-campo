import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import type { CheckAnswer as CheckAnswerBody, CheckAnswerResponse, GestoreChecksResponse } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { isoToLocal, localToIso } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import type { CopyKey } from "../../copy/it";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";
import { isHalfHourText, resolveFreeInterval, type FreeCode } from "./freeInterval";
import { GK, useStructureData } from "./hooks";

type Check = GestoreChecksResponse["checks"][number];
type Choice = { fieldId: string; name: string };

const choicesIn = (body: unknown): Choice[] | undefined => {
  const r = (body as Partial<CheckAnswerResponse> | null)?.needsField?.choices;
  return r?.map((c) => ({ fieldId: c.fieldId, name: c.name }));
};

/** Chiave della risposta a una verifica: il dialog del dettaglio la legge per bloccarsi durante l'invio. */
export const checkAnswerKey = (id: string) => ["gestore", "check-answer", id] as const;

const REASONS = [
  { value: "external", label: "action.prenotazione-esterna" },
  { value: "other", label: "gestore.check.reasonOther" },
  { value: "closure", label: "action.chiusura" },
] as const;

/** Esito di una risposta: lo comunica CheckAnswer, la schermata che lo ospita decide dove andare e cosa dire. */
export type CheckOutcome = { kind: "applied"; answer: "yes" | "no"; alternative?: { opened: boolean; full: boolean; offered: number } } | { kind: "booked" } | { kind: "stale" } | { kind: "closed"; byPhone: boolean };

/**
 * La verifica mostrata è stata chiusa da altri (telefono, altro dispositivo, orario iniziato)? `shown` è la copia vista aperta.
 * Un «sì» arrivato mentre il dialog è aperto chiude solo se è del telefono: il «sì» dato da qui chiede il campo e resta.
 */
export const closedMeanwhile = (fresh: Check, shown: Check): { byPhone: boolean } | null => {
  const byPhone = fresh.answeredVia === "voice";
  if (fresh.status !== "CHECKING" || new Date(fresh.startAt).getTime() <= Date.now() || (!shown.yesAt && !!fresh.yesAt && byPhone)) return { byPhone };
  return null;
};

/** Il messaggio di una risposta registrata (e non il «sì» con prenotazione): le stringhe dell'altro orario libero stanno qui, una volta sola. */
export const outcomeMessage = (o: Extract<CheckOutcome, { kind: "applied" }>, t: (key: CopyKey) => string): string => {
  if (o.answer === "yes") return t("gestore.yes.disponibilita-registrata");
  const a = o.alternative;
  // `full` false = bookings, busy times or closures cut the proposed interval (opening hours and the clock do not count)
  if (a) return t(a.offered > 0 ? (a.full ? "gestore.check.propose.done.offered" : "gestore.check.propose.done.offeredPartial") : a.opened ? (a.full ? "gestore.check.propose.done.opened" : "gestore.check.propose.done.openedPartial") : "gestore.check.propose.done.nothing");
  return t("gestore.no.calendario-aggiornato");
};

/** Il testo dell'errore di un orario libero rifiutato dal server o trovato dal controllo qui. */
const FREE_ERROR: Record<string, CopyKey> = {
  free_invalid: "gestore.check.propose.err.invalid",
  free_past: "gestore.check.propose.err.past",
  free_not_half_hour: "form.startNotAligned",
  free_overlaps_busy: "gestore.check.propose.err.invalid",
  free_covers_slot: "gestore.check.propose.err.covers",
  free_field_invalid: "gestore.check.propose.err.invalid",
};
const FREE_CODE: Record<FreeCode, CopyKey> = {
  unclear: "gestore.check.propose.err.invalid",
  same: "gestore.check.propose.err.same",
  past: "gestore.check.propose.err.past",
  half_hour: "form.startNotAligned",
  overlaps_busy: "gestore.check.propose.err.invalid",
  covers_slot: "gestore.check.propose.err.covers",
};
const ALL_FIELDS = "all";

/** Se restituisce true il clic è da ignorare (il dialog in diretta nei suoi primi 500 ms): i pulsanti non si disattivano. */
export type AnswerGuard = (e: MouseEvent) => boolean;

/** Un invio senza risposta HTTP (rete) o con un 5xx: l'esito è sconosciuto, un `duplicate` successivo è il recupero. */
const lostResponse = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

/**
 * UC13–UC15: una domanda anonima per slot. «No, occupato» apre l'intervallo occupato e il motivo.
 * «Proponi un altro orario» (Trello #126) apre il passo «Altro orario libero»: l'orario richiesto resta occupato e si indica un altro orario dello stesso giorno (campi attivi dello stesso formato).
 * Non naviga e non mostra l'esito: lo passa a `onOutcome` (il dialog si chiude prima del toast, che altrimenti resterebbe coperto).
 * `question` («Il campo è libero?…») sta solo sopra la domanda iniziale Sì/No: lo scrive il chiamante, che ha il nome dell'agente.
 * Un «sì» con più campi del formato (o una verifica che l'ha già ricevuto) apre il passo «Quale campo è libero?», con il suo titolo e «Indietro» alla domanda iniziale.
 * Un «No» dato dopo il «sì» visto qui lo ritira (senza `ifUnanswered`); su una verifica ancora senza «sì» resta `ifUnanswered`.
 * Una risposta finale già registrata (`duplicate`) non è un successo, salvo il recupero di una risposta persa dello stesso invio.
 * `inline` (dettaglio nel dialog): i toast di errore finirebbero dietro il dialog, quindi l'errore sta sopra il pulsante.
 */
export function CheckAnswer({ check, question, inline, onOutcome, guard }: { check: Check; question: string; inline?: boolean; onOutcome: (o: CheckOutcome) => void; guard?: AnswerGuard }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Choice[] | null>(() => (check.yesAt ? check.candidates.filter((k) => k.wanted && !k.dropped) : null));
  const [step, setStep] = useState<"ask" | "field" | "busy" | "propose">(check.yesAt && choices?.length ? "field" : "ask");
  // il fuoco segue il passo: entrando in «No» va al titolo, con «Annulla» torna su «No, occupato», con «Indietro» su «Sì, libero», entrando nella scelta del campo va al suo titolo (solo al cambio di passo, anche sotto StrictMode)
  const noTitle = useRef<HTMLHeadingElement>(null);
  const noButton = useRef<HTMLButtonElement>(null);
  const yesButton = useRef<HTMLButtonElement>(null);
  const fieldTitle = useRef<HTMLHeadingElement>(null);
  const proposeTitle = useRef<HTMLHeadingElement>(null);
  const proposeButton = useRef<HTMLButtonElement>(null);
  const prevStep = useRef(step);
  useEffect(() => {
    const prev = prevStep.current;
    if (prev === step) return;
    prevStep.current = step;
    if (step === "busy") noTitle.current?.focus();
    else if (step === "propose") proposeTitle.current?.focus();
    else if (step === "field" && prev === "ask") fieldTitle.current?.focus();
    else if (step === "ask" && prev === "propose") (proposeButton.current ?? noButton.current)?.focus();
    else if (step === "ask" && prev === "busy") noButton.current?.focus();
    else if (step === "ask" && prev === "field") yesButton.current?.focus();
  }, [step]);
  const [from, setFrom] = useState(() => isoToLocal(check.startAt));
  const [to, setTo] = useState(() => isoToLocal(check.endAt));
  const [fieldId, setFieldId] = useState<string | null>(null);
  const [reason, setReason] = useState<(typeof REASONS)[number]["value"]>("external");
  // la nota vale con Chiusura e con Altro: la leggono i giocatori che cercano quell'orario («Chiuso · …» o «Non disponibile · …»);
  // con «Prenotazione esterna» non serve, resta scritta se si cambia motivo
  const [note, setNote] = useState("");
  // l'altro orario (Trello #126): campi attivi dello stesso formato, orari e campo scelto («all» = tutti)
  const structure = useStructureData(check.structureId);
  const freeFields = (structure.data?.fields ?? []).filter((f) => f.status === "active" && f.footballType === check.footballType);
  const [freeFrom, setFreeFrom] = useState("");
  const [freeTo, setFreeTo] = useState("");
  const [freeField, setFreeField] = useState<string | null>(null);
  // codice del 422 dell'ultimo invio: vale finché non cambia un valore dell'orario
  const [freeServer, setFreeServer] = useState<string | null>(null);
  const clearFree = () => {
    setFreeFrom("");
    setFreeTo("");
    setFreeField(null);
    setFreeServer(null);
  };
  const freeFieldKey = freeFields.map((f) => f.id).join();
  useEffect(() => {
    if (!structure.data) return;
    if (!freeFields.length) {
      clearFree();
      setStep((s) => (s === "propose" ? "ask" : s));
    } else if (freeField && freeField !== ALL_FIELDS && !freeFields.some((f) => f.id === freeField)) setFreeField(null);
  }, [structure.data, freeFieldKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const withNote = reason === "closure" || reason === "other";
  const invalid = !from || !to || localToIso(from) >= localToIso(to);
  const freeBoth = !!freeFrom && !!freeTo;
  // l'altro orario deve durare almeno quanto lo slot richiesto (la partita)
  const requestedMs = new Date(check.endAt).getTime() - new Date(check.startAt).getTime();
  const freeIssue: { box: "from" | "to"; key: CopyKey } | null = (() => {
    if (!freeBoth) return null;
    if (!isHalfHourText(freeFrom)) return { box: "from", key: "form.startNotAligned" };
    if (!isHalfHourText(freeTo)) return { box: "to", key: "form.startNotAligned" };
    const r = resolveFreeInterval({
      checkStartAt: check.startAt,
      checkEndAt: check.endAt,
      tz: structure.data?.structure.timezone ?? "Europe/Rome",
      from: freeFrom,
      to: freeTo,
    });
    if (!r.ok) return { box: "to", key: FREE_CODE[r.code] };
    return r.end - r.start < requestedMs ? { box: "to", key: "gestore.check.propose.err.short" } : null;
  })();
  const serverKey = freeServer ? (FREE_ERROR[freeServer] ?? "gestore.check.propose.err.invalid") : null;
  const freeErrorOn = (box: "from" | "to") => {
    const key = freeIssue ? (freeIssue.box === box ? freeIssue.key : null) : box === "to" ? serverKey : null;
    return key ? t(key) : undefined;
  };
  const freeBlocked = !freeBoth || !!freeIssue || (freeFields.length > 1 && !freeField);
  const freeSlot = freeBoth && freeFields.length ? { fromTime: freeFrom, toTime: freeTo, fieldIds: freeFields.length > 1 && freeField === ALL_FIELDS ? freeFields.map((f) => f.id) : freeFields.length > 1 ? [freeField!] : [freeFields[0]!.id] } : undefined;
  // un esito in ritardo dopo lo smontaggio non deve né navigare né mostrare messaggi
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // il corpo dell'ultimo invio finito senza risposta valida (null se è andato a buon fine)
  const lost = useRef<string | null>(null);

  // errore: nel dialog sta nel contenuto, altrimenti è un toast
  const fail = (msg: string) => {
    if (alive.current) (inline ? setError : toast)(msg);
  };
  const outcome = (o: CheckOutcome) => {
    void qc.invalidateQueries({ queryKey: ["gestore"] });
    if (alive.current) onOutcome(o);
  };
  // ogni pulsante passa dalla guardia (una sola, qui): un clic ignorato non fa niente
  const act = (fn: () => void) => (e: MouseEvent) => {
    if (!guard?.(e)) fn();
  };
  const errorLine = (cls?: string) => (error ? <p className={cls ? `${form.error} ${cls}` : form.error} role="alert">{error}</p> : null);

  const answer = useMutation({
    mutationKey: checkAnswerKey(check.id),
    onMutate: () => {
      setError(null);
      setFreeServer(null);
    },
    mutationFn: (body: CheckAnswerBody) => api.gestore.answerCheck(check.id, body, newIdempotencyKey()),
    onSuccess: (r, body) => {
      const recovered = lost.current === JSON.stringify(body);
      lost.current = null;
      if (r.needsField) {
        // nothing left to choose among: the yes no longer holds, like a stale answer
        if (!r.needsField.choices.length) return outcome({ kind: "stale" });
        if (alive.current) {
          setChoices(choicesIn(r) ?? null);
          setFieldId(null);
          setStep("field");
        }
        return;
      }
      // the final answer was already recorded: not a new success, unless it is the lost response of this very submit
      if (r.status === "duplicate" && !recovered) return outcome({ kind: "stale" });
      // the booking is the answer: the surfaces show only the toast «Prenotazione effettuata»
      if (r.booked) return outcome({ kind: "booked" });
      outcome({ kind: "applied", answer: body.answer, ...(r.alternative ? { alternative: { opened: r.alternative.opened, full: r.alternative.full, offered: r.alternative.offered } } : {}) });
    },
    onError: (e, body) => {
      lost.current = lostResponse(e) ? JSON.stringify(body) : null;
      const again = e instanceof ApiError && e.status === 409 ? choicesIn(e.body) : undefined;
      if (again?.length) {
        // the chosen field is gone: the choices that are left are asked again
        if (alive.current) {
          setChoices(again);
          setFieldId(null);
          setStep("field");
        }
        fail(t("gestore.checks.fieldTaken"));
        return;
      }
      if (e instanceof ApiError && e.status === 409 && e.code === "slot_booked") {
        // l'intervallo allargato copre una prenotazione: nulla e' stato salvato, il modulo resta aperto coi valori (nel dialog, nella card e in diretta)
        if (alive.current) setError(t("gestore.calendar.in-questo-orario-c-e-una-prenotazione"));
        void qc.invalidateQueries({ queryKey: GK.calendar });
        return;
      }
      if (e instanceof ApiError && e.status === 422 && e.code?.startsWith("free_")) {
        // l'orario libero è stato rifiutato: nulla è stato salvato, il modulo resta aperto coi valori
        if (alive.current) setFreeServer(e.code);
        // il campo scelto potrebbe non essere più libero: la struttura riletta toglie la scelta o riporta alla domanda
        if (e.code === "free_field_invalid") void qc.invalidateQueries({ queryKey: GK.structure(check.structureId) });
        return;
      }
      if (e instanceof ApiError && e.status === 409) return outcome({ kind: "stale" });
      fail(t("gestore.checks.failed"));
      void qc.invalidateQueries({ queryKey: GK.checks });
    },
  });

  // vale anche se il componente si rimonta durante l'invio (dialog ↔ card a 1024px): niente seconda risposta
  const sending = useIsMutating({ mutationKey: checkAnswerKey(check.id) }) > 0 || answer.isPending;

  // il «sì» c'è già (dato da qui o ricevuto prima): il «No» lo ritira, quindi senza `ifUnanswered`
  const yesGiven = !!check.yesAt || choices != null;
  const ask = <p className={g.cardText}>{question}</p>;
  if (check.yesAt && !choices?.length) return (
    <>
      {ask}
      <p className={g.muted}>{t("gestore.checks.stale")}</p>
    </>
  );
  if (step === "field" && choices?.length) {
    return (
      <>
        <h3 ref={fieldTitle} tabIndex={-1} className={g.cardTitle}>{t("gestore.checks.whichField")}</h3>
        <div className={`${g.stack} ${g.actions}`}>
          <div role="radiogroup" className={g.stack}>
            {choices.map((c) => (
              <ActionButton variant="radio" key={c.fieldId} selected={fieldId === c.fieldId} onClick={act(() => setFieldId(c.fieldId))}>
                {c.name}
              </ActionButton>
            ))}
          </div>
          {errorLine()}
          <ActionButton disabled={sending || !fieldId} onClick={act(() => fieldId && answer.mutate({ answer: "yes", fieldId }))}>
            {t("gestore.checks.confirmField")}
          </ActionButton>
          <ActionButton variant="tertiary" disabled={sending} onClick={act(() => { setError(null); setFieldId(null); setStep("ask"); })}>
            {t("gestore.checks.back")}
          </ActionButton>
        </div>
      </>
    );
  }
  if (step === "ask") {
    return (
      <>
        {ask}
        <div className={`${g.pair} ${g.actions}`}>
          {errorLine(g.pairWide)}
          <ActionButton ref={yesButton} disabled={sending} onClick={act(() => { if (choices?.length) { setError(null); setStep("field"); } else answer.mutate({ answer: "yes" }); })}>
            {t("action.si-libero")}
          </ActionButton>
          <ActionButton ref={noButton} variant="secondary" disabled={sending} onClick={act(() => { setError(null); setStep("busy"); })}>
            {t("action.no-occupato")}
          </ActionButton>
          {freeFields.length > 0 && (
            <ActionButton ref={proposeButton} variant="tertiary" className={g.pairWide} disabled={sending} onClick={act(() => { setError(null); setStep("propose"); })}>
              {t("gestore.check.propose.action")}
            </ActionButton>
          )}
        </div>
      </>
    );
  }
  // «Annulla» riporta alla domanda con i valori di partenza: un «No» riaperto non ripropone quelli lasciati a metà
  const cancel = () => {
    setFrom(isoToLocal(check.startAt));
    setTo(isoToLocal(check.endAt));
    setReason("external");
    setNote("");
    setError(null);
    setStep("ask");
  };
  if (step === "propose") {
    const fromErr = freeErrorOn("from");
    const toErr = freeErrorOn("to");
    return (
      <>
        <h3 ref={proposeTitle} tabIndex={-1} className={g.cardTitle}>{t("gestore.check.propose.title")}</h3>
        <p className={g.cardText}>{t("gestore.check.propose.body")}</p>
        <div className={`${g.stack} ${g.actions}`}>
          <div className={g.pair}>
            <FieldBox label={t("gestore.channels.dalle")} info={t("gestore.check.propose.info")} disabled={sending} error={fromErr}>
              {(id) => <FieldInput id={id} type="time" step={1800} aria-invalid={!!fromErr} aria-describedby={fromErr ? `${id}-info ${id}-error` : `${id}-info`} disabled={sending} value={freeFrom} onChange={(e) => (setFreeServer(null), setFreeFrom(e.target.value))} />}
            </FieldBox>
            <FieldBox label={t("gestore.channels.alle")} disabled={sending} error={toErr}>
              {(id) => <FieldInput id={id} type="time" step={1800} aria-invalid={!!toErr} aria-describedby={toErr ? `${id}-error` : undefined} disabled={sending} value={freeTo} onChange={(e) => (setFreeServer(null), setFreeTo(e.target.value))} />}
            </FieldBox>
          </div>
          {freeFields.length > 1 && (
            <FieldBox label={t("gestore.move.field")}>
              {(id) => (
                <div id={id} role="radiogroup" aria-required="true" aria-label={t("gestore.move.field")} className={g.stack}>
                  {freeFields.map((f) => (
                    <ActionButton variant="radio" key={f.id} selected={freeField === f.id} disabled={sending} onClick={act(() => (setFreeServer(null), setFreeField(f.id)))}>
                      {f.name}
                    </ActionButton>
                  ))}
                  <ActionButton variant="radio" selected={freeField === ALL_FIELDS} disabled={sending} onClick={act(() => (setFreeServer(null), setFreeField(ALL_FIELDS)))}>
                    {t("gestore.check.propose.allFields", { n: check.footballType })}
                  </ActionButton>
                </div>
              )}
            </FieldBox>
          )}
          {errorLine()}
          <ActionButton
            disabled={sending || freeBlocked}
            onClick={act(() => {
              if (!freeSlot) return;
              answer.mutate({ answer: "no", busyFrom: check.startAt, busyTo: check.endAt, reason: "other", freeSlot, ifUnbooked: true, ...(yesGiven ? {} : { ifUnanswered: true }) });
            })}
          >
            {t("gestore.check.propose.submit")}
          </ActionButton>
          <ActionButton variant="tertiary" disabled={sending} onClick={act(() => { clearFree(); setError(null); setStep("ask"); })}>
            {t("action.annulla")}
          </ActionButton>
        </div>
      </>
    );
  }
  return (
    <>
      <h3 ref={noTitle} tabIndex={-1} className={g.cardTitle}>{t("gestore.no.intervallo-occupato")}</h3>
      <p className={g.cardText}>{t("gestore.no.body")}</p>
      <div className={`${g.stack} ${g.actions}`}>
        <FieldBox label={t("gestore.channels.dalle")}>
          {(id) => <FieldInput id={id} type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />}
        </FieldBox>
        <FieldBox label={t("gestore.channels.alle")}>
          {(id) => <FieldInput id={id} type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />}
        </FieldBox>
        <div role="radiogroup" className={g.stack}>
          {REASONS.map((r) => (
            <ActionButton variant="radio" key={r.value} selected={reason === r.value} onClick={act(() => setReason(r.value))}>
              {t(r.label)}
            </ActionButton>
          ))}
        </div>
        {withNote && (
          <FieldBox label={t("gestore.closure.noteLabel")} info={t(reason === "other" ? "gestore.check.otherNoteInfo" : "gestore.recurring.reason.info")} disabled={sending}>
            {(id) => <FieldTextarea id={id} maxLength={300} placeholder={t(reason === "other" ? "gestore.check.otherNotePlaceholder" : "gestore.closure.notePlaceholder")} aria-describedby={`${id}-info`} disabled={sending} value={note} onChange={(e) => setNote(e.target.value)} />}
          </FieldBox>
        )}
        {errorLine()}
        <ActionButton
          disabled={sending || invalid}
          onClick={act(() =>
            answer.mutate({ answer: "no", busyFrom: localToIso(from), busyTo: localToIso(to), reason, ...(withNote && note.trim() ? { note: note.trim() } : {}), ...(yesGiven ? {} : { ifUnanswered: true }), ifUnbooked: true }),
          )}
        >
          {t("action.registra-indisponibilita")}
        </ActionButton>
        <ActionButton variant="tertiary" disabled={sending} onClick={act(cancel)}>
          {t("action.annulla")}
        </ActionButton>
      </div>
    </>
  );
}
