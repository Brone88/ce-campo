import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type ContactChannel, type Structure } from "../api";
import { Badge, Card, ErrorBox, LoadError, Loading, ui } from "../ui";

/** Tab «Contatti»: un solo canale preferito (solo se verificato) più il telefono come fallback. Nessuna cascata. */
export function Contacts({ structure }: { structure: Structure }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin", "contacts", structure.id], queryFn: () => adminApi.contacts(structure.id) });
  const [started, setStarted] = useState<string | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["admin"] });
  const prefer = useMutation({
    mutationFn: (c: ContactChannel["provider"]) => adminApi.setPreferred(structure.id, c),
    onSuccess: async () => {
      await refresh();
      toast(t("adm.ct.mainSaved"));
    },
  });
  const link = useMutation({
    mutationFn: (c: ContactChannel["provider"]) => adminApi.linkChannel(structure.id, c),
    onSuccess: async (r) => {
      const hint = [r.code, r.linkUrl, r.url].find((v): v is string => typeof v === "string");
      setStarted(hint ? `${t("adm.ct.linkStarted")} ${t("adm.ct.code")}: ${hint}` : t("adm.ct.linkStarted"));
      await refresh();
    },
  });

  if (q.isPending) return <Loading />;
  if (q.isError) return <LoadError onRetry={() => void q.refetch()} />;
  const c = q.data;
  const noManager = !c.managerUserId && !structure.managerUserId;
  const err = prefer.isError ? errorInfo(prefer.error) : link.isError ? errorInfo(link.error) : null;

  return (
    <Card title={t("adm.ct.title")}>
      {c.dryRun && <p className={ui.small}>{t("adm.ct.dryRun")}</p>}
      {noManager && <InfoNote>{t("adm.ct.noManager")}</InfoNote>}
      <div className={ui.tableWrap}>
        <table className={ui.table}>
          <tbody>
            {c.channels.map((ch) => (
              <tr key={ch.provider}>
                <td>
                  <b>{t(`adm.ct.${ch.provider}`)}</b>
                  <br />
                  <span className={ui.small}>{ch.address ?? t("adm.ct.none")}</span>
                </td>
                <td>
                  {structure.operationalAuthorizationAt && <Badge tone="ok">{t("adm.ct.authorized")}</Badge>} {ch.linked && <Badge tone="ok">{t("adm.ct.enabled")}</Badge>}{" "}
                  <Badge tone={ch.verified ? "ok" : "warn"}>{ch.verified ? t("adm.ct.verified") : t("adm.ct.toVerify")}</Badge> {ch.isPreferred && <Badge>{t("adm.ct.main")}</Badge>}
                </td>
                <td>
                  {!ch.linked && (
                    <button type="button" className={ui.segment} disabled={noManager} onClick={() => link.mutate(ch.provider)}>
                      {t("adm.ct.link")}
                    </button>
                  )}
                  {ch.linked && !ch.verified && (
                    <button type="button" className={ui.segment} onClick={() => link.mutate(ch.provider)}>
                      {t("adm.ct.relink")}
                    </button>
                  )}
                  {ch.verified && !ch.isPreferred && (
                    <button type="button" className={ui.segment} onClick={() => prefer.mutate(ch.provider)}>
                      {t("adm.ct.makeMain")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            <tr>
              <td>
                <b>{t("adm.ct.phone")}</b>
                <br />
                <span className={ui.small}>{c.phone.number ?? t("adm.ct.none")}</span>
              </td>
              <td>
                <Badge tone={c.phone.verified ? "ok" : "warn"}>{c.phone.verified ? t("adm.ct.fallback") : t("adm.ct.fallbackToVerify")}</Badge>
              </td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      {started && <p role="status">{started}</p>}
      {err && <ErrorBox>{err.message ?? t("adm.loadError")}</ErrorBox>}
      <InfoNote>{t("adm.ct.note")}</InfoNote>
    </Card>
  );
}
