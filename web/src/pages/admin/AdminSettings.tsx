import { Fragment, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ADMIN_SETTINGS_BOUNDS, adminSettingDecimals, type AdminSettingKey } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { CheckField } from "../../components/CheckField/CheckField";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type AdminSettings } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { Card, ErrorBox, Heading, LoadError, Loading, ui } from "../../admin/ui";

type Draft = Record<AdminSettingKey, string>;

/** Per ogni impostazione: etichetta e aiuto. */
const LABELS: Record<AdminSettingKey, { label: CopyKey; help: CopyKey }> = {
  gestorePushAckSeconds: { label: "adm.st.pushAck", help: "adm.st.pushAckHelp" },
  gestoreCheckFallbackMinutes: { label: "adm.st.replyWait", help: "adm.st.replyWaitHelp" },
  gestoreFieldChoiceMinutes: { label: "adm.st.fieldWait", help: "adm.st.fieldWaitHelp" },
  phoneRetryIntervalMin: { label: "adm.st.retryInterval", help: "adm.st.retryIntervalHelp" },
  phoneRetryMax: { label: "adm.st.retries", help: "adm.st.retriesHelp" },
  accountDeletionGraceDays: { label: "adm.st.delDays", help: "adm.st.delDaysHelp" },
  agentTurnsPerHour: { label: "adm.st.capHour", help: "adm.st.capHourHelp" },
  agentTurnsPerDay: { label: "adm.st.capDay", help: "adm.st.capDayHelp" },
  noticeAlertDays: { label: "adm.st.noticeDays", help: "adm.st.noticeDaysHelp" },
  phoneConcurrentCalls: { label: "adm.st.concurrent", help: "adm.st.concurrentHelp" },
  phoneBusyDeferSec: { label: "adm.st.busyDefer", help: "adm.st.busyDeferHelp" },
  usdEurRate: { label: "adm.st.usdEur", help: "adm.st.usdEurHelp" },
  playerPlanPriceEur: { label: "adm.st.planPlayerPrice", help: "adm.st.planPlayerPriceHelp" },
  gestorePlanPriceEur: { label: "adm.st.planGestorePrice", help: "adm.st.planGestorePriceHelp" },
  playerTrialDays: { label: "adm.st.planPlayerTrial", help: "adm.st.planPlayerTrialHelp" },
  gestoreTrialDays: { label: "adm.st.planGestoreTrial", help: "adm.st.planGestoreTrialHelp" },
  playerFreeDailyTokens: { label: "adm.st.planFreeTokens", help: "adm.st.planFreeTokensHelp" },
};

const CARDS: Array<{ title: CopyKey; info: CopyKey; lede?: CopyKey; keys: AdminSettingKey[] }> = [
  { title: "adm.st.planTitle", info: "adm.st.planInfo", keys: ["playerPlanPriceEur", "gestorePlanPriceEur", "playerTrialDays", "gestoreTrialDays", "playerFreeDailyTokens"] },
  { title: "adm.st.waitTitle", info: "adm.st.waitInfo", keys: ["gestorePushAckSeconds", "gestoreCheckFallbackMinutes", "gestoreFieldChoiceMinutes"] },
  { title: "adm.st.retryTitle", info: "adm.st.retryInfo", keys: ["phoneRetryIntervalMin", "phoneRetryMax"] },
  { title: "adm.st.lineTitle", info: "adm.st.lineInfo", lede: "adm.st.lineLede", keys: ["phoneConcurrentCalls", "phoneBusyDeferSec"] },
  { title: "adm.st.capTitle", info: "adm.st.capInfo", lede: "adm.st.capLede", keys: ["agentTurnsPerHour", "agentTurnsPerDay"] },
  { title: "adm.st.noticeTitle", info: "adm.st.noticeInfo", keys: ["noticeAlertDays"] },
  { title: "adm.st.delTitle", info: "adm.st.delInfo", keys: ["accountDeletionGraceDays"] },
  { title: "adm.st.costTitle", info: "adm.st.costInfo", keys: ["usdEurRate"] },
];

const errorCopy = (code: string | undefined): CopyKey =>
  code === "version_conflict" ? "adm.st.conflict" : code === "provider_rejected" ? "adm.st.lineRejected" : "adm.st.invalid";

const KEYS = Object.keys(ADMIN_SETTINGS_BOUNDS) as AdminSettingKey[];

/** Valore dal campo: l'italiano scrive la virgola. */
const parseDraft = (raw: string) => Number(raw.replace(",", "."));
/** Valore da mostrare: con i decimali arrotondato a quelli ammessi, con la virgola. */
const showValue = (key: AdminSettingKey, n: number) => {
  const decimals = adminSettingDecimals(key);
  return decimals ? String(Number(n.toFixed(decimals))).replace(".", ",") : String(n);
};

