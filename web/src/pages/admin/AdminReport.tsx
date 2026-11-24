import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { formatDateTime, formatMicros } from "../../admin/format";
import { CHANNELS, STATES, TABS, readFilters, toParams, type SessionState } from "../../admin/report";
import { Card, Heading, LoadError, Loading, Stat, Tabs, ui } from "../../admin/ui";
import { ReportSessions } from "./ReportSessions";

const STATE_KEY: Record<SessionState, CopyKey> = { bloccata: "adm.rp.ses.state.blocked", "in-corso": "adm.rp.ses.state.active", chiusa: "adm.rp.ses.state.closed" };
const CHANNEL_KEY: Record<(typeof CHANNELS)[number], CopyKey> = { pwa: "adm.rp.ch.pwa", whatsapp: "adm.rp.ch.whatsapp", telegram: "adm.rp.ch.telegram", voice: "adm.rp.ses.ch.voice" };
const TAB_KEY: Record<(typeof TABS)[number], CopyKey> = { pertinenti: "adm.rp.ses.tabRelevant", "non-pertinenti": "adm.rp.ses.tabOfftopic" };

/** /admin/report — le sessioni dell'utente con l'agente, pertinenti e non, con stato e prezzo presunto (docs/07, Trello #72); il listino è un collegamento a parte. */
export function AdminReport() {
  const t = useCopy();
  const [params, setParams] = useSearchParams();
  const f = useMemo(() => readFilters(params), [params]);
  const q = useMemo(() => toParams(f), [f]);
  const priceView = f.view === "listino";
  const tab = f.view === "listino" ? "pertinenti" : f.view;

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
    enabled: !priceView,
    placeholderData: keepPreviousData,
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
      <Heading eyebrow={t("adm.rp.eyebrow")} title={t("adm.rp.title")} lede={priceView ? undefined : t("adm.rp.lede")} />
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
            {filterField(t("adm.rp.channel"), f.channel, "channel", [["", t("adm.rp.allChannels")], ...CHANNELS.map((c): [string, string] => [c, t(CHANNEL_KEY[c])])])}
            {filterField(t("adm.rp.ses.state"), f.state, "stato", [["", t("adm.rp.ses.allStates")], ...STATES.map((s): [string, string] => [s, t(STATE_KEY[s])])])}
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
        tabs={TABS.map((v) => ({ id: v, label: `${t(TAB_KEY[v])}${countOf(v)}`, to: tabLink(v) }))}
      />

      {!priceView && <ReportSessions key={tab} tab={tab} query={sessions} />}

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
