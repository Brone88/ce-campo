import { useMemo, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SearchMode, SearchRequest } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { StructureList, type StructureListItem } from "../../components/StructureList/StructureList";
import { useToast } from "../../components/Toast/Toast";
import { useFeatures, useVapidPublicKey } from "../../config/ConfigProvider";
import { api, ApiError, errorBody } from "../../core/api";
import { clearDraft, loadDraft, markResume, saveDraft } from "../../core/draft";
import { dayOf, minutesBetween, priceRange, rangeOf } from "../../core/format";
import { ensurePushSubscription } from "../../core/push";
import { applyVisible, choiceFromOverrides, reconcile, seedChoice, visibleStructures, withChoice, withoutStructures, type StructureChoice } from "../../core/structureChoice";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

/**
 * UC03: «Prima di partire». La modalità è quella scelta sul modulo (`overrides.mode` della richiesta) e «Modifica» torna al modulo;
 * le strutture si ordinano e si spuntano anche qui (come nel modulo), con la scelta salvata nella bozza.
 */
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
  const editableStructures = useFeatures().perSearchStructures;
  const [busy, setBusy] = useState(false);
  /** Ordine e spunte di questa ricerca, dalla bozza; null = quelle del profilo. */
  const [choice, setChoice] = useState<StructureChoice | null>(() => (editableStructures ? choiceFromOverrides(request.overrides) : null));
  const [conflictId, setConflictId] = useState<string | null>(null);

  // l'anteprima dipende solo da criteri e profilo: la scelta delle strutture sta fuori dalla chiave
  const previewRequest = useMemo(() => withoutStructures(request), [request]);
  const preview = useQuery({ queryKey: ["preview", previewRequest], queryFn: () => api.player.previewSearch(previewRequest), placeholderData: keepPreviousData });
  const p = preview.data;
  const current = useMemo(() => (p ? reconcile(choice ?? seedChoice(p.fullOrder, p.excludedStructureIds), p.fullOrder) : null), [p, choice]);
  const items = useMemo<StructureListItem[]>(() => {
    if (!p || !current) return [];
    const byId = new Map(p.candidates.map((c) => [c.structureId, c]));
    const ft = p.criteria.footballType;
    return visibleStructures(current, p.candidates.map((c) => c.structureId))
      .filter((v) => editableStructures || v.checked)
      .map((v) => {
        const c = byId.get(v.id)!;
        return {
          id: c.structureId,
          title: c.structureName,
          meta: [c.fieldIds.length === 1 ? t("structure.fields.one") : t("structure.fields.many", { n: c.fieldIds.length }), priceRange(c.minPriceCents, c.maxPriceCents)].join(" · "),
          ...(ft != null ? { visual: { footballType: ft, photoUrl: c.photoUrl } } : {}),
          checked: v.checked,
        };
      });
  }, [p, current, editableStructures, t]);
  const noneSelected = items.length > 0 && !items.some((it) => it.checked);
  const someOff = items.some((it) => !it.checked);
  // la richiesta vera: con ordine e spunte scelti qui o sul modulo (la bozza torna al modulo con «Modifica»)
  const finalRequest = useMemo(() => withChoice(request, editableStructures ? choice : null), [request, choice, editableStructures]);
  const onChoose = (next: StructureListItem[]) => {
    if (!current) return;
    const nextChoice = applyVisible(current, next.map((x) => ({ id: x.id, checked: x.checked })));
    setChoice(nextChoice);
    saveDraft({ request: withChoice(request, nextChoice) });
  };
  const effectiveMode: SearchMode = p?.mode ?? request.overrides?.mode ?? "manual";

  const create = async () => {
    setBusy(true);
    try {
      const { search } = await api.player.createSearch(finalRequest);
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
        {items.length > 0 && (
          <h2 className={styles.listTitle}>
            {t("search.structures.title")}
            {editableStructures && (
              <InfoTip title={t("search.structures.title")}>
                {t("search.structures.hint")}
                {someOff && ` ${t("search.recap.excludedStructuresNote")}`}
              </InfoTip>
            )}
          </h2>
        )}
        <StructureList
          items={items}
          onChange={onChoose}
          labels={{ first: t("search.recap.prima-preferenza-effettiva"), other: t("search.recap.alternativa"), excluded: t("search.structures.excluded") }}
          readOnly={!editableStructures}
        />
        {p && items.length === 0 && <InfoNote>{t("form.noFields")}</InfoNote>}
        {noneSelected && <InfoNote>{t("search.structures.noneSelected")}</InfoNote>}
      </div>

      <div className={form.form}>
        {p && !p.verification.ok ? (
          <ActionButton onClick={() => { markResume(); navigate("/account/verifiche"); }}>{t("action.completa-le-verifiche")}</ActionButton>
        ) : (
          <ActionButton disabled={busy || !p || items.length === 0 || noneSelected} onClick={start}>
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
