import { ActionButton } from "../../components/ActionButton/ActionButton";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { formatDateTime, formatMicros, formatPercent } from "../../admin/format";
import { Badge, Card, Heading, Line, LoadError, Loading, ui } from "../../admin/ui";
import { checkChannelLabel, cycleOutcomeKey, itemKey } from "./ReportCycles";

/** /admin/report/cicli/:searchId — albero delle operazioni del ciclo e eventi per voce (docs/07 §11.4, vista 2). */
export function AdminCycle() {
  const t = useCopy();
  const { searchId = "" } = useParams();
  const q = useQuery({ queryKey: ["admin", "report", "cycle", searchId], queryFn: () => adminApi.reportCycle(searchId), retry: false });
  const c = q.data?.cycle;

  return (
    <AdminLayout>
      <p>
        <ActionButton variant="tertiary" size="xs" to="/admin/report?vista=cycles">
          {t("adm.rp.opBack")}
        </ActionButton>
      </p>
      {q.isPending && <Loading />}
      {q.isError && <LoadError onRetry={() => void q.refetch()} />}
      {c && q.data && (
        <>
          <Heading eyebrow={t("adm.rp.cDetailTitle")} title={t(cycleOutcomeKey(c.outcome))} lede={[formatDateTime(c.searchedAt), c.structureName].filter(Boolean).join(" · ")} badge={c.lostInArbitration ? <Badge tone="warn">{t("adm.rp.cLost")}</Badge> : undefined} />
          <Card>
            <Line label={t("adm.rp.cTotal")}>{formatMicros(c.costMicros)}</Line>
            <Line label={t("adm.rp.cCoverage")}>{formatPercent(c.coverage)}</Line>
            <Line label={t("adm.rp.cOpened")}>{c.checksOpened}</Line>
            <Line label={t("adm.rp.cReused")}>{c.checksReused}</Line>
          </Card>
          <br />
          <Card title={t("adm.rp.cTree")}>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.colType")}</th>
                    <th>{t("adm.rp.colOutcome")}</th>
                    <th>{t("adm.rp.colStructure")}</th>
                    <th>{t("adm.rp.colStarted")}</th>
                    <th className={ui.num}>{t("adm.rp.colEvents")}</th>
                    <th className={ui.num}>{t("adm.rp.colCost")}</th>
                    <th>
                      <span className={ui.srOnly}>{t("adm.rp.detail")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.operations.map((o) => (
                    <tr key={o.id}>
                      <td style={{ paddingInlineStart: `${0.75 + o.depth * 1.25}rem` }}>{t(`adm.rp.type.${o.type}` as CopyKey)}</td>
                      <td>{t(`adm.rp.outcome.${o.outcome}` as CopyKey)}</td>
                      <td>{o.structureName ?? t("adm.none")}</td>
                      <td>{formatDateTime(o.startedAt)}</td>
                      <td className={ui.num}>{o.events}</td>
                      <td className={ui.num}>{formatMicros(o.costMicros)}</td>
                      <td>
                        <ActionButton variant="tertiary" size="xs" to={`/admin/report/operazioni/${o.id}`}>
                          {t("adm.rp.detail")}
                        </ActionButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <br />
          {q.data.groups.map((g) => (
            <Card key={g.item} title={`${t(itemKey(g.item))} · ${formatMicros(g.costMicros)}`}>
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>{t("adm.rp.tlAt")}</th>
                      <th>{t("adm.rp.colType")}</th>
                      <th>{t("adm.rp.tlProvider")}</th>
                      <th>{t("adm.rp.tlMetric")}</th>
                      <th className={ui.num}>{t("adm.rp.tlQty")}</th>
                      <th>{t("adm.rp.cChannel")}</th>
                      <th className={ui.num}>{t("adm.rp.tlCost")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.events.map((e) => (
                      <tr key={e.id}>
                        <td>{formatDateTime(e.at)}</td>
                        <td>{t(`adm.rp.type.${e.operationType}` as CopyKey)}</td>
                        <td>{e.provider}</td>
                        <td>{e.metric}</td>
                        <td className={ui.num}>{`${e.quantity} ${e.unit}`}</td>
                        <td>{e.channel ? checkChannelLabel(t, e.channel) : t("adm.none")}</td>
                        <td className={ui.num}>
                          {e.missing ? <Badge tone="warn">{`${t("adm.rp.missing")}${e.missingReason ? ` · ${e.missingReason}` : ""}`}</Badge> : e.costMicros === null ? t("adm.none") : formatMicros(e.costMicros)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
          {q.data.reusedChecks.length > 0 && (
            <Card title={t("adm.rp.cReusedTitle")}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.rp.cReusedCheck")}</th>
                    <th>{t("adm.rp.colStructure")}</th>
                    <th>{t("adm.rp.cChannel")}</th>
                    <th className={ui.num}>{t("adm.rp.colCost")}</th>
                    <th>
                      <span className={ui.srOnly}>{t("adm.rp.detail")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.reusedChecks.map((r) => (
                    <tr key={r.checkId}>
                      <td>{t("adm.rp.cReusedCheck")}</td>
                      <td>{r.structureName ?? t("adm.none")}</td>
                      <td>{r.channel ? checkChannelLabel(t, r.channel) : t("adm.none")}</td>
                      <td className={ui.num}>{formatMicros(0)}</td>
                      <td>
                        {r.openedBySearchId && (
                          <ActionButton variant="tertiary" size="xs" to={`/admin/report/cicli/${r.openedBySearchId}`}>
                            {t("adm.rp.detail")}
                          </ActionButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </>
      )}
    </AdminLayout>
  );
}