const isValid = (key: AdminSettingKey, raw: string) => {
  const n = parseDraft(raw);
  const { min, max } = ADMIN_SETTINGS_BOUNDS[key];
  const decimals = adminSettingDecimals(key);
  const shape = decimals ? new RegExp(String.raw`^\d+([.,]\d{1,${decimals}})?$`) : /^\d+$/;
  return shape.test(raw) && n >= min && n <= max;
};

function SettingsForm({ data }: { data: AdminSettings }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => Object.fromEntries(KEYS.map((k) => [k, showValue(k, data.settings[k])])) as Draft);
  const [maintenance, setMaintenance] = useState(data.maintenance);
  const allValid = KEYS.every((k) => isValid(k, draft[k]));

  const save = useMutation({
    mutationFn: () => adminApi.saveSettings(Object.fromEntries(KEYS.map((k) => [k, parseDraft(draft[k])])) as AdminSettings["settings"], data.version, maintenance),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin", "settings"] });
      toast(t("adm.st.saved"));
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (allValid) save.mutate();
  };

  const field = (key: AdminSettingKey) => {
    const { min, max } = ADMIN_SETTINGS_BOUNDS[key];
    const valid = isValid(key, draft[key]);
    const n = parseDraft(draft[key]);
    const help = key === "phoneRetryMax" ? (valid ? t(LABELS[key].help, { n, total: n + 1 }) : "") : t(LABELS[key].help);
    return (
      <Fragment key={key}>
        <FieldBox label={t(LABELS[key].label)} error={valid ? undefined : t(adminSettingDecimals(key) ? "adm.st.rangeDecimal" : "adm.st.range", { min: showValue(key, min), max: showValue(key, max) })}>
          {(id) => <FieldInput id={id} type={adminSettingDecimals(key) ? "text" : "number"} inputMode={adminSettingDecimals(key) ? "decimal" : undefined} step={adminSettingDecimals(key) ? undefined : "1"} required value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />}
        </FieldBox>
        <p className={ui.small}>{[help, t("adm.st.default", { n: showValue(key, data.defaults[key]) })].filter(Boolean).join(" ")}</p>
      </Fragment>
    );
  };

  return (
    <form onSubmit={onSubmit} className={ui.stack} noValidate>
      <Card title={t("adm.st.maintTitle")} info={t("adm.st.maintInfo")}>
        <div className={ui.stack}>
          <CheckField checked={maintenance.player} onChange={(player) => setMaintenance({ ...maintenance, player })} label={t("adm.st.maintPlayer")} hint={t("adm.st.maintPlayerHelp")} />
          {maintenance.player && <InfoNote>{t("adm.st.maintPlayerWarn")}</InfoNote>}
          <CheckField checked={maintenance.gestore} onChange={(gestore) => setMaintenance({ ...maintenance, gestore })} label={t("adm.st.maintGestore")} hint={t("adm.st.maintGestoreHelp")} />
          {maintenance.gestore && <InfoNote>{t("adm.st.maintGestoreWarn")}</InfoNote>}
        </div>
      </Card>
      {CARDS.map((c) => (
        <Card key={c.title} title={t(c.title)} info={t(c.info)}>
          <div className={ui.stack}>
            {c.lede && <p>{t(c.lede)}</p>}
            {c.keys.map(field)}
          </div>
        </Card>
      ))}
      {save.isError && <ErrorBox>{t(errorCopy(errorInfo(save.error).code))}</ErrorBox>}
      <InfoNote>{t("adm.st.note")}</InfoNote>
      <div className={ui.actions}>
        <ActionButton size="sm" type="submit" disabled={!allValid || save.isPending}>
          {t("adm.st.save")}
        </ActionButton>
      </div>
    </form>
  );
}

/** /admin/impostazioni — impostazioni globali modificabili senza deploy (docs/06 «Impostazioni»). */
export function AdminSettings() {
  const t = useCopy();
  const q = useQuery({ queryKey: ["admin", "settings"], queryFn: () => adminApi.getSettings(), retry: false });
  return (
    <AdminLayout>
      <Heading eyebrow={t("adm.st.eyebrow")} title={t("adm.st.title")} lede={t("adm.st.lede")} />
      {q.isPending && <Loading />}
      {q.isError && <LoadError onRetry={() => void q.refetch()} />}
      {q.data && <SettingsForm key={q.data.version} data={q.data} />}
    </AdminLayout>
  );
}
