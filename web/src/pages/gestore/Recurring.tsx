import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { DelegationPreviewResponse, DelegationSpecInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { useFormatDuration } from "./duration";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import { WEEKDAY_KEYS } from "./Calendar";
import { dayCount } from "./Closure";
import g from "./Gestore.module.css";
import { useAllStructures } from "./hooks";
import { addDays, formatLongDay, formatMonthDay, localParts } from "./time";

type Recurring = Extract<DelegationSpecInput, { kind: "recurring" }>;
type EventsSpec = Parameters<typeof api.gestore.previewRecurringEvents>[0];
type EventsPreview = Awaited<ReturnType<typeof api.gestore.previewRecurringEvents>>;
type Kind = "open" | "busy" | "closed";

const MAX_BOOKINGS = 5;
/** Gli orari della ricorrenza vanno alla mezz'ora (le celle del calendario sono da 30 minuti). */
const isHalfHour = (hm: string) => /^\d{2}:[03]0$/.test(hm);
const withHash = (code: string) => (code.startsWith("#") ? code : `#${code}`);
const SKIP_KEYS = [
  ["exception", "gestore.recurring.skip.exception"],
  ["past", "gestore.recurring.skip.past"],
  ["taken", "gestore.recurring.skip.taken"],
  ["held", "gestore.recurring.skip.held"],
  ["booked", "gestore.recurring.skip.booked"],
] as const;

/** UC33: Campo, Giorni, Orario, Periodo, Eccezioni → «Controlla le occorrenze» → riepilogo → «Conferma ricorrenza». */
export function GestoreRecurring() {
  const t = useCopy();
  const formatDuration = useFormatDuration();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const structures = useAllStructures();
  const key = useRef<string | undefined>(undefined);
  const keySig = useRef<string | undefined>(undefined);

  const fields = structures.data.flatMap((s) => s.fields.map((f) => ({ ...f, structureName: s.structure.name, tz: s.structure.timezone })));
  const today = localParts(new Date(), fields[0]?.tz ?? "Europe/Rome").date;
  const fieldOption = (f: { name: string; footballType: number }) => t("gestore.fields.option", { name: f.name, n: f.footballType });

  const [fieldId, setFieldId] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([5]);
  const [fromTime, setFromTime] = useState("18:00");
  const [toTime, setToTime] = useState("22:30");
  const [periodFrom, setPeriodFrom] = useState(today);
  const [periodTo, setPeriodTo] = useState(addDays(today, 28));
  const [exceptions, setExceptions] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [summary, setSummary] = useState<DelegationPreviewResponse | null>(null);
  const [kind, setKind] = useState<Kind>("open");
  const [busyNote, setBusyNote] = useState("");
  const [reason, setReason] = useState("");
  const [scope, setScope] = useState<"field" | "structure">("field");
  const [evSummary, setEvSummary] = useState<EventsPreview | null>(null);
  const [onBookings, setOnBookings] = useState<"skip" | "cancel">("skip");
  const [changed, setChanged] = useState(false);

  const field = fields.find((f) => f.id === fieldId) ?? fields[0];
  const spec: Recurring | null = field
    ? { kind: "recurring", structureId: field.structureId, fieldId: field.id, weekdays: [...weekdays].sort(), fromTime, toTime, periodFrom, periodTo, ...(exceptions.length ? { exceptions } : {}) }
    : null;
  const activeFields = field ? structures.data.find((x) => x.structure.id === field.structureId)?.fields.filter((f) => f.status === "active").length ?? 0 : 0;
  const scopeChoice = kind === "closed" && activeFields > 1;
  const effScope = scopeChoice ? scope : "field";
  const evSpec: EventsSpec | null =
    field && kind !== "open"
      ? {
          kind,
          structureId: field.structureId,
          fieldId: field.id,
          ...(kind === "closed" && effScope === "structure" ? { scope: "structure" as const } : {}),
          weekdays: [...weekdays].sort(),
          fromTime,
          toTime,
          periodFrom,
          periodTo,
          ...(exceptions.length ? { exceptions } : {}),
          ...(kind === "busy" ? (busyNote.trim() ? { note: busyNote.trim() } : {}) : reason.trim() ? { note: reason.trim() } : {}),
        }
      : null;
  // il server accetta al massimo 400 giorni: si dice subito, sul campo «Al» (giorni contati dalle date)
  const tooLong = periodFrom <= periodTo && dayCount(periodFrom, periodTo) > 400;
  const [serverTooLong, setServerTooLong] = useState(false);
  const [serverNotHalf, setServerNotHalf] = useState(false);
  const timeError = !isHalfHour(fromTime) || !isHalfHour(toTime) || serverNotHalf;
  const periodError = tooLong || serverTooLong;
  const valid = !!(kind === "open" ? spec : evSpec) && weekdays.length > 0 && fromTime < (toTime === "00:00" ? "24:00" : toTime) && periodFrom <= periodTo && !tooLong && !timeError;

  const check = useMutation({
    mutationFn: () => api.gestore.previewDelegation(spec!),
    onSuccess: setSummary,
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "period_too_long") setServerTooLong(true);
      else if (code === "not_half_hour") setServerNotHalf(true);
      else toast(t(code === "nothing_to_open" ? "gestore.open.none" : "err.generic"));
    },
  });
  const checkEvents = useMutation({
    mutationFn: () => api.gestore.previewRecurringEvents(evSpec!),
    onSuccess: setEvSummary,
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "period_too_long") setServerTooLong(true);
      else if (code === "not_half_hour") setServerNotHalf(true);
      else toast(t(code === "nothing_to_set" ? "gestore.recurring.none" : "err.generic"));
    },
  });
  const confirmEvents = useMutation({
    mutationFn: () => {
      const cancel = onBookings === "cancel" && !!evSummary?.previewToken;
      const body = { ...evSpec!, ...(cancel ? { overwrite: true, previewToken: evSummary!.previewToken } : {}) };
      // la stessa richiesta riprova con la stessa chiave (un timeout di rete riproduce la serie salvata); una richiesta diversa ne ha una nuova
      const sig = JSON.stringify(body);
      if (!key.current || keySig.current !== sig) key.current = newIdempotencyKey();
      keySig.current = sig;
      return api.gestore.createRecurringEvents(body, key.current);
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      const n = r.cancelledBookingIds.length;
      toast(t(n === 0 ? "gestore.recurring.done" : n === 1 ? "gestore.recurring.doneCancelledOne" : "gestore.recurring.doneCancelled", { n }));
      navigate("/gestore/calendario");
    },
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : undefined;
      // un rifiuto del server (4xx) chiude quella richiesta; un errore di rete o un 5xx si può riprovare con la stessa chiave
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) key.current = undefined;
      if (e instanceof ApiError && e.status === 409 && (code === "preview_changed" || code === "preview_required")) {
        // le prenotazioni non sono più quelle mostrate: nulla è stato scritto, si rilegge l'anteprima
        setChanged(true);
        checkEvents.mutate();
      } else if (code === "nothing_to_set") toast(t("gestore.recurring.none"));
      else if (code === "period_too_long") toast(t("gestore.recurring.periodTooLong"));
      else if (code === "not_half_hour") toast(t("form.startNotAligned"));
      else toast(t("err.generic"));
    },
  });
  const confirm = useMutation({
    mutationFn: () => {
      key.current ??= newIdempotencyKey();
      return api.gestore.createDelegation(spec!, key.current);
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      toast(t("gestore.open.done"));
      navigate("/gestore/calendario");
    },
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : undefined;
      // una chiave riusata con un'altra richiesta, o ogni altro rifiuto: la prossima conferma è una richiesta nuova
      key.current = undefined;
      if (code === "nothing_to_open") toast(t("gestore.open.none"));
      else if (code === "period_too_long") toast(t("gestore.recurring.periodTooLong"));
      else if (code === "not_half_hour") toast(t("form.startNotAligned"));
      else toast(t("err.generic"));
    },
  });

  const toggleDay = (d: number) => setWeekdays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]));
  const addException = () => {
    if (draft && !exceptions.includes(draft)) setExceptions([...exceptions, draft].sort());
    setDraft("");
  };
  const days = summary ? new Set(summary.slots.map((s) => localParts(s.startAt, field?.tz ?? "Europe/Rome").date)).size : 0;

  if (evSummary && kind !== "open") {
    const bookings = evSummary.bookings;
    const cancel = onBookings === "cancel" && bookings.length > 0;
    // con «Annulla le prenotazioni» le occorrenze con prenotazioni passano da saltate a da segnare
    const skipped = { ...evSummary.skipped, booked: cancel ? 0 : evSummary.skipped.booked };
    const included = evSummary.included + (cancel ? evSummary.skipped.booked : 0);
    const total = skipped.exception + skipped.past + skipped.taken + skipped.held + skipped.booked;
    const skippedSub = SKIP_KEYS.filter(([k]) => skipped[k] > 0)
      .map(([k, copy]) => t(copy, { n: skipped[k] }))
      .join(" · ");
    const shown = bookings.slice(0, MAX_BOOKINGS);
    const more = bookings.length - shown.length;
    const tz = field?.tz ?? "Europe/Rome";
    const warning = kind === "busy" ? (bookings.length === 1 ? "gestore.recurring.bookings.warningOne" : "gestore.recurring.bookings.warning") : bookings.length === 1 ? "gestore.recurring.bookings.warningClosedOne" : "gestore.recurring.bookings.warningClosed";
    const pending = confirmEvents.isPending || checkEvents.isPending;
    return (
      <GestoreFrame>
        <div className={g.titleTip}>
          <h1 className={page.title}>{t("delegation.recurring.riepilogo-ricorrenza")}</h1>
          <InfoTip title={t("delegation.recurring.riepilogo-ricorrenza")}>{t("gestore.recurring.noRenewSeries")}</InfoTip>
        </div>
        <div className={g.stack}>
          <div className={g.stat}>
            <span className={g.statNumber}>{evSummary.total}</span>
            <span>
              {t("gestore.recurring.occ.total")}
              <span className={g.muted}>{` · ${t(evSummary.days === 1 ? "gestore.recurring.occ.perimeterOne" : "gestore.recurring.occ.perimeter", { n: evSummary.days, from: fromTime, to: toTime })}`}</span>
            </span>
          </div>
          <div className={g.stat}>
            <span className={g.statNumber}>{included}</span>
            <span>
              {t(kind === "busy" ? "gestore.recurring.occ.toBusy" : "gestore.recurring.occ.toClosed")}
              {kind === "closed" && effScope === "structure" && <span className={g.muted}>{` · ${t("gestore.recurring.occ.allFields")}`}</span>}
            </span>
          </div>
          <div className={g.stat}>
            <span className={g.statNumber}>{total}</span>
            <span>
              {t("gestore.recurring.occ.skipped")}
              {skippedSub && <span className={g.muted}>{` · ${skippedSub}`}</span>}
            </span>
          </div>
          {bookings.length > 0 && (
            <>
              <h2 className={g.heading}>{t("gestore.recurring.bookings.title")}</h2>
              {shown.map((b) => {
                const a = localParts(b.startAt, tz);
                const e = localParts(b.endAt, tz);
                return <Row key={b.id} indicator={a.time} title={`${withHash(b.code)} · ${b.fieldName}`} subtitle={`${formatLongDay(a.date)} · ${a.time}–${e.time}`} />;
              })}
              {more > 0 && <p className={g.small}>{more === 1 ? t("gestore.closure.moreOne") : t("gestore.closure.more", { n: more })}</p>}
              <FieldBox label={t("gestore.recurring.bookings.label")}>
                {(id) => (
                  <div id={id} role="radiogroup" aria-label={t("gestore.recurring.bookings.label")} className={g.stack}>
                    <ActionButton variant="radio" selected={onBookings === "skip"} disabled={pending} onClick={() => setOnBookings("skip")}>
                      {t("gestore.recurring.bookings.skip")}
                    </ActionButton>
                    <ActionButton variant="radio" selected={onBookings === "cancel"} disabled={pending} onClick={() => setOnBookings("cancel")}>
                      {t("gestore.recurring.bookings.cancel")}
                    </ActionButton>
                  </div>
                )}
              </FieldBox>
              {cancel && (
                <p className={form.error} role="alert">
                  {t(warning)}
                </p>
              )}
            </>
          )}
          {changed && (
            <p className={form.error} role="alert">
              {t("gestore.closure.previewChanged")}
            </p>
          )}
          <ActionButton disabled={pending || (included === 0 && !cancel)} onClick={() => confirmEvents.mutate()}>
            {t("action.conferma-ricorrenza")}
          </ActionButton>
          <ActionButton
            variant="secondary"
            onClick={() => {
              setEvSummary(null);
              setOnBookings("skip");
              setChanged(false);
              key.current = undefined;
            }}
          >
            {t("action.modifica-eccezioni")}
          </ActionButton>
        </div>
      </GestoreFrame>
    );
  }

  if (summary && kind === "open") {
    return (
      <GestoreFrame>
        <div className={g.titleTip}>
          <h1 className={page.title}>{t("delegation.recurring.riepilogo-ricorrenza")}</h1>
          <InfoTip title={t("delegation.recurring.riepilogo-ricorrenza")}>{t("gestore.recurring.summaryInfo")}</InfoTip>
        </div>
        <div className={g.stack}>
          <div className={g.stat}>
            <span className={g.statNumber}>{formatDuration((summary.includedMinutes ?? summary.included * 30) + (summary.excludedMinutes ?? summary.excluded * 30))}</span>
            <span>
              {t("gestore.recurring.hoursInPerimeter")}
              <span className={g.muted}>{` · ${t(days === 1 ? "delegation.perimeterOne" : "delegation.perimeter", { n: days })}`}</span>
            </span>
          </div>
          <div className={g.stat}>
            <span className={g.statNumber}>{formatDuration(summary.includedMinutes ?? summary.included * 30)}</span>
            <span>
              {t("gestore.recurring.toOpen")}
              <span className={g.muted}>{` · ${t("gestore.open.bookable")}`}</span>
            </span>
          </div>
          <div className={g.stat}>
            <span className={g.statNumber}>{formatDuration(summary.excludedMinutes ?? summary.excluded * 30)}</span>
            <span>
              {t("gestore.recurring.excluded")}
              <span className={g.muted}>{` · ${t("gestore.recurring.excludedSub")}`}</span>
            </span>
          </div>
          <InfoNote>{t("gestore.recurring.noRenew")}</InfoNote>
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
      <h1 className={page.title}>{t("action.nuova-ricorrenza")}</h1>
      <form
        className={g.stack}
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          if (kind === "open") check.mutate();
          else checkEvents.mutate();
        }}
      >
        <FieldBox label={t("gestore.recurring.kind.label")} info={t("gestore.recurring.kind.info")}>
          {(id) => (
            <div className={g.stack}>
              <div id={id} role="radiogroup" aria-label={t("gestore.recurring.kind.label")} aria-describedby={`${id}-info`} className={g.stack}>
                {(["open", "busy", "closed"] as const).map((k) => (
                  <ActionButton key={k} variant="radio" selected={kind === k} onClick={() => setKind(k)}>
                    {t(`gestore.recurring.kind.${k}`)}
                  </ActionButton>
                ))}
              </div>
              {kind === "busy" && (
                <FieldBox plain label={t("gestore.recurring.busyNote.label")}>
                  {(nid) => <FieldInput id={nid} type="text" maxLength={300} placeholder={t("gestore.recurring.busyNote.placeholder")} value={busyNote} onChange={(e) => setBusyNote(e.target.value)} />}
                </FieldBox>
              )}
              {kind === "closed" && (
                <>
                  {scopeChoice && (
                    <FieldBox plain label={t("gestore.closure.scopeLabel")} info={effScope === "field" ? t("gestore.closure.onlyField", { field: field?.name ?? "" }) : t("gestore.closure.allFieldsNamed", { name: field?.structureName ?? "" })}>
                      {(sid) => (
                        <div id={sid} role="radiogroup" aria-label={t("gestore.closure.scopeLabel")} aria-describedby={`${sid}-info`} className={g.stack}>
                          <ActionButton variant="radio" selected={effScope === "field"} onClick={() => setScope("field")}>
                            {t("gestore.closure.scopeField", { field: field?.name ?? "" })}
                          </ActionButton>
                          <ActionButton variant="radio" selected={effScope === "structure"} onClick={() => setScope("structure")}>
                            {t("gestore.closure.scopeStructure")}
                          </ActionButton>
                        </div>
                      )}
                    </FieldBox>
                  )}
                  <FieldBox plain label={t("gestore.closure.noteLabel")} info={t("gestore.recurring.reason.info")}>
                    {(nid) => <FieldInput id={nid} type="text" maxLength={300} placeholder={t("gestore.closure.notePlaceholder")} aria-describedby={`${nid}-info`} value={reason} onChange={(e) => setReason(e.target.value)} />}
                  </FieldBox>
                </>
              )}
            </div>
          )}
        </FieldBox>

        <FieldBox label={t("delegation.recurring.campo")}>
          {(id) => (
            <FieldSelect id={id} value={field?.id ?? ""} onChange={(e) => setFieldId(e.target.value)}>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {structures.data.length > 1 ? `${f.structureName} · ${fieldOption(f)}` : fieldOption(f)}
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
          <FieldBox label={`${t("delegation.recurring.orario")} · ${t("gestore.channels.dalle")}`} error={timeError && (!isHalfHour(fromTime) || isHalfHour(toTime)) ? t("form.startNotAligned") : undefined}>
            {(id) => <FieldInput id={id} type="time" step={1800} value={fromTime} onChange={(e) => { setServerNotHalf(false); setFromTime(e.target.value); }} />}
          </FieldBox>
          <FieldBox label={`${t("delegation.recurring.orario")} · ${t("gestore.channels.alle")}`} error={timeError && isHalfHour(fromTime) && !isHalfHour(toTime) ? t("form.startNotAligned") : undefined}>
            {(id) => <FieldInput id={id} type="time" step={1800} value={toTime} onChange={(e) => { setServerNotHalf(false); setToTime(e.target.value); }} />}
          </FieldBox>
        </div>

        <div className={g.pair}>
          <FieldBox label={`${t("delegation.recurring.periodo")} · ${t("delegation.from")}`}>
            {(id) => <FieldInput id={id} type="date" value={periodFrom} onChange={(e) => { setServerTooLong(false); setPeriodFrom(e.target.value); }} />}
          </FieldBox>
          <FieldBox label={`${t("delegation.recurring.periodo")} · ${t("delegation.to")}`} error={periodError ? t("gestore.recurring.periodTooLong") : undefined}>
            {(id) => <FieldInput id={id} type="date" value={periodTo} onChange={(e) => { setServerTooLong(false); setPeriodTo(e.target.value); }} />}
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

        <ActionButton type="submit" disabled={!valid || check.isPending || checkEvents.isPending}>
          {t("action.controlla-le-occorrenze")}
        </ActionButton>
      </form>
    </GestoreFrame>
  );
}
