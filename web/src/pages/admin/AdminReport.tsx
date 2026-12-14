import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, type AdminReportStructures } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { formatDateTime, formatMicros } from "../../admin/format";
import { CHANNELS, STATES, TABS, periodRange, readFilters, toParams, type SessionState } from "../../admin/report";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { Card, Heading, LoadError, Loading, Stat, Tabs, ui } from "../../admin/ui";
import { ReportSessions } from "./ReportSessions";

const STATE_KEY: Record<SessionState, CopyKey> = { bloccata: "adm.rp.ses.state.blocked", "in-corso": "adm.rp.ses.state.active", chiusa: "adm.rp.ses.state.closed" };
const CHANNEL_KEY: Record<(typeof CHANNELS)[number], CopyKey> = { pwa: "adm.rp.ch.pwa", whatsapp: "adm.rp.ch.whatsapp", telegram: "adm.rp.ch.telegram", voice: "adm.rp.ses.ch.voice" };
const TAB_KEY: Record<(typeof TABS)[number] | "strutture", CopyKey> = {
  strutture: "adm.rp.st.tab", pertinenti: "adm.rp.ses.tabRelevant", "non-pertinenti": "adm.rp.ses.tabOfftopic" };

function StructuresTable({ data }: { data: AdminReportStructures }) {
  const t = useCopy();
  const empty = data.rows.length === 0 && data.unattributed.totalMicros === 0 && data.totals.bookings === 0;
  if (empty) return <p className={ui.empty}>{t("adm.rp.st.empty")}</p>;
  const cells = (r: AdminReportStructures["totals"]) => (
    <>
      <td className={ui.num}>{r.bookings}</td>
      <td className={ui.num}>{formatMicros(r.playerAiMicros)}</td>
      <td className={ui.num}>{formatMicros(r.whatsappMessageMicros)}</td>
      <td className={ui.num}>{formatMicros(r.whatsappTemplateMicros)}</td>
      <td className={ui.num}>{formatMicros(r.totalMicros)}</td>
    </>
  );
  return (
    <div className={ui.stack}>
      <div className={ui.tableWrap}>
        <table className={ui.table}>
          <thead>
            <tr>
              <th>{t("adm.rp.st.colStructure")}</th>
              <th className={ui.num}>{t("adm.rp.st.colBookings")}</th>
              <th className={ui.num}>{t("adm.rp.st.colAi")}</th>
              <th className={ui.num}>{t("adm.rp.st.colMessages")}</th>
              <th className={ui.num}>
                {t("adm.rp.st.colTemplates")}
                <InfoTip title={t("adm.rp.st.colTemplates")}>{t("adm.rp.st.templatesTip")}</InfoTip>
              </th>
              <th className={ui.num}>{t("adm.rp.st.colTotal")}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.structureId}>
                <td>{r.name}</td>
                {cells(r)}
              </tr>
            ))}
            <tr>
              <td>
                {t("adm.rp.st.unattributed")}
                <InfoTip title={t("adm.rp.st.unattributed")}>{t("adm.rp.st.unattributedTip")}</InfoTip>
              </td>
              {cells(data.unattributed)}
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th>{t("adm.rp.st.colTotal")}</th>
              {cells(data.totals)}
            </tr>
          </tfoot>
        </table>
      </div>
      {data.totals.missingEvents > 0 && <p className={ui.small}>{t("adm.rp.st.partial")}</p>}
    </div>
  );
}

