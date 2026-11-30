import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { DelegationPreviewResponse, DelegationSpecInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { WEEKDAY_KEYS } from "./Calendar";
import g from "./Gestore.module.css";
import { useAllStructures } from "./hooks";
import { addDays, formatMonthDay, localParts } from "./time";

type Recurring = Extract<DelegationSpecInput, { kind: "recurring" }>;

/** UC33: Campo, Giorni, Orario, Periodo, Eccezioni → «Controlla le occorrenze» → riepilogo → «Conferma ricorrenza». */
export function GestoreRecurring() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const structures = useAllStructures();
  const key = useRef<string | undefined>(undefined);

  const fields = structures.data.flatMap((s) => s.fields.map((f) => ({ ...f, structureName: s.structure.name, tz: s.structure.timezone })));
  const today = localParts(new Date(), fields[0]?.tz ?? "Europe/Rome").date;

  const [fieldId, setFieldId] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([5]);
  const [fromTime, setFromTime] = useState("18:00");
  const [toTime, setToTime] = useState("22:30");
  const [periodFrom, setPeriodFrom] = useState(today);
  const [periodTo, setPeriodTo] = useState(addDays(today, 28));
  const [exceptions, setExceptions] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [summary, setSummary] = useState<DelegationPreviewResponse | null>(null);

  const field = fields.find((f) => f.id === fieldId) ?? fields[0];
  const spec: Recurring | null = field
    ? { kind: "recurring", structureId: field.structureId, fieldId: field.id, weekdays: [...weekdays].sort(), fromTime, toTime, periodFrom, periodTo, ...(exceptions.length ? { exceptions } : {}) }
    : null;
  const valid = !!spec && weekdays.length > 0 && fromTime < toTime && periodFrom <= periodTo;

  const check = useMutation({
    mutationFn: () => api.gestore.previewDelegation(spec!),
    onSuccess: setSummary,
    onError: () => toast(t("err.generic")),
  });
  const confirm = useMutation({
    mutationFn: () => {
      key.current ??= newIdempotencyKey();
      return api.gestore.createDelegation(spec!, key.current);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      toast(t("delegation.single.delega-attiva"));
      navigate("/gestore/calendario");
    },
    onError: (e) => {
      key.current = undefined;
      toast(errorCode(e) === "nothing_to_delegate" ? t("gestore.delegation.failed") : t("err.generic"));
    },
  });

  const toggleDay = (d: number) => setWeekdays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]));
  const addException = () => {
    if (draft && !exceptions.includes(draft)) setExceptions([...exceptions, draft].sort());
    setDraft("");
  };
  const days = summary ? new Set(summary.slots.map((s) => localParts(s.startAt, field?.tz ?? "Europe/Rome").date)).size : 0;

  if (summary) {
    return (
      <GestoreFrame>
        <h1 className={page.title}>{t("delegation.recurring.riepilogo-ricorrenza")}</h1>
        <div className={g.stack}>
          <div className={g.stat}>
            <span className={g.statNumber}>{summary.included + summary.excluded}</span>
            <span>
              {t("delegation.recurring.slot-nel-perimetro")}
              <span className={g.muted}>{` · ${t("delegation.perimeter", { n: days })}`}</span>
            </span>
          </div>
          <div className={g.stat}>
            <span className={g.statNumber}>{summary.included}</span>
            <span>
              {t("delegation.recurring.slot-liberi-delegabili")}
              <span className={g.muted}>{` · ${t("delegation.recurring.saranno-affidati-a-agentname")}`}</span>
            </span>
          </div>
          <div className={g.stat}>
            <span className={g.statNumber}>{summary.excluded}</span>
            <span>
              {t("delegation.recurring.gia-occupati")}
              <span className={g.muted}>{` · ${t("delegation.recurring.esclusi-nessuna-modifica")}`}</span>
            </span>
          </div>
          <InfoNote>{t("delegation.recurring.le-modifiche-successive-riguarderann")}</InfoNote>
          <ActionButton disabled={confirm.isPending || summary.included === 0} onClick={() => confirm.mutate()}>
            {t("action.conferma-ricorrenza")}
          </ActionButton>
          <ActionButton variant="secondary" onClick={() => setSummary(null)}>
            {t("action.modifica-eccezioni")}
          </ActionButton>
        </div>
      </GestoreFrame>
    );
  }

  return (
    <GestoreFrame>
      <BackLink to="/gestore/calendario">{t("gestore.calendar.torna-al-calendario")}</BackLink>
      <h1 className={page.title}>{t("delegation.recurring.affida-una-ricorrenza")}</h1>
      <form
        className={g.stack}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) check.mutate();
        }}
      >
        <FieldBox label={t("delegation.recurring.campo")}>
          {(id) => (
            <FieldSelect id={id} value={field?.id ?? ""} onChange={(e) => setFieldId(e.target.value)}>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {structures.data.length > 1 ? `${f.structureName} · ${f.name}` : f.name}
                </option>
              ))}
            </FieldSelect>
          )}
        </FieldBox>

        <FieldBox label={t("delegation.recurring.giorni")} value={
          <span className={g.chips} role="group" aria-label={t("delegation.recurring.giorni")}>
            {WEEKDAY_KEYS.map((k, i) => (
              <button key={k} type="button" className={g.chip} aria-pressed={weekdays.includes(i + 1)} onClick={() => toggleDay(i + 1)}>
                {t(k)}
              </button>
            ))}
          </span>
        } />

        <div className={g.pair}>
          <FieldBox label={`${t("delegation.recurring.orario")} · ${t("gestore.channels.dalle")}`}>
            {(id) => <FieldInput id={id} type="time" value={fromTime} onChange={(e) => setFromTime(e.target.value)} />}
          </FieldBox>
          <FieldBox label={`${t("delegation.recurring.orario")} · ${t("gestore.channels.alle")}`}>
            {(id) => <FieldInput id={id} type="time" value={toTime} onChange={(e) => setToTime(e.target.value)} />}
          </FieldBox>
        </div>

        <div className={g.pair}>
          <FieldBox label={`${t("delegation.recurring.periodo")} · ${t("delegation.from")}`}>
            {(id) => <FieldInput id={id} type="date" value={periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} />}
          </FieldBox>
          <FieldBox label={`${t("delegation.recurring.periodo")} · ${t("delegation.to")}`}>
            {(id) => <FieldInput id={id} type="date" value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} />}
          </FieldBox>
        </div>

        <FieldBox label={t("delegation.recurring.eccezioni")}>
          {(id) => <FieldInput id={id} type="date" value={draft} onChange={(e) => setDraft(e.target.value)} />}
        </FieldBox>
        <ActionButton variant="tertiary" disabled={!draft} onClick={addException}>
          {t("delegation.addException")}
        </ActionButton>
        {exceptions.length > 0 && (
          <ul className={g.stack}>
            {exceptions.map((d) => (
              <li key={d} className={g.inline}>
                <span className={g.badge}>{t("delegation.excludeDate", { when: formatMonthDay(d) })}</span>
                <button type="button" className={g.link} onClick={() => setExceptions(exceptions.filter((x) => x !== d))}>
                  {t("delegation.removeException")}
                </button>
              </li>
            ))}
          </ul>
        )}

        <InfoNote>{t("delegation.recurring.il-riepilogo-prima-del-salvataggio-d")}</InfoNote>
        <ActionButton type="submit" disabled={!valid || check.isPending}>
          {t("action.controlla-le-occorrenze")}
        </ActionButton>
      </form>
    </GestoreFrame>
  );
}
