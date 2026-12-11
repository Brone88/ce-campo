import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type FootballType, type SearchRequest } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { ChatFormTabs } from "../../components/ChatFormTabs/ChatFormTabs";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { Dialog } from "../../components/Dialog/Dialog";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { CheckField } from "../../components/CheckField/CheckField";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { useToast } from "../../components/Toast/Toast";
import { StructureList, type StructureListItem } from "../../components/StructureList/StructureList";
import { useVapidPublicKey } from "../../config/ConfigProvider";
import { api, ApiError, chatApi, errorBody, errorCode } from "../../core/api";
import { clearDraft, clearResume, loadDraft, markResume, saveDraft } from "../../core/draft";
import { relevantNotices, useStructureNotices } from "../../core/notices";
import { ensurePushSubscription } from "../../core/push";
import { isoToLocal, localToIso, nextFridayAt21, priceRange } from "../../core/format";
import { applyVisible, choiceFromOverrides, reconcile, seedChoice, visibleStructures, withChoice, withoutStructures, type StructureChoice } from "../../core/structureChoice";
import { useProfiles } from "../../core/profiles";
import { useMe } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";


/** UC04: modulo di ricerca. Il server calcola la lista ordinata (preview) a ogni modifica. */
export function SearchForm() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const vapid = useVapidPublicKey();
  const canBook = useMe().data?.canBook ?? false;
  const [busy, setBusy] = useState(false);
  const [conflictId, setConflictId] = useState<string | null>(null);
  useEffect(() => clearResume(), []);
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });

  /** Ripresa dopo le verifiche: il modulo riparte dalla bozza, modalità compresa, non dai valori del profilo. */
  const fromDraft = (useLocation().state as { fromDraft?: boolean } | null)?.fromDraft === true;
  const [draft] = useState(() => (fromDraft ? loadDraft()?.request ?? null : null));

  const [startLocal, setStartLocal] = useState(() => isoToLocal(draft?.startAt ?? nextFridayAt21().toISOString()));
  const [type, setType] = useState<FootballType>((draft?.footballType as FootballType | undefined) ?? 5);
  const [radius, setRadius] = useState(draft?.radiusKm ?? 10);
  /** Indoor e Outdoor: entrambe spuntate = nessun filtro; una sola = quell'ambiente. Mai nessuna. */
  const [indoor, setIndoor] = useState(draft?.environment !== "outdoor");
  const [outdoor, setOutdoor] = useState(draft?.environment !== "indoor");
  const [price, setPrice] = useState(draft?.maxPriceCents != null ? String(draft.maxPriceCents / 100) : "");
  /** «Prenotazione automatica»: vale solo per questa ricerca; null finché le preferenze non sono arrivate. */
  const [auto, setAuto] = useState<boolean | null>(draft?.overrides?.mode ? draft.overrides.mode === "auto" : null);
  /** Ordine e spunte delle strutture di questa ricerca; null = quelle del profilo. Restano fuori dalla chiave dell'anteprima. */
  const [choice, setChoice] = useState<StructureChoice | null>(() => choiceFromOverrides(draft?.overrides));
  /** Profilo di strutture scelto ("" = preferenza personale): vale per la sola ricerca e riparte dalla bozza. */
  const [profileId, setProfileId] = useState(draft?.overrides?.profileId ?? "");
  const { query: profilesQuery, profiles, ready: profilesReady } = useProfiles();
  const [seeded, setSeeded] = useState(draft !== null);
  const [dateError, setDateError] = useState(false);

  /** Bozza della chat (sola lettura): si rilegge a ogni ingresso; un errore vale come bozza vuota. Alla ripresa dalla bozza non serve. */
  const chatDraft = useQuery({ queryKey: ["chat", "draft"], queryFn: () => chatApi.draft(), staleTime: 0, gcTime: 0, enabled: !fromDraft, retry: false });
  // solo una lettura fatta in questo ingresso: una copia rimasta in cache può essere una bozza già consumata
  const draftReady = fromDraft || chatDraft.isFetchedAfterMount;

  // una sola semina per montaggio, quando sono arrivate sia le preferenze sia la bozza: per ogni campo bozza, poi preferenze, poi predefinito
  useEffect(() => {
    const p = prefs.data;
    if (seeded || !(p || prefs.isError) || !draftReady) return;
    setSeeded(true);
    const d = (chatDraft.isSuccess && !fromDraft ? chatDraft.data : undefined) ?? {};
    const ft = d.footballType ?? p?.footballType;
    if (ft) setType(ft as FootballType);
    const km = d.radiusKm ?? p?.radiusKm;
    if (km !== undefined) setRadius(km);
    const env = d.environment ?? null;
    setIndoor(env !== "outdoor");
    setOutdoor(env !== "indoor");
    const cents = d.maxPriceCents ?? p?.maxPriceCents;
    setPrice(cents != null ? String(cents / 100) : "");
    setAuto((a) => a ?? (d.mode ? d.mode === "auto" : p?.automaticBookingDefault ?? false));
    if (d.date) {
      const time = d.time ?? isoToLocal(nextFridayAt21().toISOString()).slice(11);
      const local = `${d.date}T${time}`;
      if (new Date(local).getTime() > Date.now()) setStartLocal(local);
    }
  }, [prefs.data, prefs.isError, draftReady,chatDraft.isSuccess, chatDraft.data, fromDraft, seeded]);

  // preferenze non leggibili: la casella vale quello che mostra (spenta), mai il predefinito nascosto del server
  useEffect(() => {
    if (prefs.isError) setAuto((a) => a ?? false);
  }, [prefs.isError]);

  // un profilo che non esiste più (bozza vecchia): preferenza personale, e la scelta di strutture salvata cade
  const profileKnown = profileId !== "" && profilesReady && profiles.some((p) => p.id === profileId);
  const effectiveProfileId = profileKnown ? profileId : "";
  useEffect(() => {
    if (profileId !== "" && profilesReady && !profileKnown) {
      toast(t("profile.gone"));
      setProfileId("");
      setChoice(null);
    }
  }, [profileId, profilesReady, profileKnown]);

  const valid = startLocal !== "" && new Date(startLocal).getTime() > Date.now();
  const base = useMemo<SearchRequest | null>(() => {
    if (!startLocal || Number.isNaN(new Date(startLocal).getTime())) return null;
    const euros = Number(price);
    const overrides = { ...(auto === null ? {} : { mode: auto ? ("auto" as const) : ("manual" as const) }), ...(effectiveProfileId ? { profileId: effectiveProfileId } : {}) };
    return {
      startAt: localToIso(startLocal),
      footballType: type,
      radiusKm: radius,
      environment: indoor && outdoor ? null : indoor ? ("indoor" as const) : ("outdoor" as const),
      maxPriceCents: price !== "" && Number.isFinite(euros) ? Math.round(euros * 100) : null,
      ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
    };
  }, [startLocal, type, radius, indoor, outdoor, price, auto, effectiveProfileId]);
  /** Anteprima: solo criteri e profilo (e modalità), così le scelte sulle strutture non la rifanno ripartire. */
  const previewRequest = useMemo(() => (base ? withoutStructures(base) : null), [base]);

  const preview = useQuery({
    queryKey: ["preview", previewRequest],
    queryFn: () => api.player.previewSearch(previewRequest as SearchRequest),
    // con un profilo nella bozza si aspetta l'elenco dei profili, per non chiedere un'anteprima con un profilo che forse non c'è più
    enabled: seeded && previewRequest !== null && valid && !profilesQuery.isPending,
    placeholderData: keepPreviousData,
  });
  // profilo tolto nel frattempo: l'anteprima risponde 404 unknown_profile, si torna alla preferenza personale
  const previewGone = errorCode(preview.error) === "unknown_profile";
  useEffect(() => {
    if (!previewGone) return;
    toast(t("profile.gone"));
    setProfileId("");
    setChoice(null);
    void profilesQuery.refetch();
  }, [previewGone]);

  const candidates = preview.data?.candidates;
  const current = useMemo(() => {
    if (!preview.data) return null;
    return reconcile(choice ?? seedChoice(preview.data.fullOrder, preview.data.excludedStructureIds), preview.data.fullOrder);
  }, [preview.data, choice]);
  const { byStructure: noticesByStructure } = useStructureNotices((candidates ?? []).map((c) => c.structureId));
  const items = useMemo<StructureListItem[]>(() => {
    if (!candidates || !current) return [];
    const byId = new Map(candidates.map((c) => [c.structureId, c]));
    const ft = preview.data?.criteria.footballType;
    const rows = visibleStructures(current, candidates.map((c) => c.structureId)).map((v) => ({ v, c: byId.get(v.id)! }));
    // chiuse o non disponibili in quell'orario: in fondo, spente e ferme, con lo stato come sottotitolo; l'ordine fra loro resta quello di preferenza
    const statusOf = (c: (typeof rows)[number]["c"]) =>
      c.availability === "closed" ? (c.closedReason ? t("result.status.closedReason", { reason: c.closedReason }) : t("result.status.closed")) : c.availability === "unavailable" ? (c.unavailableReason ? t("result.status.unavailableReason", { reason: c.unavailableReason }) : t("result.status.unavailable")) : undefined;
    return [...rows.filter(({ c }) => !c.availability), ...rows.filter(({ c }) => c.availability)].map(({ v, c }) => {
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
  }, [candidates, current, preview.data?.criteria.footballType, t, noticesByStructure]);
  // l'indisponibilità si ricava dall'anteprima a ogni disegno: non entra mai nella scelta
  const unavailableIds = useMemo(() => (candidates ?? []).filter((c) => c.availability).map((c) => c.structureId), [candidates]);
  const openItems = items.filter((it) => !it.status);
  const noneSelected = openItems.length > 0 && !openItems.some((it) => it.checked);
  const someOff = openItems.some((it) => !it.checked);
  const allUnavailable = items.length > 0 && openItems.length === 0;
  /** Anteprima non ancora dei criteri mostrati (segnaposto della precedente o in arrivo): liste, esclusioni e verifiche non valgono. */
  const previewStale = preview.isPlaceholderData || preview.isFetching;
  // la richiesta vera: le strutture non disponibili si aggiungono alle esclusioni (che il server prende al posto di quelle del profilo), anche senza scelta fatta
  const finalRequest = useMemo(() => {
    if (!base) return null;
    if (unavailableIds.length === 0 || !current) return withChoice(base, choice);
    return withChoice(base, { order: current.order, excluded: new Set([...current.excluded, ...unavailableIds]) });
  }, [base, choice, current, unavailableIds]);

  const create = async () => {
    if (!finalRequest) return;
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
      else if (code === "verification_required") completeVerifications();
      else if (code === "no_eligible_fields") toast(t("form.noFields"));
      else if (code === "unknown_profile") {
        toast(t("profile.gone"));
        setProfileId("");
        setChoice(null);
        void profilesQuery.refetch();
      } else if (code === "start_not_aligned") toast(t("form.startNotAligned"));
      else toast(t("err.generic"));
    } finally {
      setBusy(false);
    }
  };

  /** Verifiche mancanti: la richiesta compilata resta nella bozza e a verifiche complete si torna al modulo. */
  const completeVerifications = () => {
    // nella bozza solo la scelta del giocatore: l'indisponibilità si ricalcola alla ripresa, non diventa un'esclusione
    if (base) saveDraft({ request: withChoice(base, choice) });
    else clearDraft();
    markResume();
    navigate("/account/verifiche");
  };

  /** Avvio della ricerca: qui (e solo qui) si chiede il permesso push, la prima volta (D4). */
  const start = () => {
    if (!finalRequest || !valid) return setDateError(true);
    if (auto === null) return; // la casella non ha ancora un valore: niente modalità decisa di nascosto
    if (!preview.data || previewStale || noneSelected || allUnavailable) return;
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
  return (
    <PlayerFrame tabs={canBook ? <ChatFormTabs /> : undefined}>
      <h1 className={form.srOnly}>{t("search.form.scegli-la-tua-partita")}</h1>
      <CheckField checked={auto ?? false} onChange={setAuto} label={t("search.form.autoBooking")} disabled={auto === null} />
      <div className={form.form}>
        <FieldBox label={t("search.form.tipologia-di-campi")}>
          {(id) => (
            <FieldSelect id={id} value={type} onChange={(e) => setType(Number(e.target.value) as FootballType)}>
              {FOOTBALL_TYPES.map((n) => (
                <option key={n} value={n}>
                  {t("form.sportOption", { n })}
                </option>
              ))}
            </FieldSelect>
          )}
        </FieldBox>
        <FieldBox label={t("search.form.data-e-ora-esatta")} error={dateError && !valid ? t("form.invalidDate") : errorCode(preview.error) === "start_not_aligned" ? t("form.startNotAligned") : undefined}>
          {(id) => (
            <FieldInput
              id={id}
              type="datetime-local"
              step={1800}
              value={startLocal}
              onChange={(e) => {
                setStartLocal(e.target.value);
                setDateError(false);
              }}
            />
          )}
        </FieldBox>
        <FieldBox label={t("search.form.raggio")}>
          {(id) => (
            <>
              <span>{t("form.radiusValue", { n: radius })}</span>
              <input id={id} className={form.range} type="range" min={0} max={48} step={1} value={radius} onChange={(e) => setRadius(Number(e.target.value))} />
            </>
          )}
        </FieldBox>
        <fieldset className={form.pair}>
          <legend className={form.srOnly}>{t("form.environment")}</legend>
          <CheckField checked={indoor} onChange={setIndoor} label={t("form.indoor")} disabled={indoor && !outdoor} />
          <CheckField checked={outdoor} onChange={setOutdoor} label={t("form.outdoor")} disabled={outdoor && !indoor} />
        </fieldset>
        <FieldBox label={t("form.maxPriceLabel")}>
          {(id) => <FieldInput id={id} type="number" min={0} step={1} inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={t("form.maxPricePlaceholder")} />}
        </FieldBox>
        {profilesReady && profiles.length > 0 && (
          <FieldBox label={t("profile.label")}>
            {(id) => (
              <FieldSelect
                id={id}
                value={effectiveProfileId}
                onChange={(e) => {
                  setProfileId(e.target.value);
                  setChoice(null);
                }}
              >
                <option value="">{t("profile.personal")}</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </FieldSelect>
            )}
          </FieldBox>
        )}
      </div>
      <div className={form.form}>
        {preview.data && items.length > 0 && (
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
          onChange={(next) => current && setChoice(applyVisible(current, next.filter((x) => !x.status).map((x) => ({ id: x.id, checked: x.checked }))))}
          labels={{ first: t("search.form.prima-preferenza-effettiva"), other: t("search.form.alternativa-ammessa"), excluded: t("search.structures.excluded") }}
        />
        {preview.data && items.length === 0 && <InfoNote>{t("form.noFields")}</InfoNote>}
        {allUnavailable ? <InfoNote>{t("search.recap.allUnavailable")}</InfoNote> : noneSelected && <InfoNote>{t("search.structures.noneSelected")}</InfoNote>}
      </div>
      {preview.data && !preview.data.verification.ok ? (
        <ActionButton onClick={completeVerifications} disabled={previewStale}>{t("action.completa-le-verifiche")}</ActionButton>
      ) : (
        <ActionButton onClick={start} disabled={busy || auto === null || (valid && (!preview.data || previewStale || items.length === 0 || noneSelected || allUnavailable))}>
          {t("search.recap.start")}
        </ActionButton>
      )}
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
