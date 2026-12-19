import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GestoreChannelsResponse } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { TelegramFlow, WhatsAppFlow } from "../player/Channels";
import { StructurePicker } from "./Account";
import { WEEKDAY_KEYS } from "./Calendar";
import {
  ALL_DAYS,
  RANGE_PRESETS,
  WEEKDAYS,
  WEEKEND,
  fromWindows,
  formatMinutes,
  formatRange,
  parseTime,
  rangesValid,
  sameDays,
  sameRange,
  toWindows,
  type Range,
} from "./callWindows";
import { DevicePush } from "./DevicePush";
import g from "./Gestore.module.css";
import { GK, useActiveStructure } from "./hooks";

type CallWindows = GestoreChannelsResponse["callWindows"];

const RANGE_PRESET_LABELS: Array<{ id: keyof typeof RANGE_PRESETS; label: CopyKey; range: CopyKey }> = [
  { id: "day", label: "gestore.channels.durante-il-giorno", range: "gestore.channels.09-00-21-00" },
  { id: "lunch", label: "gestore.channels.pausa-pranzo", range: "gestore.channels.12-00-14-00" },
  { id: "evening", label: "gestore.channels.dopo-il-lavoro", range: "gestore.channels.18-00-21-00" },
];

/** «Quando può chiamarti {agentName}?» — giorni e fasce per le chiamate di fallback; salva con PUT /api/gestore/call-windows. */
export function CallWindowsEditor({ structureId, callWindows }: { structureId?: string; callWindows: CallWindows }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const initial = fromWindows(callWindows.windows);
  const [days, setDays] = useState<number[]>(initial.days);
  const [ranges, setRanges] = useState<Range[]>(initial.ranges);

  const valid = days.length > 0 && rangesValid(ranges);
  const save = useMutation({
    mutationFn: () =>
      api.gestore.setCallWindows({
        structureId,
        windows: toWindows(days, ranges),
        exceptions: callWindows.exceptions.map((e) => ({ date: e.date, startMinute: e.startMinute, endMinute: e.endMinute, enabled: e.enabled })),
      }),
    onSuccess: () => {
      toast(t("gestore.channels.saved"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
    onError: () => toast(t("err.generic")),
  });

  const toggleDay = (d: number) => setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort()));
  const setRange = (i: number, patch: Partial<Range>) => setRanges((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const dayLabel = sameDays(days, ALL_DAYS)
    ? t("gestore.channels.tutti-i-giorni")
    : sameDays(days, WEEKDAYS)
      ? t("gestore.channels.lun-ven")
      : sameDays(days, WEEKEND)
        ? t("gestore.channels.weekend")
        : days.map((d) => t(WEEKDAY_KEYS[d - 1]!)).join(", ");
  const rangeLabel = [...ranges].sort((a, b) => a.start - b.start).map(formatRange).join(", ");

  const dayPresets: Array<{ days: number[]; label: CopyKey }> = [
    { days: WEEKDAYS, label: "gestore.channels.lun-ven" },
    { days: ALL_DAYS, label: "gestore.channels.tutti-i-giorni" },
    { days: WEEKEND, label: "gestore.channels.weekend" },
  ];

  return (
    <section className={`${g.card} ${g.section}`} aria-labelledby="windows-heading">
      <p className={g.eyebrow}>{t("gestore.channels.quando-possiamo-disturbarti")}</p>
      <h2 id="windows-heading" className={g.cardTitle}>
        {t("gestore.channels.quando-puo-chiamarti-agentname")}
      </h2>
      <p className={g.muted}>{t("gestore.channels.scegli-giorni-e-orari-per-le-eventua")}</p>

      <p className={g.heading}>{t("gestore.channels.quali-giorni")}</p>
      <div className={g.chips} role="group" aria-label={t("gestore.channels.quali-giorni")}>
        {dayPresets.map((p) => (
          <button key={p.label} type="button" className={g.chip} aria-pressed={sameDays(days, p.days)} onClick={() => setDays([...p.days])}>
            {t(p.label)}
          </button>
        ))}
      </div>
      <div className={g.chips} role="group">
        {WEEKDAY_KEYS.map((k, i) => (
          <button key={k} type="button" className={g.chip} aria-pressed={days.includes(i + 1)} onClick={() => toggleDay(i + 1)}>
            {t(k)}
          </button>
        ))}
      </div>

      <p className={g.heading}>{t("gestore.channels.in-quali-orari")}</p>
      <div className={g.chips} role="group" aria-label={t("gestore.channels.in-quali-orari")}>
        {RANGE_PRESET_LABELS.map((p) => (
          <button key={p.id} type="button" className={g.chip} aria-pressed={sameRange(ranges[0], RANGE_PRESETS[p.id])} onClick={() => setRanges((cur) => [{ ...RANGE_PRESETS[p.id] }, ...cur.slice(1)])}>
            {`${t(p.label)} ${t(p.range)}`}
          </button>
        ))}
      </div>

      {ranges.map((r, i) => (
        <div key={i} className={g.pair}>
          <FieldBox label={t("gestore.channels.dalle")}>
            {(id) => <FieldInput id={id} type="time" value={formatMinutes(r.start)} onChange={(e) => e.target.value && setRange(i, { start: parseTime(e.target.value) })} />}
          </FieldBox>
          <FieldBox label={t("gestore.channels.alle")}>
            {(id) => <FieldInput id={id} type="time" value={formatMinutes(r.end)} onChange={(e) => e.target.value && setRange(i, { end: parseTime(e.target.value) })} />}
          </FieldBox>
          {i === 1 && (
            <ActionButton variant="tertiary" onClick={() => setRanges((cur) => cur.slice(0, 1))}>
              {t("gestore.channels.removeRange")}
            </ActionButton>
          )}
        </div>
      ))}
      {ranges.length < 2 && (
        <ActionButton variant="tertiary" onClick={() => setRanges((cur) => [...cur, { start: Math.min(1380, (cur[0]?.end ?? 1260) + 60), end: 1440 }])}>
          {t("gestore.channels.aggiungi-una-seconda-fascia")}
        </ActionButton>
      )}

      <div className={g.summary}>
        <p className={g.heading}>
          {t("gestore.channels.fasce-consentite-per-il-fallback")}
          <InfoTip title={t("gestore.channels.fasce-consentite-per-il-fallback")}>{t("gestore.channels.queste-fasce-riguardano-solo-le-chia")}</InfoTip>
        </p>
        <div aria-live="polite">
          {valid ? <p>{t("gestore.channels.summaryLine", { days: dayLabel, range: rangeLabel })}</p> : <p role="alert">{days.length === 0 ? t("gestore.channels.noDays") : t("gestore.channels.invalidRange")}</p>}
        </div>
        <p className={g.muted}>{t("gestore.channels.ora-italiana-europe-rome")}</p>
      </div>

      <ActionButton disabled={!valid || save.isPending} onClick={() => save.mutate()}>
        {t("gestore.channels.salva-disponibilita")}
      </ActionButton>
    </section>
  );
}

const PROVIDER_LABEL: Record<"whatsapp" | "telegram" | "email", CopyKey> = {
  whatsapp: "gestore.channels.whatsapp",
  telegram: "gestore.channels.telegram",
  email: "gestore.channels.email",
};

/** UC34 «Canali e notifiche»: WhatsApp, Telegram, Email (opzionali), Telefono (principale di default, fallback quando ne scegli un altro) e fasce di chiamata. */
export function GestoreChannels() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const { active } = useActiveStructure();
  const channels = useQuery({ queryKey: GK.channels(active?.id), queryFn: () => api.gestore.channels(active?.id), enabled: !!active });
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["gestore", "channels"] }), [qc]);
  const data = channels.data;

  const primary = useMutation({
    mutationFn: (provider: "whatsapp" | "telegram" | "email" | "phone") => api.gestore.setPrimaryChannel(provider, active?.id),
    onSuccess: () => {
      refresh();
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: () => toast(t("gestore.channels.primaryError")),
  });
  const linkEmail = useMutation({
    mutationFn: () => api.me.linkEmail(),
    onSuccess: refresh,
    onError: (e) => toast(t(e instanceof ApiError && e.code === "email_in_use" ? "contactChange.err.emailInUse" : "err.generic")),
  });
  const link = t("gestore.channels.collega-e-verifica");

  return (
    <GestoreFrame width="wide">
      <BackLink to="/gestore/account">{t("account.back")}</BackLink>
      <section>
        <h1 className={page.title}>{t("gestore.channels.canali-e-notifiche")}</h1>
        <p className={page.lede}>
          {t("gestore.channels.scegli-dove-ricevere-gli-aggiornamen")}
          <InfoTip title={t("gestore.channels.canali-e-notifiche")}>{t("gestore.channels.i-canali-opzionali-sono-selezionabil")}</InfoTip>
        </p>
      </section>
      <div className={`${g.stack} ${g.cols}`}>
        <StructurePicker />
        <div className={`${g.stack} ${g.colsGrid}`}>
          {(data?.channels ?? []).map((c) => {
            const emailToVerify = c.provider === "email" && !c.linked && !c.available;
            return (
            <section key={c.provider} className={g.card} data-provider={c.provider}>
              <h2 className={g.cardTitle}>{t(PROVIDER_LABEL[c.provider])}</h2>
              <div className={g.badges}>
                <span className={g.badge}>{c.linked ? t("account.collegato") : emailToVerify ? t("channels.emailToVerify") : t("gestore.channels.opzionale-non-collegato")}</span>
                {c.isPrimary && <span className={`${g.badge} ${g.primary}`}>{t("account.canale-principale")}</span>}
              </div>
              {emailToVerify ? (
                <ActionButton variant="tertiary" to="/gestore/account/sicurezza">
                  {t("verify.email")}
                </ActionButton>
              ) : (
                !c.linked && !c.available && <p className={g.muted}>{t("channels.unavailable")}</p>
              )}
              {!c.linked && c.available && c.provider === "whatsapp" && <WhatsAppFlow onDone={refresh} label={link} />}
              {!c.linked && c.available && c.provider === "telegram" && <TelegramFlow onDone={refresh} label={link} />}
              {!c.linked && c.available && c.provider === "email" && (
                <ActionButton disabled={linkEmail.isPending} onClick={() => linkEmail.mutate()}>
                  {link}
                </ActionButton>
              )}
              <ActionButton variant="tertiary" disabled={!c.linked || c.isPrimary || primary.isPending} onClick={() => primary.mutate(c.provider)}>
                {t("gestore.channels.usa-come-principale")}
              </ActionButton>
            </section>
            );
          })}

          {data && (
            <section className={g.card} data-provider="phone">
              <h2 className={g.cardTitle}>{t("gestore.channels.telefono")}</h2>
              <div className={g.badges}>
                {data.phone?.verified && !data.phone.isPrimary && <span className={g.badge}>{t("gestore.channels.fallback-verificato")}</span>}
                {data.phone?.isPrimary && <span className={`${g.badge} ${g.primary}`}>{t("account.canale-principale")}</span>}
              </div>
              {data.contactPhone && <p className={g.muted}>{data.contactPhone}</p>}
              {!data.phone?.isPrimary && <p className={g.muted}>{t("gestore.channels.agentname-puo-chiamarti-come-alterna")}</p>}
              <ActionButton variant="tertiary" disabled={!data.phone?.verified || data.phone?.isPrimary || primary.isPending} onClick={() => primary.mutate("phone")}>
                {t("gestore.channels.usa-come-principale")}
              </ActionButton>
            </section>
          )}

          <DevicePush />

          {data && <CallWindowsEditor key={`${active?.id}:${data.callWindows.windows.map((w) => `${w.dayOfWeek}${w.startMinute}${w.endMinute}`).join()}`} structureId={active?.id} callWindows={data.callWindows} />}
        </div>
      </div>
    </GestoreFrame>
  );
}
