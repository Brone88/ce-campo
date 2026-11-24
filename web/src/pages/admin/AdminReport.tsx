import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, type ReportSummary } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { formatDateTime, formatMicros, formatPercent } from "../../admin/format";
import { CHANNELS, CYCLE_VIEWS, GROUPS, OP_OUTCOMES, OP_TYPES, UNATTRIBUTED, VIEWS, cycleParams, readFilters, toParams, type ReportFilters } from "../../admin/report";
import { Badge, BarChart, Card, Heading, LoadError, Loading, Stat, Tabs, ui } from "../../admin/ui";
import { CYCLE_OUTCOMES } from "@cecampo/shared";
import { CyclesView, UseCasesView, cycleOutcomeKey } from "./ReportCycles";

type Bucket = ReportSummary["totals"];

const GROUP_KEY: Record<(typeof GROUPS)[number], CopyKey> = { prenotazione: "adm.rp.gBooking", gestore: "adm.rp.gGestore", non_legate: "adm.rp.gOther", account: "adm.rp.gAccount" };
const VIEW_KEY: Record<(typeof VIEWS)[number], CopyKey> = { summary: "adm.rp.vSummary", cycles: "adm.rp.vCycles", usecases: "adm.rp.vUseCases", ops: "adm.rp.vOps", unattributed: "adm.rp.vUnattr", quality: "adm.rp.vQuality", price: "adm.rp.vPrice" };
const typeKey = (v: string) => `adm.rp.type.${v}` as CopyKey;
const outcomeKey = (v: string) => `adm.rp.outcome.${v}` as CopyKey;
const channelKey = (v: string) => `adm.rp.ch.${v}` as CopyKey;

