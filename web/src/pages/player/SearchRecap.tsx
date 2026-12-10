import { useEffect, useMemo, useState } from "react";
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
import { useVapidPublicKey } from "../../config/ConfigProvider";
import { api, ApiError, errorBody, errorCode } from "../../core/api";
import { clearDraft, loadDraft, markResume, saveDraft } from "../../core/draft";
import { relevantNotices, useStructureNotices } from "../../core/notices";
import { dayOf, minutesBetween, priceRange, rangeOf } from "../../core/format";
import { useProfiles } from "../../core/profiles";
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
  const [busy, setBusy] = useState(false);
  /** Ordine e spunte di questa ricerca, dalla bozza; null = quelle del profilo. */
  const [choice, setChoice] = useState<StructureChoice | null>(() => choiceFromOverrides(request.overrides));
  const [conflictId, setConflictId] = useState<string | null>(null);

  // l'anteprima dipende solo da criteri e profilo: la scelta delle strutture sta fuori dalla chiave
  const previewRequest = useMemo(() => withoutStructures(request), [request]);
  const preview = useQuery({ queryKey: ["preview", previewRequest], queryFn: () => api.player.previewSearch(previewRequest), placeholderData: keepPreviousData });
  const p = preview.data;
  /** Profilo della bozza eliminato nel frattempo: si avvisa e si torna al modulo, che riparte dalla preferenza personale. */
  const profileGone = () => {
    toast(t("profile.gone"));
    navigate("/prenota/modulo", { replace: true, state: { fromRecap: true } });
  };
  const previewGone = errorCode(preview.error) === "unknown_profile";
  useEffect(() => {
    if (previewGone) profileGone();
  }, [previewGone]);
  const current = useMemo(() => (p ? reconcile(choice ?? seedChoice(p.fullOrder, p.excludedStructureIds), p.fullOrder) : null), [p, choice]);
  const { byStructure: noticesByStructure } = useStructureNotices((p?.candidates ?? []).map((c) => c.structureId));
  const items = useMemo<StructureListItem[]>(() => {
    if (!p || !current) return [];
    const byId = new Map(p.candidates.map((c) => [c.structureId, c]));
    const ft = p.criteria.footballType;
    const rows = visibleStructures(current, p.candidates.map((c) => c.structureId)).map((v) => ({ v, c: byId.get(v.id)! }));
    // chiuse o non disponibili in quell'orario: in fondo, spente e ferme, con lo stato come sottotitolo; l'ordine fra loro resta quello di preferenza
    const statusOf = (c: (typeof rows)[number]["c"]) =>
      c.availability === "closed" ? (c.closedReason ? t("result.status.closedReason", { reason: c.closedReason }) : t("result.status.closed")) : c.availability === "unavailable" ? (c.unavailableReason ? t("result.status.unavailableReason", { reason: c.unavailableReason }) : t("result.status.unavailable")) : undefined;
    return [...rows.filter(({ c }) => !c.availability), ...rows.filter(({ c }) => c.availability)]
      .map(({ v, c }) => {
        const status = statusOf(c);
        return {
          id: c.structureId,
          title: c.structureName,
          meta: [c.fieldIds.length === 1 ? t("structure.fields.one") : t("structure.fields.many", { n: c.fieldIds.length }), priceRange(c.minPriceCents, c.maxPriceCents)].join(" · "),
          ...(ft != null ? { visual: { footballType: ft, photoUrl: c.photoUrl } } : {}),
          checked: status ? false : v.checked,
          ...(status ? { locked: true, status } : {}),
          notices: relevantNotices(noticesByStructure[c.structureId], c.fieldIds),
        };
      });
  }, [p, current, t, noticesByStructure]);
  // l'indisponibilità si ricava dall'anteprima a ogni disegno: non entra mai nella scelta né nella bozza
  const unavailableIds = useMemo(() => (p?.candidates ?? []).filter((c) => c.availability).map((c) => c.structureId), [p]);
  const openItems = items.filter((it) => !it.status);
  const noneSelected = openItems.length > 0 && !openItems.some((it) => it.checked);
  const someOff = openItems.some((it) => !it.checked);
  const allUnavailable = items.length > 0 && openItems.length === 0;
  // la richiesta vera: con ordine e spunte scelti qui o sul modulo (la bozza torna al modulo con «Modifica»);
  // le strutture non disponibili si aggiungono alle esclusioni (che il server prende al posto di quelle del profilo), anche senza scelta fatta
  const finalRequest = useMemo(() => {
    if (unavailableIds.length === 0 || !current) return withChoice(request, choice);
    return withChoice(request, { order: current.order, excluded: new Set([...current.excluded, ...unavailableIds]) });
  }, [request, choice, current, unavailableIds]);
  const onChoose = (next: StructureListItem[]) => {
    if (!current) return;
    const nextChoice = applyVisible(current, next.filter((x) => !x.status).map((x) => ({ id: x.id, checked: x.checked })));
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
      else if (code === "unknown_profile") profileGone();
      else if (code === "start_not_aligned") toast(t("form.startNotAligned"));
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
  const { profiles, ready: profilesReady } = useProfiles();
  const profileId = request.overrides?.profileId;
  const profileLabel = (profileId ? profiles.find((x) => x.id === profileId)?.name ?? p?.profile?.name : undefined) ?? t("profile.personal");
  const modeLabel = effectiveMode === "auto" ? t("mode.auto") : t("mode.manual");

  return (
    <PlayerFrame>
      <h1 className={styles.title}>{t("search.recap.prima-di-partire")}</h1>
      <p className={styles.lede}>{summary}</p>

      <div className={form.form}>
        <FieldBox label={t("mode.title")} value={modeLabel} />
        {profilesReady && profiles.length > 0 && <FieldBox label={t("profile.label")} value={profileLabel} />}
      </div>

      <div className={form.form}>
        {items.length > 0 && (
          <h2 className={styles.listTitle}>
            {t("search.structures.title")}
            <InfoTip title={t("search.structures.title")}>
              {t("search.structures.hint")}
              {someOff && ` ${t("search.recap.excludedStructuresNote")}`}
            </InfoTip>
          </h2>
        )}
        <StructureList
          items={items}
          onChange={onChoose}
          labels={{ first: t("search.recap.prima-preferenza-effettiva"), other: t("search.recap.alternativa"), excluded: t("search.structures.excluded") }}
        />
        {p && items.length === 0 && <InfoNote>{t("form.noFields")}</InfoNote>}
        {allUnavailable ? <InfoNote>{t("search.recap.allUnavailable")}</InfoNote> : noneSelected && <InfoNote>{t("search.structures.noneSelected")}</InfoNote>}
      </div>

      <div className={form.form}>
        {p && !p.verification.ok ? (
          <ActionButton onClick={() => { markResume(); navigate("/account/verifiche"); }}>{t("action.completa-le-verifiche")}</ActionButton>
        ) : (
          <ActionButton disabled={busy || !p || items.length === 0 || noneSelected || allUnavailable} onClick={start}>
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
