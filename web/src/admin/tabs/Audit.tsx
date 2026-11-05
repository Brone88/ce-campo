import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useCopy } from "../../lib/useCopy";
import { adminApi } from "../api";
import { formatDateTime } from "../format";
import { Card, LoadError, Loading, ui } from "../ui";

const PAGE_SIZE = 25;

const show = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  return typeof v === "string" ? v : JSON.stringify(v);
};

/** «prima → dopo» di una modifica: `changes` è `{ campo: [prima, dopo] }`, altrimenti before/after. */
function diffText(changes: unknown, before: unknown, after: unknown, arrow: string): string {
  if (changes && typeof changes === "object") {
    return Object.entries(changes as Record<string, unknown>)
      .map(([k, v]) => (Array.isArray(v) ? `${k}: ${show(v[0])} ${arrow} ${show(v[1])}` : `${k}: ${show(v)}`))
      .join("; ");
  }
  return before !== null || after !== null ? `${show(before)} ${arrow} ${show(after)}` : "";
}

/** Tab «Storico»: audit amministrativo della struttura, in ordine cronologico inverso. */
export function Audit({ structureId }: { structureId: string }) {
  const t = useCopy();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["admin", "audit", structureId, page], queryFn: () => adminApi.audit(structureId, { page, pageSize: PAGE_SIZE }), placeholderData: (p) => p });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;
  const arrow = "→";

  return (
    <Card title={t("adm.au.title")}>
      {q.isPending && <Loading />}
      {q.isError && <LoadError onRetry={() => void q.refetch()} />}
      {q.data &&
        (q.data.items.length === 0 ? (
          <p className={ui.empty}>{t("adm.au.empty")}</p>
        ) : (
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>{t("adm.au.colWhen")}</th>
                  <th>{t("adm.au.colWho")}</th>
                  <th>{t("adm.au.colChange")}</th>
                  <th>{t("adm.au.colDiff")}</th>
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((a) => (
                  <tr key={a.id}>
                    <td>{formatDateTime(a.at)}</td>
                    <td>{a.operator ?? t("adm.none")}</td>
                    <td>{a.type}</td>
                    <td>{diffText(a.changes, a.before, a.after, arrow)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      {pages > 1 && (
        <div className={ui.actions}>
          <ActionButton variant="secondary" className={ui.compact} disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t("adm.pagePrev")}
          </ActionButton>
          <ActionButton variant="secondary" className={ui.compact} disabled={page >= pages} onClick={() => setPage(page + 1)}>
            {t("adm.pageNext")}
          </ActionButton>
        </div>
      )}
      <InfoNote>{t("adm.au.note")}</InfoNote>
    </Card>
  );
}
