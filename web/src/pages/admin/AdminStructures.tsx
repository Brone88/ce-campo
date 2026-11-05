import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useBrand } from "../../config/ConfigProvider";
import { useCopy } from "../../lib/useCopy";
import { adminApi } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { checkKey, list, STATUSES, statusKey, statusTone } from "../../admin/labels";
import { Badge, Card, Heading, LoadError, Loading, Stat, ui } from "../../admin/ui";

const PAGE_SIZE = 25;

/** /admin: statistiche e elenco filtrabile delle strutture (docs/06 §4.2). */
export function AdminStructures() {
  const t = useCopy();
  const { serviceName } = useBrand();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);

  const q = useQuery({
    queryKey: ["admin", "structures", search, status, page],
    queryFn: () => adminApi.structures({ q: search || undefined, status: status || undefined, page, pageSize: PAGE_SIZE }),
    placeholderData: (prev) => prev,
  });
  const data = q.data;
  const by = data?.stats.byStatus ?? {};
  const todo = data?.stats.toComplete;
  const todoReason = todo?.firstReason === "operational_authorization" ? "adm.list.todoAuth" : todo?.firstReason ? checkKey(todo.firstReason) : null;
  const count = (kind: "Active" | "Suspended" | "Draft", n: number) => t(`adm.list.foot${kind}${n === 1 ? "One" : ""}`, { n });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <AdminLayout>
      <Heading
        eyebrow={t("adm.list.eyebrow", { serviceName })}
        title={t("adm.list.title")}
        lede={t("adm.list.lede")}
        actions={
          <ActionButton to="/admin/strutture/nuova" className={ui.compact}>
            {t("adm.list.new")}
          </ActionButton>
        }
      />
      {q.isError && <LoadError onRetry={() => void q.refetch()} />}
      {q.isPending && <Loading />}
      {data && (
        <>
          <div className={ui.stats}>
            <Stat
              label={t("adm.list.statTotal")}
              value={data.stats.total}
              unit={t("adm.list.statTotalUnit")}
              foot={[count("Active", by.active ?? 0), count("Suspended", by.suspended ?? 0), count("Draft", by.draft ?? 0)].join(" · ")}
            />
            <Stat
              label={t("adm.list.statFields")}
              value={data.stats.fields}
              unit={t("adm.list.statFieldsUnit")}
              foot={t("adm.list.statFieldsFoot", { types: list(data.stats.footballTypes.map(String)) })}
            />
            <Stat
              label={t("adm.list.statTodo")}
              value={todo?.count ?? 0}
              unit={todo?.count === 1 ? t("adm.list.statTodoUnit") : t("adm.list.statTodoUnitPlural")}
              foot={todo?.count ? (todoReason ? t(todoReason) : undefined) : t("adm.list.statTodoNone")}
            />
          </div>
          <Card>
            <div className={ui.filterbar}>
              <FieldBox label={t("adm.list.searchLabel")}>
                {(id) => (
                  <FieldInput
                    id={id}
                    type="search"
                    placeholder={t("adm.list.search")}
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                  />
                )}
              </FieldBox>
              <FieldBox label={t("adm.list.filterLabel")}>
                {(id) => (
                  <FieldSelect
                    id={id}
                    value={status}
                    onChange={(e) => {
                      setStatus(e.target.value);
                      setPage(1);
                    }}
                  >
                    <option value="">{t("adm.list.allStates")}</option>
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {t(statusKey(s))}
                      </option>
                    ))}
                  </FieldSelect>
                )}
              </FieldBox>
            </div>
            {data.items.length === 0 ? (
              <p className={ui.empty}>{t("adm.list.empty")}</p>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>{t("adm.list.colName")}</th>
                      <th>{t("adm.list.colPlace")}</th>
                      <th className={ui.num}>{t("adm.list.colFields")}</th>
                      <th>{t("adm.list.colTypes")}</th>
                      <th>{t("adm.list.colState")}</th>
                      <th>
                        <span className={ui.srOnly}>{t("adm.list.colActions")}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((s) => (
                      <tr key={s.id}>
                        <td>{s.name}</td>
                        <td>{[s.city, s.address].filter(Boolean).join(" · ")}</td>
                        <td className={ui.num}>{s.fieldCount}</td>
                        <td>{s.footballTypes.join(" · ")}</td>
                        <td>
                          <Badge tone={statusTone(s.status)}>{t(statusKey(s.status))}</Badge>
                        </td>
                        <td>
                          <Link to={`/admin/strutture/${s.id}`} className={ui.segment}>
                            {t("adm.open")}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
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
          </Card>
          <div className={ui.actions}>
            <InfoNote>
              <b>{t("adm.list.noteTitle")}</b> {t("adm.list.noteBody")}
            </InfoNote>
          </div>
        </>
      )}
    </AdminLayout>
  );
}
