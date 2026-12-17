import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { StructureNoticeView } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { CheckField } from "../../components/CheckField/CheckField";
import { FieldBox, FieldInput, FieldSelect, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { dayOf, isoToLocal, localToIso, periodOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { StructurePicker } from "./Account";
import g from "./Gestore.module.css";
import { GK, useActiveStructure, useStructureData } from "./hooks";

function useNotices(structureId: string | undefined) {
  return useQuery({ queryKey: GK.notices(structureId), queryFn: () => api.gestore.notices(structureId), enabled: !!structureId });
}

/** Avvisi attivi della struttura selezionata: li vede chi cerca un campo e chi ha già prenotato, finché non si rimuovono. */
export function GestoreNotices() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const { active } = useActiveStructure();
  const q = useNotices(active?.id);
  const [removing, setRemoving] = useState<StructureNoticeView | null>(null);
  const notices = q.data?.notices ?? [];
  const targetOf = (n: StructureNoticeView) => n.fieldName ?? t("gestore.notice.wholeStructure");

  const remove = useMutation({
    mutationFn: (id: string) => api.gestore.removeNotice(id),
    onSuccess: () => {
      toast(t("gestore.notice.removed"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      setRemoving(null);
    },
    onError: () => toast(t("err.generic")),
  });

  return (
    <GestoreFrame width="wide">
      <BackLink to="/gestore/account">{t("account.back")}</BackLink>
      <section>
        <h1 className={page.title}>{t("gestore.notice.title")}</h1>
        <p className={page.lede}>{t("gestore.notice.lede")}</p>
      </section>
      <div className={`${g.stack} ${g.cols}`}>
        <StructurePicker />
        <ActionButton disabled={!active} to="/gestore/account/avvisi/nuovo">
          {t("gestore.notice.add")}
        </ActionButton>
        <div className={`${g.stack} ${g.colsGrid}`}>
          {notices.map((n) => (
            <Row
              key={n.id}
              icon={n.fieldId ? "calendar" : "building"}
              title={n.text}
              subtitle={n.startsAt && n.endsAt ? t("gestore.notice.metaPeriod", { target: targetOf(n), period: periodOf(n.startsAt, n.endsAt) }) : t("gestore.notice.meta", { target: targetOf(n), day: dayOf(n.createdAt) })}
              controls={
                <ActionButton variant="tertiary" size="xs" onClick={() => setRemoving(n)}>
                  {t("gestore.notice.remove")}
                </ActionButton>
              }
            />
          ))}
        </div>
        {q.isSuccess && notices.length === 0 && <InfoNote>{t("gestore.notice.empty")}</InfoNote>}
      </div>
      {removing && (
        <Dialog
          open
          title={t("gestore.notice.removeTitle")}
          onClose={() => setRemoving(null)}
          locked={remove.isPending}
          actions={
            <>
              <ActionButton disabled={remove.isPending} onClick={() => remove.mutate(removing.id)}>
                {t("gestore.notice.removeConfirm")}
              </ActionButton>
              <ActionButton variant="tertiary" disabled={remove.isPending} onClick={() => setRemoving(null)}>
                {t("gestore.structure.annulla")}
              </ActionButton>
            </>
          }
        >
          <p>{t("gestore.notice.removeBody", { target: targetOf(removing), text: removing.text })}</p>
        </Dialog>
      )}
    </GestoreFrame>
  );
}

const WHOLE = "";

/** Ora attuale arrotondata alla prossima mezz'ora, come valore di datetime-local. */
function nextHalfHour(): string {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
  return isoToLocal(d.toISOString());
}

/** «Nuovo avviso»: un problema in corso sulla struttura o su un campo, visibile finché non si rimuove. */
export function GestoreNoticeForm() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { active } = useActiveStructure();
  const structure = useStructureData(active?.id);
  const notices = useNotices(active?.id);
  const [fieldId, setFieldId] = useState(WHOLE);
  const [text, setText] = useState("");
  const [period, setPeriod] = useState(false);
  const [from, setFrom] = useState(nextHalfHour);
  const [to, setTo] = useState("");
  // la fine già passata si segnala subito, anche se il tempo scorre con il form aperto
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!period || !to) return;
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [period, to]);
  // una chiave per tentativo, riusata nei retry: un doppio tocco non pubblica due avvisi
  const key = useRef(newIdempotencyKey());
  const fields = structure.data?.fields ?? [];
  const days = notices.data?.alertDays ?? 0;
  // the sentence depends on the setting: wait for it instead of popping in after the default 0
  const settled = notices.isSuccess || notices.isError;

  const publish = useMutation({
    mutationFn: () => api.gestore.addNotice({ text: text.trim(), fieldId: fieldId || null, startsAt: period ? localToIso(from) : null, endsAt: period ? localToIso(to) : null }, key.current, active?.id),
    onSuccess: () => {
      toast(t("gestore.notice.published"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      navigate("/gestore/account/avvisi", { replace: true });
    },
    onError: (e) => {
      const code = errorCode(e);
      toast(code === "field_not_found" ? t("gestore.notice.fieldGone") : code === "invalid_interval" ? t("gestore.notice.periodOrder") : code === "interval_past" ? t("gestore.notice.periodPast") : t("err.generic"));
    },
  });
  const change = () => (key.current = newIdempotencyKey());
  const endMs = period && to ? new Date(to).getTime() : NaN;
  const periodError = !period || !to ? undefined : from && endMs <= new Date(from).getTime() ? t("gestore.notice.periodOrder") : endMs <= now ? t("gestore.notice.periodPast") : undefined;
  const valid = text.trim().length >= 3 && (!period || (!!from && !!to && !periodError));
  const infoParts = !period
    ? [t("gestore.notice.info"), days > 1 ? t("gestore.notice.infoNotify", { n: days }) : days === 1 ? t("gestore.notice.infoNotifyOne") : ""]
    : [t("gestore.notice.infoPeriod"), days > 0 ? t("gestore.notice.infoNotifyPeriod") : ""];

  return (
    <GestoreFrame width="wide">
      <section>
        <h1 className={page.title}>{t("gestore.notice.formTitle")}</h1>
        {active && <p className={page.lede}>{active.name}</p>}
      </section>
      <form
        className={`${g.stack} ${g.cols}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !publish.isPending) publish.mutate();
        }}
      >
        <FieldBox label={t("gestore.notice.targetLabel")}>
          {(id) => (
            <FieldSelect id={id} value={fieldId} onChange={(e) => (setFieldId(e.target.value), change())}>
              <option value={WHOLE}>{t("gestore.notice.wholeStructure")}</option>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {t("gestore.fields.option", { name: f.name, n: f.footballType })}
                </option>
              ))}
            </FieldSelect>
          )}
        </FieldBox>
        <FieldBox label={t("gestore.notice.textLabel")}>
          {(id) => <FieldTextarea id={id} maxLength={300} aria-required value={text} onChange={(e) => (setText(e.target.value), change())} placeholder={t("gestore.notice.placeholder")} />}
        </FieldBox>
        <CheckField checked={period} onChange={(v) => (setPeriod(v), change())} label={t("gestore.notice.periodCheck")} hint={t("gestore.notice.periodInfo")} />
        {period && (
          <div className={`${g.stack} ${g.colsGrid}`}>
            <FieldBox label={t("gestore.notice.periodFrom")}>
              {(id) => <FieldInput id={id} type="datetime-local" aria-required value={from} onChange={(e) => (setFrom(e.target.value), change())} />}
            </FieldBox>
            <FieldBox label={t("gestore.notice.periodTo")} error={periodError}>
              {(id) => <FieldInput id={id} type="datetime-local" aria-required min={from || undefined} value={to} onChange={(e) => (setTo(e.target.value), setNow(Date.now()), change())} />}
            </FieldBox>
          </div>
        )}
        {settled && <InfoNote>{infoParts.filter(Boolean).join(" ")}</InfoNote>}
        <ActionButton type="submit" disabled={!active || !valid || publish.isPending}>
          {t("gestore.notice.submit")}
        </ActionButton>
      </form>
    </GestoreFrame>
  );
}
