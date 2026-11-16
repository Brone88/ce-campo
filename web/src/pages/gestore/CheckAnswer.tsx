import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CheckAnswer as CheckAnswerBody, CheckAnswerResponse, GestoreChecksResponse } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { isoToLocal, localToIso } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

type Check = GestoreChecksResponse["checks"][number];
type Choice = { fieldId: string; name: string };

const choicesIn = (body: unknown): Choice[] | undefined => {
  const r = (body as Partial<CheckAnswerResponse> | null)?.needsField?.choices;
  return r?.map((c) => ({ fieldId: c.fieldId, name: c.name }));
};

const REASONS = [
  { value: "external", label: "action.prenotazione-esterna" },
  { value: "maintenance", label: "action.manutenzione" },
  { value: "closure", label: "action.chiusura" },
] as const;

/**
 * UC13–UC15: una domanda anonima per slot. «No, occupato» apre l'intervallo occupato e il motivo.
 * Dopo la risposta torna alle notifiche, prima di invalidare: la verifica chiusa non lampeggia come «già chiusa».
 * Un «sì» con più campi del formato (o una verifica che l'ha già ricevuto) chiede quale campo è libero.
 */
export function CheckAnswer({ check }: { check: Check }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(() => isoToLocal(check.startAt));
  const [to, setTo] = useState(() => isoToLocal(check.endAt));
  const [choices, setChoices] = useState<Choice[] | null>(() => (check.yesAt ? check.candidates.filter((k) => k.wanted && !k.dropped) : null));
  const [fieldId, setFieldId] = useState<string | null>(null);
  const [reason, setReason] = useState<(typeof REASONS)[number]["value"]>("external");
  const invalid = !from || !to || localToIso(from) >= localToIso(to);

  const answer = useMutation({
    mutationFn: (body: CheckAnswerBody) => api.gestore.answerCheck(check.id, body, newIdempotencyKey()),
    onSuccess: (r, body) => {
      if (r.needsField) {
        // nothing left to choose among: the yes no longer holds, like a stale answer
        if (!r.needsField.choices.length) {
          toast(t("gestore.checks.stale"));
          void qc.invalidateQueries({ queryKey: GK.checks });
          return;
        }
        setChoices(choicesIn(r) ?? null);
        setFieldId(null);
        return;
      }
      if (r.booked) {
        // the booking is the answer: its card already says «Prenotazione effettuata» and offers «Segnala variazione»;
        // the check leaves the pending list, so staying here would show «stale»
        navigate(`/gestore/calendario?prenotazione=${r.booked.bookingId}`, { replace: true });
        void qc.invalidateQueries({ queryKey: ["gestore"] });
        return;
      }
      navigate("/gestore/notifiche", { replace: true });
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      toast(body.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
    },
    onError: (e) => {
      const again = e instanceof ApiError && e.status === 409 ? choicesIn(e.body) : undefined;
      if (again?.length) {
        // the chosen field is gone: the choices that are left are asked again
        setChoices(again);
        setFieldId(null);
        toast(t("gestore.checks.fieldTaken"));
        return;
      }
      toast(e instanceof ApiError && e.status === 409 ? t("gestore.checks.stale") : t("gestore.checks.failed"));
      void qc.invalidateQueries({ queryKey: GK.checks });
    },
  });

  if (check.yesAt && !choices?.length) return <p className={g.muted}>{t("gestore.checks.stale")}</p>;
  if (choices?.length) {
    return (
      <div className={`${g.stack} ${g.actions}`}>
        <p className={g.cardTitle}>{t("gestore.checks.whichField")}</p>
        <div role="radiogroup" className={g.stack}>
          {choices.map((c) => (
            <ActionButton key={c.fieldId} variant="radio" selected={fieldId === c.fieldId} onClick={() => setFieldId(c.fieldId)}>
              {c.name}
            </ActionButton>
          ))}
        </div>
        <ActionButton disabled={answer.isPending || !fieldId} onClick={() => fieldId && answer.mutate({ answer: "yes", fieldId })}>
          {t("gestore.checks.confirmField")}
        </ActionButton>
      </div>
    );
  }
  if (!busy) {
    return (
      <div className={`${g.pair} ${g.actions}`}>
        <ActionButton disabled={answer.isPending} onClick={() => answer.mutate({ answer: "yes" })}>
          {t("action.si-libero")}
        </ActionButton>
        <ActionButton variant="secondary" disabled={answer.isPending} onClick={() => setBusy(true)}>
          {t("action.no-occupato")}
        </ActionButton>
      </div>
    );
  }
  return (
    <div className={`${g.stack} ${g.actions}`}>
      <p className={g.cardTitle}>{t("gestore.no.intervallo-occupato")}</p>
      <FieldBox label={t("gestore.channels.dalle")}>
        {(id) => <FieldInput id={id} type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />}
      </FieldBox>
      <FieldBox label={t("gestore.channels.alle")}>
        {(id) => <FieldInput id={id} type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />}
      </FieldBox>
      <div role="radiogroup" className={g.stack}>
        {REASONS.map((r) => (
          <ActionButton key={r.value} variant="radio" selected={reason === r.value} onClick={() => setReason(r.value)}>
            {t(r.label)}
          </ActionButton>
        ))}
      </div>
      <ActionButton disabled={answer.isPending || invalid} onClick={() => answer.mutate({ answer: "no", busyFrom: localToIso(from), busyTo: localToIso(to), reason })}>
        {t("action.registra-indisponibilita")}
      </ActionButton>
      <ActionButton variant="secondary" disabled={answer.isPending} onClick={() => setBusy(false)}>
        {t("action.annulla")}
      </ActionButton>
    </div>
  );
}
