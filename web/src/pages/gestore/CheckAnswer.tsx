import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CheckAnswer as CheckAnswerBody, GestoreChecksResponse } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { isoToLocal, localToIso } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

type Check = GestoreChecksResponse["checks"][number];

const REASONS = [
  { value: "external", label: "action.prenotazione-esterna" },
  { value: "maintenance", label: "action.manutenzione" },
  { value: "closure", label: "action.chiusura" },
] as const;

/**
 * UC13–UC15: una domanda anonima per slot. «No, occupato» apre l'intervallo occupato e il motivo.
 * Dopo la risposta torna alle notifiche, prima di invalidare: la verifica chiusa non lampeggia come «già chiusa».
 */
export function CheckAnswer({ check }: { check: Check }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(() => isoToLocal(check.startAt));
  const [to, setTo] = useState(() => isoToLocal(check.endAt));
  const [reason, setReason] = useState<(typeof REASONS)[number]["value"]>("external");
  const invalid = !from || !to || localToIso(from) >= localToIso(to);

  const answer = useMutation({
    mutationFn: (body: CheckAnswerBody) => {
      key.current ??= newIdempotencyKey();
      return api.gestore.answerCheck(check.id, body, key.current);
    },
    onSuccess: (_r, body) => {
      navigate("/gestore/notifiche", { replace: true });
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      toast(body.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
    },
    onError: (e) => {
      key.current = undefined;
      toast(e instanceof ApiError && e.status === 409 ? t("gestore.checks.stale") : t("gestore.checks.failed"));
      void qc.invalidateQueries({ queryKey: GK.checks });
    },
  });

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