/** /admin/report — le sessioni dell'utente con l'agente, pertinenti e non, con stato e prezzo presunto (docs/07, Trello #72); il listino è un collegamento a parte. */
export function AdminReport() {
  const t = useCopy();
  const [params, setParams] = useSearchParams();
  const f = useMemo(() => readFilters(params), [params]);
  const q = useMemo(() => toParams(f), [f]);
  const priceView = f.view === "listino";
  const structuresView = f.view === "strutture";
  const tab = f.view === "listino" || f.view === "strutture" ? "pertinenti" : f.view;

  const update = (patch: Partial<Record<string, string>>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const sessions = useInfiniteQuery({
    queryKey: ["admin", "report", "sessions", tab, q],
    queryFn: ({ pageParam }) => adminApi.reportSessions({ ...q, pertinenza: tab, cursor: pageParam || undefined }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !priceView && !structuresView,
    placeholderData: keepPreviousData,
  });
  const range = periodRange(f);
  const byStructure = useQuery({
    queryKey: ["admin", "report", "structures", range.from, range.to],
    queryFn: () => adminApi.reportStructures({ ...range, dataMode: f.dataMode }),
    enabled: structuresView,
  });
  const price = useQuery({ queryKey: ["admin", "report", "price"], queryFn: () => adminApi.reportPriceList(), enabled: priceView });

  const counts = sessions.data?.pages[0]?.counts;
  const countOf = (v: (typeof TABS)[number]) => (counts ? ` (${v === "pertinenti" ? counts.relevant : counts.notRelevant})` : "");
  const tabLink = (v: string) => {
    const next = new URLSearchParams(params);
    next.set("vista", v);
    return `/admin/report?${next.toString()}`;
  };

  const filterField = (label: string, value: string, name: string, options: Array<[string, string]>) => (
    <FieldBox label={label}>
      {(id) => (
        <FieldSelect id={id} value={value} onChange={(e) => update({ [name]: e.target.value })}>
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </FieldSelect>
      )}
    </FieldBox>
  );

  return (
    <AdminLayout>
      <Heading eyebrow={t("adm.rp.eyebrow")} title={t("adm.rp.title")} lede={priceView || structuresView ? undefined : t("adm.rp.lede")} />
      {!priceView && (
        <Card title={t("adm.rp.filters")}>
          <div className={ui.filterbar}>
            {filterField(t("adm.rp.period"), f.period, "periodo", [
              ["today", t("adm.rp.today")],
              ["7", t("adm.rp.days7")],
              ["30", t("adm.rp.days30")],
              ["range", t("adm.rp.range")],
            ])}
            {f.period === "range" && (
              <>
                <FieldBox label={t("adm.rp.from")}>{(id) => <FieldInput id={id} type="date" value={f.from} onChange={(e) => update({ from: e.target.value })} />}</FieldBox>
                <FieldBox label={t("adm.rp.to")}>{(id) => <FieldInput id={id} type="date" value={f.to} onChange={(e) => update({ to: e.target.value })} />}</FieldBox>
              </>
            )}
            {!structuresView && filterField(t("adm.rp.channel"), f.channel, "channel", [["", t("adm.rp.allChannels")], ...CHANNELS.map((c): [string, string] => [c, t(CHANNEL_KEY[c])])])}
            {!structuresView && filterField(t("adm.rp.ses.state"), f.state, "stato", [["", t("adm.rp.ses.allStates")], ...STATES.map((s): [string, string] => [s, t(STATE_KEY[s])])])}
          </div>
          <div className={ui.actions}>
            <ActionButton variant="tertiary" size="xs" to={tabLink("listino")}>
              {t("adm.rp.ses.priceLink")}
            </ActionButton>
          </div>
        </Card>
      )}
      <br />
      <Tabs
        label={t("adm.rp.ses.tabsLabel")}
        current={priceView ? "" : f.view}
        tabs={[...TABS.map((v) => ({ id: v, label: `${t(TAB_KEY[v])}${countOf(v)}`, to: tabLink(v) })), { id: "strutture", label: t(TAB_KEY.strutture), to: tabLink("strutture") }]}
      />

      {structuresView && (
        <Card>
          {byStructure.isPending && <Loading />}
          {byStructure.isError && <LoadError onRetry={() => void byStructure.refetch()} />}
          {byStructure.data && <StructuresTable data={byStructure.data} />}
        </Card>
      )}

      {!priceView && !structuresView && <ReportSessions key={tab} tab={tab} query={sessions} />}

      {priceView && (
        <Card title={t("adm.rp.vPrice")}>
          {price.isPending && <Loading />}
          {price.isError && <LoadError onRetry={() => void price.refetch()} />}
          {price.data && (
            <div className={ui.stack}>
              <div className={ui.stats}>
                <Stat label={t("adm.rp.pMarkup")} value={price.data.markup.default} />
                <Stat label={t("adm.rp.pCredits")} value={price.data.creditsPerEur} />
                <Stat label={t("adm.rp.pTrial")} value={price.data.trialCredits} />
              </div>
              {price.data.unmatchedCostRecords > 0 && <p className={ui.small}>{price.data.unmatchedCostRecords === 1 ? t("adm.rp.ses.unmatchedOne") : t("adm.rp.ses.unmatched", { n: price.data.unmatchedCostRecords })}</p>}
              {price.data.versions.map((v) => (
                <section key={`${v.version}${v.contentHash}`}>
                  <h3 className={ui.cardTitle}>{`${t("adm.rp.pVersion")} ${v.version} · ${t("adm.rp.pValidFrom")} ${formatDateTime(v.validFrom)}`}</h3>
                  <div className={ui.tableWrap}>
                    <table className={ui.table}>
                      <thead>
                        <tr>
                          <th>{t("adm.rp.qProvider")}</th>
                          <th>{t("adm.rp.pMetric")}</th>
                          <th>{t("adm.rp.pUnit")}</th>
                          <th className={ui.num}>{t("adm.rp.pUnitPrice")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {v.entries.map((e, i) => (
                          <tr key={i}>
                            <td>{String(e.provider ?? "")}</td>
                            <td>{[e.metric, e.model].filter(Boolean).join(" · ")}</td>
                            <td>{String(e.unit ?? "")}</td>
                            <td className={ui.num}>{typeof e.unitPriceMicros === "number" ? formatMicros(e.unitPriceMicros, typeof e.currency === "string" ? e.currency : "EUR") : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}
            </div>
          )}
        </Card>
      )}
    </AdminLayout>
  );
}
