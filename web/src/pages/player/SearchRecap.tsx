import { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SearchMode, SearchRequest } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { useVapidPublicKey } from "../../config/ConfigProvider";
import { api, ApiError, errorBody } from "../../core/api";
import { clearDraft, loadDraft, markResume } from "../../core/draft";
import { dayOf, minutesBetween, priceRange, rangeOf } from "../../core/format";
import { ensurePushSubscription } from "../../core/push";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";
import { rowLead } from "../../components/FieldVisual/rowLead";

/** UC03: «Prima di partire». Tutto in sola lettura: la modalità è quella scelta sul modulo (`overrides.mode` della richiesta), «Modifica» torna al modulo. */
export function SearchRecap() {
  const draft = loadDraft();
  if (!draft) return <Navigate to="/prenota/modulo" replace />;
  return <RecapBody request={draft.request} />;
}

function RecapBody({ request }: { request: SearchRequest }) {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const vapid = useVapidPublicKey();
  const [busy, setBusy] = useState(false);
  const [conflictId, setConflictId] = useState<string | null>(null);

  const preview = useQuery({ queryKey: ["preview", request], queryFn: () => api.player.previewSearch(request), placeholderData: keepPreviousData });
  const p = preview.data;
  const effectiveMode: SearchMode = p?.mode ?? request.overrides?.mode ?? "manual";

  const create = async () => {
    setBusy(true);
    try {
      const { search } = await api.player.createSearch(request);
      clearDraft();
      qc.setQueryData(["search", search.id], search);
      void qc.invalidateQueries({ queryKey: ["search", "active"] });
      navigate(`/prenota/ricerca/${search.id}`, { replace: true });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "active_search_exists") setConflictId(errorBody<{ searchId?: string }>(e)?.searchId ?? null);
      else if (code === "verification_required") { markResume(); navigate("/account/verifiche"); }
      else if (code === "no_eligible_fields") toast(t("form.noFields"));
      else toast(t("err.generic"));
    } finally {
      setBusy(false);
    }
  };

  /** Avvio della ricerca: qui (e solo qui) si chiede il permesso push, la prima volta (D4). */
  const start = () => {
    void ensurePushSubscription(vapid);
    void create();
  };

  const replaceActive = async () => {
    if (!conflictId) return;
    setBusy(true);
    try {
      await api.player.cancelSearch(conflictId);
      setConflictId(null);
      await create();
    } catch {
      toast(t("err.generic"));
      setBusy(false);
    }
  };

  const summary = p
    ? t("recap.summary", {
        when: `${dayOf(p.startAt)} · ${rangeOf(p.startAt, p.endAt)}`,
        n: p.criteria.footballType ?? "",
        min: minutesBetween(p.startAt, p.endAt),
        km: p.criteria.radiusKm,
      })
    : "";
  const modeLabel = effectiveMode === "auto" ? t("mode.auto") : t("mode.manual");

  return (
    <PlayerFrame>
      <h1 className={styles.title}>{t("search.recap.prima-di-partire")}</h1>
      <p className={styles.lede}>{summary}</p>

      <FieldBox label={t("mode.title")} value={modeLabel} />

      <div className={form.form}>
        {(p?.list ?? []).map((o, i) => (
          <Row
            key={o.structureId}
            {...rowLead(p?.criteria.footballType, o.photoUrl, i)}
            title={o.structureName}
            subtitle={[i === 0 ? t("search.recap.prima-preferenza-effettiva") : t("search.recap.alternativa"), o.fieldIds.length === 1 ? t("structure.fields.one") : t("structure.fields.many", { n: o.fieldIds.length }), priceRange(o.minPriceCents, o.maxPriceCents)].join(" · ")}
          />
        ))}
        {p && p.list.length === 0 && <InfoNote>{t("form.noFields")}</InfoNote>}
      </div>
      {p && p.excludedStructureIds.length > 0 && <InfoNote>{t("search.recap.excludedStructuresNote")}</InfoNote>}

      <div className={form.form}>
        {p && !p.verification.ok ? (
          <ActionButton onClick={() => { markResume(); navigate("/account/verifiche"); }}>{t("action.completa-le-verifiche")}</ActionButton>
        ) : (
          <ActionButton disabled={busy || !p || p.list.length === 0} onClick={start}>
            {t("search.recap.start")}
          </ActionButton>
        )}
        <ActionButton variant="secondary" disabled={busy} onClick={() => navigate("/prenota/modulo", { state: { fromRecap: true } })}>
          {t("action.modifica")}
        </ActionButton>
      </div>

      <Dialog
        open={conflictId !== null}
        title={t("search.change.vuoi-cambiare-orario")}
        onClose={() => setConflictId(null)}
        actions={
          <>
            <ActionButton disabled={busy} onClick={() => void replaceActive()}>
              {t("action.interrompi-e-prepara-nuova-richiesta")}
            </ActionButton>
            <ActionButton
              variant="secondary"
              onClick={() => {
                const id = conflictId;
                setConflictId(null);
                if (id) navigate(`/prenota/ricerca/${id}`);
              }}
            >
              {t("action.mantieni-la-ricerca-attuale")}
            </ActionButton>
          </>
        }
      >
        <p>{t("search.change.la-nuova-richiesta-avra-un-nuovo-rie")}</p>
      </Dialog>
    </PlayerFrame>
  );
}
