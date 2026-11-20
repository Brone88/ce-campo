import { ActionButton } from "../../components/ActionButton/ActionButton";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { formatDateTime, formatMicros } from "../../admin/format";
import { Badge, Card, Heading, Line, LoadError, Loading, ui } from "../../admin/ui";

/** /admin/report/operazioni/:id — intestazione e timeline degli eventi di un'operazione (docs/07 §7, schermata 6). */
export function AdminOperation() {
  const t = useCopy();
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const markup = params.get("markup") ?? undefined;
  const q = useQuery({ queryKey: ["admin", "report", "operation", id, markup], queryFn: () => adminApi.reportOperation(id, markup), retry: false });
  const op = q.data?.operation;
  const links = op ? Object.entries(op.links).filter(([, v]) => v) : [];

  return (
    <AdminLayout>
      <p>
        <ActionButton variant="tertiary" size="xs" to="/admin/report?vista=ops">
          {t("adm.rp.opBack")}
        </ActionButton>
      </p>
      {q.isPending && <Loading />}
      {q.isError && <LoadError onRetry={() => void q.refetch()} />}
      {op && q.data && (
        <>
          <Heading
            eyebrow={t("adm.rp.opTitle")}
            title={t(`adm.rp.type.${op.type}` as CopyKey)}
            lede={[t(`adm.rp.outcome.${op.outcome}` as CopyKey), op.structureName ?? t("adm.rp.unattributed")].join(" · ")}
          />
          <Card>
            <Line label={t("adm.rp.colStarted")}>{formatDateTime(op.startedAt)}</Line>
            <Line label={t("adm.rp.opDuration")}>{op.durationMs === null ? t("adm.none") : `${Math.round(op.durationMs / 1000)} s`}</Line>
            <Line label={t("adm.rp.colChannel")}>{op.channel ? t(`adm.rp.ch.${op.channel}` as CopyKey) : t("adm.none")}</Line>
            <Line label={t("adm.rp.colData")}>
              <Badge tone={op.dataMode === "real" ? "ok" : "muted"}>{op.dataMode === "real" ? t("adm.rp.real") : t("adm.rp.demo")}</Badge>
            </Line>
            <Line label={t("adm.rp.colCost")}>{formatMicros(op.costMicros)}</Line>
            <Line label={t("adm.rp.colPrice")}>{formatMicros(op.priceMicros)}</Line>
            <Line label={t("adm.rp.colCredits")}>{op.credits}</Line>
            <Line label={t("adm.rp.opLinks")}>{links.length ? links.map(([k, v]) => `${k}: ${v}`).join(" · ") : t("adm.none")}</Line>
          </Card>
          <br />
          <Card title={t("adm.rp.timeline")}>
            {q.data.timeline.length === 0 ? (
              <p className={ui.empty}>{t("adm.rp.noEvents")}</p>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>{t("adm.rp.tlAt")}</th>
                      <th>{t("adm.rp.tlProvider")}</th>
                      <th>{t("adm.rp.tlMetric")}</th>
                      <th className={ui.num}>{t("adm.rp.tlQty")}</th>
                      <th>{t("adm.rp.tlPrice")}</th>
                      <th className={ui.num}>{t("adm.rp.tlCost")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.data.timeline.map((e) => (
                      <tr key={e.id}>
                        <td>{formatDateTime(e.at)}</td>
                        <td>{e.provider}</td>
                        <td>{[e.metric, e.model].filter(Boolean).join(" · ")}</td>
                        <td className={ui.num}>{`${e.quantity} ${e.unit}`}</td>
                        <td>{e.priceVersion ?? t("adm.none")}</td>
                        <td className={ui.num}>
                          {e.missing ? <Badge tone="warn">{`${t("adm.rp.missing")}${e.missingReason ? ` · ${e.missingReason}` : ""}`}</Badge> : e.costMicros === null ? t("adm.none") : formatMicros(e.costMicros)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </AdminLayout>
  );
}