/** /admin/report — consumi per struttura e periodo, operazioni, pool non attribuito, qualità del dato (docs/07 §7). */
export function AdminReport() {
  const t = useCopy();
  const [params, setParams] = useSearchParams();
  const f = useMemo(() => readFilters(params), [params]);
  const q = useMemo(() => toParams(f), [f]);
  const cq = useMemo(() => cycleParams(f), [f]);
  const cycleView = CYCLE_VIEWS.includes(f.view);

  const update = (patch: Partial<Record<string, string>>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const structures = useQuery({ queryKey: ["admin", "structures", "all"], queryFn: () => adminApi.structures({ pageSize: 100 }) });
  const summary = useQuery({ queryKey: ["admin", "report", "summary", q], queryFn: () => adminApi.reportSummary(q), enabled: f.view === "summary" });
  const ops = useInfiniteQuery({
    queryKey: ["admin", "report", "ops", q],
    queryFn: ({ pageParam }) => adminApi.reportOperations({ ...q, cursor: pageParam || undefined }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: f.view === "ops",
  });
  const pool = useQuery({ queryKey: ["admin", "report", "pool", q], queryFn: () => adminApi.reportUnattributed(q), enabled: f.view === "unattributed" });
  const quality = useQuery({ queryKey: ["admin", "report", "quality", q], queryFn: () => adminApi.reportQuality(q), enabled: f.view === "quality" });
  const price = useQuery({ queryKey: ["admin", "report", "price"], queryFn: () => adminApi.reportPriceList(), enabled: f.view === "price" });

  const filterField = (label: string, value: string, name: keyof ReportFilters | "periodo", options: Array<[string, string]>, onChange?: (v: string) => void) => (
    <FieldBox label={label}>
      {(id) => (
        <FieldSelect id={id} value={value} onChange={(e) => (onChange ? onChange(e.target.value) : update({ [name]: e.target.value }))}>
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
      <Heading eyebrow={t("adm.rp.eyebrow")} title={t("adm.rp.title")} lede={t("adm.rp.lede")} />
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
          {!cycleView && filterField(t("adm.rp.structure"), f.structureId, "structureId", [
            ["", t("adm.rp.allStructures")],
            [UNATTRIBUTED, t("adm.rp.unattributed")],
            ...(structures.data?.items.map((s): [string, string] => [s.id, s.name]) ?? []),
          ])}
          {filterField(t("adm.rp.channel"), f.channel, "channel", [["", t("adm.rp.allChannels")], ...CHANNELS.map((c): [string, string] => [c, t(channelKey(c))])])}
          {!cycleView && <FieldBox label={t("adm.rp.markup")}>{(id) => <FieldInput id={id} type="number" min="0" step="0.01" value={f.markup} onChange={(e) => update({ markup: e.target.value })} />}</FieldBox>}
          {f.view === "cycles" && filterField(t("adm.rp.cycleOutcome"), f.cycleOutcome, "esito" as never, [["", t("adm.rp.allOutcomes")], ...CYCLE_OUTCOMES.map((v): [string, string] => [v, t(cycleOutcomeKey(v))])], (v) => update({ esito: v }))}
          {f.view === "ops" && (
            <>
              {filterField(t("adm.rp.type"), f.type, "type", [["", t("adm.rp.allTypes")], ...OP_TYPES.map((v): [string, string] => [v, t(typeKey(v))])])}
              {filterField(t("adm.rp.outcome"), f.outcome, "outcome", [["", t("adm.rp.allOutcomes")], ...OP_OUTCOMES.map((v): [string, string] => [v, t(outcomeKey(v))])])}
            </>
          )}
        </div>
        <div className={ui.actions}>
          {cycleView ? (
            <ActionButton variant="tertiary" size="xs" href={adminApi.reportCsvUrl(cq, "cycle")} download>
              {t("adm.rp.csvCycles")}
            </ActionButton>
          ) : (
            <>
              <ActionButton variant="tertiary" size="xs" href={adminApi.reportCsvUrl(q)} download>
                {t("adm.rp.csv")}
              </ActionButton>
              <ActionButton variant="tertiary" size="xs" href={adminApi.reportCsvUrl(q, "event")} download>
                {t("adm.rp.csvEvents")}
              </ActionButton>
            </>
          )}
        </div>
      </Card>
      <br />
      <Tabs
        label={t("adm.rp.view")}
        current={f.view}
        tabs={VIEWS.map((v) => {
          const next = new URLSearchParams(params);
          next.set("vista", v);
          return { id: v, label: t(VIEW_KEY[v]), to: `/admin/report?${next.toString()}` };
        })}
      />

      {f.view === "summary" && (
        <>
          {summary.isPending && <Loading />}
          {summary.isError && <LoadError onRetry={() => void summary.refetch()} />}
          {summary.data && <SummaryView data={summary.data} />}
        </>
      )}

      {f.view === "cycles" && <CyclesView params={cq} />}
      {f.view === "usecases" && <UseCasesView params={cq} />}

      {f.view === "ops" && (
        <Card title={t("adm.rp.opsTitle")}>
          {ops.isPending && <Loading />}
          {ops.isError && <LoadError onRetry={() => void ops.refetch()} />}
          {ops.data &&
            (ops.data.pages.every((p) => p.items.length === 0) ? (
              <p className={ui.empty}>{t("adm.rp.noOps")}</p>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>{t("adm.rp.colStarted")}</th>
                      <th>{t("adm.rp.colType")}</th>
                      <th>{t("adm.rp.colOutcome")}</th>
                      <th>{t("adm.rp.colStructure")}</th>
                      <th>{t("adm.rp.colChannel")}</th>
                      <th>{t("adm.rp.colData")}</th>
                      <th className={ui.num}>{t("adm.rp.colEvents")}</th>
                      <th className={ui.num}>{t("adm.rp.colCost")}</th>
                      <th className={ui.num}>{t("adm.rp.colCredits")}</th>
                      <th>
                        <span className={ui.srOnly}>{t("adm.rp.detail")}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ops.data.pages.flatMap((p) =>
                      p.items.map((o) => (
                        <tr key={o.id}>
                          <td>{formatDateTime(o.startedAt)}</td>
                          <td>{t(typeKey(o.type))}</td>
                          <td>{t(outcomeKey(o.outcome))}</td>
                          <td>{o.structureName ?? t("adm.rp.unattributed")}</td>
                          <td>{o.channel ? t(channelKey(o.channel)) : t("adm.none")}</td>
                          <td>
                            <Badge tone={o.dataMode === "real" ? "ok" : "muted"}>{o.dataMode === "real" ? t("adm.rp.real") : t("adm.rp.demo")}</Badge>
                          </td>
                          <td className={ui.num}>{o.events}</td>
                          <td className={ui.num}>{formatMicros(o.costMicros)}</td>
                          <td className={ui.num}>{o.credits}</td>
                          <td>
                            <ActionButton variant="tertiary" size="xs" to={`/admin/report/operazioni/${o.id}${f.markup ? `?markup=${encodeURIComponent(f.markup)}` : ""}`}>
                              {t("adm.rp.detail")}
                            </ActionButton>
                          </td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            ))}
          {ops.hasNextPage && (
            <div className={ui.actions}>
              <ActionButton variant="tertiary" size="sm" disabled={ops.isFetchingNextPage} onClick={() => void ops.fetchNextPage()}>
                {t("adm.rp.more")}
              </ActionButton>
            </div>
          )}
        </Card>
      )}

      {f.view === "unattributed" && (
        <Card title={t("adm.rp.poolTitle")} info={t("adm.rp.poolNote")}>
          {pool.isPending && <Loading />}
          {pool.isError && <LoadError onRetry={() => void pool.refetch()} />}
          {pool.data && (
            <>
              <div className={ui.stats}>
                <Stat label={t("adm.rp.colOps")} value={pool.data.operations} />
                <Stat label={t("adm.rp.colCost")} value={formatMicros(pool.data.costMicros)} foot={t("adm.rp.coverage", { n: Math.round(pool.data.coverage * 100) })} />
              </div>
              <h3 className={ui.cardTitle}>{t("adm.rp.byOutcome")}</h3>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.colOutcome")}</th>
                    <th className={ui.num}>{t("adm.rp.count")}</th>
                    <th className={ui.num}>{t("adm.rp.colCost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(pool.data.byOutcome).map(([k, v]) => (
                    <tr key={k}>
                      <td>{t(outcomeKey(k))}</td>
                      <td className={ui.num}>{v.count}</td>
                      <td className={ui.num}>{formatMicros(v.costMicros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Card>
      )}

      {f.view === "quality" && (
        <Card title={t("adm.rp.qMissing")}>
          {quality.isPending && <Loading />}
          {quality.isError && <LoadError onRetry={() => void quality.refetch()} />}
          {quality.data && (
            <div className={ui.stack}>
              {quality.data.missingByProviderReason.length === 0 ? (
                <p className={ui.empty}>{t("adm.rp.qNone")}</p>
              ) : (
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>{t("adm.rp.qProvider")}</th>
                      <th>{t("adm.rp.qReason")}</th>
                      <th className={ui.num}>{t("adm.rp.qCount")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quality.data.missingByProviderReason.map((m) => (
                      <tr key={`${m.provider}${m.reason}`}>
                        <td>{m.provider}</td>
                        <td>{m.reason}</td>
                        <td className={ui.num}>{m.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className={ui.stats}>
                <Stat label={t("adm.rp.qNoContext")} value={quality.data.eventsWithoutContext} />
                <Stat label={t("adm.rp.qOpsCost")} value={formatMicros(quality.data.reconciliation.operationsCostMicros)} />
                <Stat label={t("adm.rp.qEventsCost")} value={formatMicros(quality.data.reconciliation.eventsCostMicros)} />
                <Stat label={t("adm.rp.qDiff")} value={formatMicros(quality.data.reconciliation.diffMicros)} />
              </div>
            </div>
          )}
        </Card>
      )}

      {f.view === "price" && (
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

function SummaryView({ data }: { data: ReportSummary }) {
  const t = useCopy();
  const groupCell = (b: Bucket, g: (typeof GROUPS)[number]) => {
    const v = b.byGroup[g];
    return v ? `${v.count} · ${formatMicros(v.costMicros)}` : t("adm.none");
  };
  const cov = (b: Bucket) => t("adm.rp.coverage", { n: b.completeCostPercent });
  const row = (key: string, name: string, b: Bucket, total = false) => (
    <tr key={key} className={total ? ui.totalRow : undefined}>
      <td>{name}</td>
      <td className={ui.num}>{b.operations}</td>
      <td className={ui.num}>{formatMicros(b.costMicros)}</td>
      <td className={ui.num}>{formatMicros(b.priceMicros)}</td>
      <td className={ui.num}>{b.credits}</td>
      {GROUPS.map((g) => (
        <td key={g} className={ui.num}>
          {groupCell(b, g)}
        </td>
      ))}
    </tr>
  );
  const bars = data.structures.map((s) => ({ id: s.structureId, label: s.name, value: s.costMicros, text: formatMicros(s.costMicros) }));
  const conv: Array<[CopyKey, string]> = [
    ["adm.rp.convGestore", "gestore"],
    ["adm.rp.convPlayer", "player"],
    ["adm.rp.convSystem", "system"],
  ];

  return (
    <div className={ui.stack}>
      <Card title={t("adm.rp.sumTitle")}>
        <p>
          <Badge tone={data.totals.completeCostPercent >= 100 ? "ok" : "warn"}>{cov(data.totals)}</Badge>
        </p>
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{t("adm.rp.colStructure")}</th>
                <th className={ui.num}>{t("adm.rp.colOps")}</th>
                <th className={ui.num}>{t("adm.rp.colCost")}</th>
                <th className={ui.num}>{t("adm.rp.colPrice")}</th>
                <th className={ui.num}>{t("adm.rp.colCredits")}</th>
                {GROUPS.map((g) => (
                  <th key={g} className={ui.num}>
                    {t(GROUP_KEY[g])}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.structures.map((s) => row(s.structureId, s.name, s))}
              {row("total", t("adm.rp.total"), data.totals, true)}
            </tbody>
          </table>
        </div>
      </Card>
      {bars.length > 0 && (
        <Card title={t("adm.rp.barsTitle")}>
          <BarChart bars={bars} label={t("adm.rp.barsLabel")} />
        </Card>
      )}
      <Card title={t("adm.rp.outcomesTitle")}>
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{t("adm.rp.colStructure")}</th>
                <th className={ui.num}>{t("adm.rp.colCompleted")}</th>
                <th className={ui.num}>{t("adm.rp.colNotCompleted")}</th>
                <th className={ui.num}>{t("adm.rp.colNoBooking")}</th>
                <th className={ui.num}>{t("adm.rp.colOpen")}</th>
              </tr>
            </thead>
            <tbody>
              {[...data.structures.map((s) => [s.structureId, s.name, s] as const), ["total", t("adm.rp.total"), data.totals] as const].map(([k, name, b]) => (
                <tr key={k}>
                  <td>{name}</td>
                  <td className={ui.num}>{b.completed}</td>
                  <td className={ui.num}>{b.notCompleted}</td>
                  <td className={ui.num}>{b.noBooking}</td>
                  <td className={ui.num}>{b.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title={t("adm.rp.perBookingTitle")}>
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{t("adm.rp.colStructure")}</th>
                <th className={ui.num}>{t("adm.rp.bookings")}</th>
                <th className={ui.num}>{t("adm.rp.direct")}</th>
                <th className={ui.num}>{t("adm.rp.full")}</th>
              </tr>
            </thead>
            <tbody>
              {[...data.structures.map((s) => [s.structureId, s.name, s.costPerCompletedBooking] as const), ["total", t("adm.rp.total"), data.costPerCompletedBooking] as const].map(([k, name, c]) => (
                <tr key={k}>
                  <td>{name}</td>
                  <td className={ui.num}>{c.bookings}</td>
                  <td className={ui.num}>{c.directMicros === null ? t("adm.none") : formatMicros(c.directMicros)}</td>
                  <td className={ui.num}>{c.fullMicros === null ? t("adm.none") : formatMicros(c.fullMicros)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={ui.small}>{t("adm.rp.fullNote")}</p>
      </Card>
      <Card title={t("adm.rp.convTitle")}>
        <table className={ui.table}>
          <thead>
            <tr>
              <th>{t("adm.rp.colType")}</th>
              <th className={ui.num}>{t("adm.rp.colOps")}</th>
              <th className={ui.num}>{t("adm.rp.colCost")}</th>
              <th className={ui.num}>{t("adm.rp.convCostShare")}</th>
              <th className={ui.num}>{t("adm.rp.convCountShare")}</th>
            </tr>
          </thead>
          <tbody>
            {conv.map(([key, role]) => {
              const c = data.conversations[role];
              return (
                <tr key={role}>
                  <td>{t(key)}</td>
                  <td className={ui.num}>{c?.operations ?? 0}</td>
                  <td className={ui.num}>{formatMicros(c?.costMicros ?? 0)}</td>
                  <td className={ui.num}>{formatPercent(c?.costShare ?? 0)}</td>
                  <td className={ui.num}>{formatPercent(c?.countShare ?? 0)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <Card title={t("adm.rp.poolTitle")}>
        <div className={ui.stats}>
          <Stat label={t("adm.rp.colOps")} value={data.unattributed.operations} />
          <Stat label={t("adm.rp.colCost")} value={formatMicros(data.unattributed.costMicros)} foot={cov(data.unattributed)} />
        </div>
        <p className={ui.small}>{t("adm.rp.poolNote")}</p>
      </Card>
    </div>
  );
}
