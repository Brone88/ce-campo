import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import type { CheckAnswer as CheckAnswerBody, CheckAnswerResponse, GestoreChecksResponse } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { isoToLocal, localToIso } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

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
export type CheckOutcome = { kind: "applied"; answer: "yes" | "no" } | { kind: "booked" } | { kind: "stale" } | { kind: "closed"; byPhone: boolean };

/**
 * La verifica mostrata è stata chiusa da altri (telefono, altro dispositivo, orario iniziato)? `shown` è la copia vista aperta.
 * Un «sì» arrivato mentre il dialog è aperto chiude solo se è del telefono: il «sì» dato da qui chiede il campo e resta.
 */
export const closedMeanwhile = (fresh: Check, shown: Check): { byPhone: boolean } | null => {
  const byPhone = fresh.answeredVia === "voice";
  if (fresh.status !== "CHECKING" || new Date(fresh.startAt).getTime() <= Date.now() || (!shown.yesAt && !!fresh.yesAt && byPhone)) return { byPhone };
  return null;
};

/** Se restituisce true il clic è da ignorare (il dialog in diretta nei suoi primi 500 ms): i pulsanti non si disattivano. */
export type AnswerGuard = (e: MouseEvent) => boolean;

/** Un invio senza risposta HTTP (rete) o con un 5xx: l'esito è sconosciuto, un `duplicate` successivo è il recupero. */
const lostResponse = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

/**
 * UC13–UC15: una domanda anonima per slot. «No, occupato» apre l'intervallo occupato e il motivo.
 * Non naviga e non mostra l'esito: lo passa a `onOutcome` (il dialog si chiude prima del toast, che altrimenti resterebbe coperto).
 * `question` («Il campo è libero?…») sta sopra la domanda e la scelta del campo, non più nel passo «No», dove non c'entra: lo scrive il chiamante, che ha il nome dell'agente.
 * Un «sì» con più campi del formato (o una verifica che l'ha già ricevuto) chiede quale campo è libero.
 * Una risposta finale già registrata (`duplicate`) non è un successo, salvo il recupero di una risposta persa dello stesso invio.
 * `inline` (dettaglio nel dialog): i toast di errore finirebbero dietro il dialog, quindi l'errore sta sopra il pulsante.
 */
export function CheckAnswer({ check, question, inline, onOutcome, guard }: { check: Check; question: string; inline?: boolean; onOutcome: (o: CheckOutcome) => void; guard?: AnswerGuard }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // il fuoco segue il passo: entrando in «No» va al titolo, con «Annulla» torna su «No, occupato» (solo al cambio di passo, anche sotto StrictMode)
  const noTitle = useRef<HTMLHeadingElement>(null);
  const noButton = useRef<HTMLButtonElement>(null);
  const prevBusy = useRef(busy);
  useEffect(() => {
    if (prevBusy.current === busy) return;
    prevBusy.current = busy;
    (busy ? noTitle : noButton).current?.focus();
  }, [busy]);
  const [from, setFrom] = useState(() => isoToLocal(check.startAt));
  const [to, setTo] = useState(() => isoToLocal(check.endAt));
  const [choices, setChoices] = useState<Choice[] | null>(() => (check.yesAt ? check.candidates.filter((k) => k.wanted && !k.dropped) : null));
  const [fieldId, setFieldId] = useState<string | null>(null);
  const [reason, setReason] = useState<(typeof REASONS)[number]["value"]>("external");
  // la nota vale con Chiusura e con Altro: la leggono i giocatori che cercano quell'orario («Chiuso · …» o «Non disponibile · …»);
  // con «Prenotazione esterna» non serve, resta scritta se si cambia motivo
  const [note, setNote] = useState("");
  const withNote = reason === "closure" || reason === "other";
  const invalid = !from || !to || localToIso(from) >= localToIso(to);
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
    onMutate: () => setError(null),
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
        }
        return;
      }
      // the final answer was already recorded: not a new success, unless it is the lost response of this very submit
      if (r.status === "duplicate" && !recovered) return outcome({ kind: "stale" });
      // the booking is the answer: the surfaces show only the toast «Prenotazione effettuata»
      if (r.booked) return outcome({ kind: "booked" });
      outcome({ kind: "applied", answer: body.answer });
    },
    onError: (e, body) => {
      lost.current = lostResponse(e) ? JSON.stringify(body) : null;
      const again = e instanceof ApiError && e.status === 409 ? choicesIn(e.body) : undefined;
      if (again?.length) {
        // the chosen field is gone: the choices that are left are asked again
        if (alive.current) {
          setChoices(again);
          setFieldId(null);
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
      if (e instanceof ApiError && e.status === 409) return outcome({ kind: "stale" });
      fail(t("gestore.checks.failed"));
      void qc.invalidateQueries({ queryKey: GK.checks });
    },
  });

  // vale anche se il componente si rimonta durante l'invio (dialog ↔ card a 1024px): niente seconda risposta
  const sending = useIsMutating({ mutationKey: checkAnswerKey(check.id) }) > 0 || answer.isPending;

  const ask = <p className={g.cardText}>{question}</p>;
  if (check.yesAt && !choices?.length) return (
    <>
      {ask}
      <p className={g.muted}>{t("gestore.checks.stale")}</p>
    </>
  );
  if (choices?.length) {
    return (
      <>
        {ask}
        <div className={`${g.stack} ${g.actions}`}>
          <p className={g.cardTitle}>{t("gestore.checks.whichField")}</p>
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
        </div>
      </>
    );
  }
  if (!busy) {
    return (
      <>
        {ask}
        <div className={`${g.pair} ${g.actions}`}>
          {errorLine(g.pairWide)}
          <ActionButton disabled={sending} onClick={act(() => answer.mutate({ answer: "yes" }))}>
            {t("action.si-libero")}
          </ActionButton>
          <ActionButton ref={noButton} variant="secondary" disabled={sending} onClick={act(() => { setError(null); setBusy(true); })}>
            {t("action.no-occupato")}
          </ActionButton>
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
    setBusy(false);
  };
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
            answer.mutate({ answer: "no", busyFrom: localToIso(from), busyTo: localToIso(to), reason, ...(withNote && note.trim() ? { note: note.trim() } : {}), ifUnanswered: true, ifUnbooked: true }),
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
