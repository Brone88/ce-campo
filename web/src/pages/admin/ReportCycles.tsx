import { Link } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CYCLE_ITEMS, CYCLE_OUTCOMES, OUT_OF_CYCLE_KINDS, type CycleOutcome } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, type ReportParams } from "../../admin/api";
import { formatDateTime, formatMicros, formatPercent } from "../../admin/format";
import { CHANNELS } from "../../admin/report";
import { Badge, Card, ErrorBox, LoadError, Loading, Stat, ui } from "../../admin/ui";

export const itemKey = (v: string) => `adm.rp.item.${v}` as CopyKey;
export const cycleOutcomeKey = (v: string) => `adm.rp.cyc.${v}` as CopyKey;
/** Canale della verifica: i canali noti hanno un testo, gli altri si mostrano come arrivano. */
export const checkChannelLabel = (t: (k: CopyKey) => string, ch: string) => ((CHANNELS as readonly string[]).includes(ch) ? t(`adm.rp.ch.${ch}` as CopyKey) : ch);

/** Vista «Per prenotazione»: una riga per ciclo, una colonna per voce (docs/07 §11.4, vista 1). */
export function CyclesView({ params }: { params: ReportParams }) {
  const t = useCopy();
  const cycles = useInfiniteQuery({
    queryKey: ["admin", "report", "cycles", params],
    queryFn: ({ pageParam }) => adminApi.reportCycles({ ...params, cursor: pageParam || undefined }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const totals = cycles.data?.pages[0]?.totals;

  return (
    <Card title={t("adm.rp.cyclesTitle")}>
      <InfoNote>{t("adm.rp.cyclesNote")}</InfoNote>
      {cycles.isPending && <Loading />}
      {cycles.isError && <LoadError onRetry={() => void cycles.refetch()} />}
      {cycles.data &&
        (cycles.data.pages.every((p) => p.items.length === 0) ? (
          <p className={ui.empty}>{t("adm.rp.noCycles")}</p>
        ) : (
          <>
            {totals && (
              <div className={ui.stats}>
                <Stat label={t("adm.rp.ucCycles")} value={totals.cycles} />
                <Stat label={t("adm.rp.cTotal")} value={formatMicros(totals.costMicros)} foot={t("adm.rp.coverage", { n: Math.round(totals.coverage * 100) })} />
              </div>
            )}
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.cSearchDate")}</th>
                    <th>{t("adm.rp.colOutcome")}</th>
                    <th>{t("adm.rp.cFinalStructure")}</th>
                    <th className={ui.num}>{t("adm.rp.cTotal")}</th>
                    {CYCLE_ITEMS.map((i) => (
                      <th key={i} className={ui.num}>
                        {t(itemKey(i))}
                      </th>
                    ))}
                    <th className={ui.num}>{t("adm.rp.cOpened")}</th>
                    <th className={ui.num}>{t("adm.rp.cReused")}</th>
                    <th className={ui.num}>{t("adm.rp.cCoverage")}</th>
                    <th>
                      <span className={ui.srOnly}>{t("adm.rp.detail")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cycles.data.pages.flatMap((p) =>
                    p.items.map((c) => (
                      <tr key={c.searchId}>
                        <td>{formatDateTime(c.searchedAt)}</td>
                        <td>
                          {t(cycleOutcomeKey(c.outcome))}
                          {c.lostInArbitration && (
                            <>
                              {" "}
                              <Badge tone="warn">{t("adm.rp.cLost")}</Badge>
                            </>
                          )}
                        </td>
                        <td>{c.structureName ?? t("adm.none")}</td>
                        <td className={ui.num}>{formatMicros(c.costMicros)}</td>
                        {CYCLE_ITEMS.map((i) => (
                          <td key={i} className={ui.num}>
                            {formatMicros(c.items[i] ?? 0)}
                          </td>
                        ))}
                        <td className={ui.num}>{c.checksOpened}</td>
                        <td className={ui.num}>{c.checksReused}</td>
                        <td className={ui.num}>{formatPercent(c.coverage)}</td>
                        <td>
                          <Link className={ui.segment} to={`/admin/report/cicli/${c.searchId}`}>
                            {t("adm.rp.detail")}
                          </Link>
                        </td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
          </>
        ))}
      {cycles.hasNextPage && (
        <div className={ui.actions}>
          <ActionButton variant="secondary" className={ui.compact} disabled={cycles.isFetchingNextPage} onClick={() => void cycles.fetchNextPage()}>
            {t("adm.rp.moreCycles")}
          </ActionButton>
        </div>
      )}
    </Card>
  );
}

/** Vista «Per caso d'uso»: per voce, per esito e righe «fuori ciclo» (docs/07 §11.4, vista 3). */
export function UseCasesView({ params }: { params: ReportParams }) {
  const t = useCopy();
  const q = useQuery({ queryKey: ["admin", "report", "use-cases", params], queryFn: () => adminApi.reportUseCases(params) });
  const money = (v: number | null) => (v === null ? t("adm.none") : formatMicros(v));
  const d = q.data;
  const outcomes = d ? [...d.byOutcome].sort((a, b) => CYCLE_OUTCOMES.indexOf(a.outcome as CycleOutcome) - CYCLE_OUTCOMES.indexOf(b.outcome as CycleOutcome)) : [];
  const outOfCycle = d ? OUT_OF_CYCLE_KINDS.filter((k) => k !== "other_cycles").map((k) => d.outOfCycle.find((r) => r.kind === k)).filter((r): r is NonNullable<typeof r> => !!r) : [];

  const otherCycles = d?.outOfCycle.find((r) => r.kind === "other_cycles");
  return (
    <div className={ui.stack}>
      {q.isPending && <Loading />}
      {q.isError && <LoadError onRetry={() => void q.refetch()} />}
      {d && (
        <>
          <Card title={t("adm.rp.ucItemTitle")}>
            <div className={ui.stats}>
              <Stat label={t("adm.rp.ucCycles")} value={d.cycles} />
              <Stat label={t("adm.rp.ucLost")} value={d.lostInArbitration} />
              <Stat label={t("adm.rp.ucReused")} value={d.reusedChecks} />
            </div>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.ucItem")}</th>
                    <th className={ui.num}>{t("adm.rp.ucCycles")}</th>
                    <th className={ui.num}>{t("adm.rp.ucTotal")}</th>
                    <th className={ui.num}>{t("adm.rp.ucAvg")}</th>
                    <th className={ui.num}>{t("adm.rp.ucMedian")}</th>
                    <th className={ui.num}>{t("adm.rp.ucMin")}</th>
                    <th className={ui.num}>{t("adm.rp.ucMax")}</th>
                    <th className={ui.num}>{t("adm.rp.ucCoverage")}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.byItem.map((r) => {
                    const channels = Object.entries(r.byChannel);
                    return (
                      <tr key={r.item}>
                        <td>
                          {t(itemKey(r.item))}
                          {channels.length > 0 && <span className={ui.small}>{` · ${channels.map(([ch, v]) => `${checkChannelLabel(t, ch)} ${formatMicros(v)}`).join(" · ")}`}</span>}
                        </td>
                        <td className={ui.num}>{r.cycles}</td>
                        <td className={ui.num}>{formatMicros(r.costMicros)}</td>
                        <td className={ui.num}>{money(r.avgMicros)}</td>
                        <td className={ui.num}>{money(r.medianMicros)}</td>
                        <td className={ui.num}>{money(r.minMicros)}</td>
                        <td className={ui.num}>{money(r.maxMicros)}</td>
                        <td className={ui.num}>{formatPercent(r.coverage)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
          <Card title={t("adm.rp.ucOutcomeTitle")}>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.colOutcome")}</th>
                    <th className={ui.num}>{t("adm.rp.ucCycles")}</th>
                    <th className={ui.num}>{t("adm.rp.ucOutcomeAvg")}</th>
                    <th className={ui.num}>{t("adm.rp.ucOutcomeMedian")}</th>
                    {CYCLE_ITEMS.map((i) => (
                      <th key={i} className={ui.num}>{`${t("adm.rp.ucAvgByItem")}: ${t(itemKey(i))}`}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {outcomes.map((r) => (
                    <tr key={r.outcome}>
                      <td>{t(cycleOutcomeKey(r.outcome))}</td>
                      <td className={ui.num}>{r.cycles}</td>
                      <td className={ui.num}>{money(r.avgMicros)}</td>
                      <td className={ui.num}>{money(r.medianMicros)}</td>
                      {CYCLE_ITEMS.map((i) => (
                        <td key={i} className={ui.num}>
                          {formatMicros(r.avgByItem[i] ?? 0)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          {outOfCycle.length > 0 && (
            <Card title={t("adm.rp.ucOutTitle")}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.colType")}</th>
                    <th className={ui.num}>{t("adm.rp.colOps")}</th>
                    <th className={ui.num}>{t("adm.rp.colCost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {outOfCycle.map((r) => (
                    <tr key={r.kind}>
                      <td>{`${t("adm.rp.cOutOfCycle")} · ${t(`adm.rp.oc.${r.kind}` as CopyKey)}`}</td>
                      <td className={ui.num}>{r.operations}</td>
                      <td className={ui.num}>{formatMicros(r.costMicros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          {otherCycles && (
            <Card title={t("adm.rp.oc.other_cycles")}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.colType")}</th>
                    <th className={ui.num}>{t("adm.rp.colOps")}</th>
                    <th className={ui.num}>{t("adm.rp.colCost")}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{t("adm.rp.oc.other_cycles")}</td>
                    <td className={ui.num}>{otherCycles.operations}</td>
                    <td className={ui.num}>{formatMicros(otherCycles.costMicros)}</td>
                  </tr>
                </tbody>
              </table>
            </Card>
          )}
          <Card title={t("adm.rp.ucRecon")}>
            {d.reconciliation.diffMicros !== 0 && <ErrorBox>{t("adm.rp.ucReconWarn")}</ErrorBox>}
            <div className={ui.stats}>
              <Stat label={t("adm.rp.ucReconPeriod")} value={formatMicros(d.reconciliation.periodMicros)} />
              <Stat label={t("adm.rp.ucReconOut")} value={formatMicros(d.reconciliation.outOfCycleMicros)} />
              <Stat label={t("adm.rp.ucReconInView")} value={formatMicros(d.reconciliation.cyclesInPeriodMicros)} />
              <Stat label={t("adm.rp.ucReconOther")} value={formatMicros(d.reconciliation.otherCyclesMicros)} />
              <Stat label={t("adm.rp.ucReconDiff")} value={formatMicros(d.reconciliation.diffMicros)} />
              <Stat
                label={t("adm.rp.ucReconCoverage")}
                value={d.reconciliation.periodMissingEvents}
                foot={t("adm.rp.ucReconCoverageOf", { n: d.reconciliation.periodEvents })}
              />
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
