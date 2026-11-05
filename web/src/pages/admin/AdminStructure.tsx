import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useCopy } from "../../lib/useCopy";
import type { CopyKey } from "../../copy/it";
import { adminApi, errorInfo } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { statusKey, statusTone } from "../../admin/labels";
import { Audit } from "../../admin/tabs/Audit";
import { Availability } from "../../admin/tabs/Availability";
import { Cancellation } from "../../admin/tabs/Cancellation";
import { CallWindows } from "../../admin/tabs/CallWindows";
import { Contacts } from "../../admin/tabs/Contacts";
import { Fields } from "../../admin/tabs/Fields";
import { Overview } from "../../admin/tabs/Overview";
import { Registry } from "../../admin/tabs/Registry";
import { Badge, Heading, LoadError, Loading, Tabs } from "../../admin/ui";

export const TABS = ["panoramica", "anagrafica", "campi", "contatti", "reperibilita", "disdette", "disponibilita", "storico"] as const;
type Tab = (typeof TABS)[number];

/** /admin/strutture/:id?tab=… — scheda a tab (docs/06 §4.3). */
export function AdminStructure() {
  const t = useCopy();
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const requested = params.get("tab");
  const tab: Tab = (TABS as readonly string[]).includes(requested ?? "") ? (requested as Tab) : "panoramica";

  const q = useQuery({ queryKey: ["admin", "structure", id], queryFn: () => adminApi.structure(id), retry: false });

  return (
    <AdminLayout>
      {q.isPending && <Loading />}
      {q.isError && (errorInfo(q.error).status === 404 ? <Heading title={t("adm.detail.notFound")} /> : <LoadError onRetry={() => void q.refetch()} />)}
      {q.data && (
        <>
          <Heading
            eyebrow={t("adm.detail.eyebrow", { city: q.data.structure.city ?? "" })}
            title={q.data.structure.name}
            lede={[
              [q.data.structure.street, q.data.structure.streetNumber].filter(Boolean).join(" "),
              [q.data.structure.postalCode, q.data.structure.city].filter(Boolean).join(" "),
            ]
              .filter(Boolean)
              .join(" · ")}
            badge={
              <p>
                <Badge tone={statusTone(q.data.structure.status)}>{t(statusKey(q.data.structure.status))}</Badge>
              </p>
            }
          />
          <Tabs current={tab} label={t("adm.tab.label")} tabs={TABS.map((x) => ({ id: x, label: t(`adm.tab.${x}` as CopyKey), to: `/admin/strutture/${id}?tab=${x}` }))} />
          {tab === "panoramica" && <Overview detail={q.data} />}
          {tab === "anagrafica" && <Registry key={q.data.structure.version} structure={q.data.structure} />}
          {tab === "campi" && <Fields structureId={id} fields={q.data.fields} />}
          {tab === "contatti" && <Contacts structure={q.data.structure} />}
          {tab === "reperibilita" && <CallWindows key={JSON.stringify(q.data.callWindows)} structureId={id} view={q.data.callWindows} />}
          {tab === "disdette" && <Cancellation key={q.data.structure.version} structure={q.data.structure} />}
          {tab === "disponibilita" && <Availability structureId={id} />}
          {tab === "storico" && <Audit structureId={id} />}
        </>
      )}
    </AdminLayout>
  );
}
