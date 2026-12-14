import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PLAYER_PLANS, type PlayerPlan } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { formatDateTime } from "../../admin/format";
import { Badge, Card, ErrorBox, Heading, LoadError, Loading, ui } from "../../admin/ui";

const PAGE_SIZE = 50;
const PLAN_KEY: Record<PlayerPlan, CopyKey> = { trial: "adm.pl.plan.trial", free: "adm.pl.plan.free", paid: "adm.pl.plan.paid" };
const PLAN_TONE: Record<PlayerPlan, "warn" | "muted" | "ok"> = { trial: "warn", free: "muted", paid: "ok" };

/** /admin/giocatori: piano di ogni giocatore, con cambio a mano (Trello #115). */
export function AdminPlayers() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const h = setTimeout(() => {
      setTerm(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(h);
  }, [search]);

  const q = useQuery({
    queryKey: ["admin", "players", term, page],
    queryFn: () => adminApi.players({ q: term || undefined, offset: (page - 1) * PAGE_SIZE }),
    placeholderData: (prev) => prev,
  });
  const change = useMutation({
    mutationFn: (v: { id: string; plan: PlayerPlan }) => adminApi.setPlayerPlan(v.id, v.plan),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin", "players"] });
      toast(t("adm.pl.saved"));
    },
  });
  const data = q.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <AdminLayout>
      <Heading eyebrow={t("adm.pl.eyebrow")} title={t("adm.pl.title")} lede={t("adm.pl.lede")} />
      {q.isError && <LoadError onRetry={() => void q.refetch()} />}
      {q.isPending && <Loading />}
      {change.isError && <ErrorBox>{t("adm.loadError")}</ErrorBox>}
      {data && (
        <Card>
          <div className={ui.filterbar}>
            <FieldBox label={t("adm.pl.searchLabel")}>
              {(id) => <FieldInput id={id} type="search" placeholder={t("adm.pl.search")} value={search} onChange={(e) => setSearch(e.target.value)} />}
            </FieldBox>
          </div>
          {data.players.length === 0 ? (
            <p className={ui.empty}>{t("adm.pl.empty")}</p>
          ) : (
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.pl.colPlayer")}</th>
                    <th>{t("adm.pl.colContacts")}</th>
                    <th>{t("adm.pl.colPlan")}</th>
                    <th>{t("adm.pl.colTrialEnd")}</th>
                    <th>{t("adm.pl.colChange")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.players.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name ?? ""}</td>
                      <td>{[p.email, p.phoneE164].filter(Boolean).join(" · ")}</td>
                      <td>
                        <Badge tone={PLAN_TONE[p.plan]}>{t(PLAN_KEY[p.plan])}</Badge>
                      </td>
                      <td>{p.trialEndsAt ? formatDateTime(p.trialEndsAt) : t("adm.pl.noTrial")}</td>
                      <td>
                        <FieldSelect aria-label={t("adm.pl.planOf", { name: p.name ?? p.email ?? p.phoneE164 ?? "" })} value={p.plan} disabled={change.isPending} onChange={(e) => change.mutate({ id: p.id, plan: e.target.value as PlayerPlan })}>
                          {PLAYER_PLANS.map((v) => (
                            <option key={v} value={v}>
                              {t(PLAN_KEY[v])}
                            </option>
                          ))}
                        </FieldSelect>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className={ui.actions}>
              <ActionButton variant="tertiary" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t("adm.pagePrev")}
              </ActionButton>
              <ActionButton variant="tertiary" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                {t("adm.pageNext")}
              </ActionButton>
            </div>
          )}
        </Card>
      )}
    </AdminLayout>
  );
}
