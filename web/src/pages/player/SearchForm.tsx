import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type FootballType, type SearchRequest } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { ChatFormTabs } from "../../components/ChatFormTabs/ChatFormTabs";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { CheckField } from "../../components/CheckField/CheckField";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { useToast } from "../../components/Toast/Toast";
import { StructureList, type StructureListItem } from "../../components/StructureList/StructureList";
import { api, chatApi, errorCode } from "../../core/api";
import { clearResume, loadDraft, saveDraft } from "../../core/draft";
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
  const canBook = useMe().data?.canBook ?? false;
  useEffect(() => clearResume(), []);
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });

  /** «Modifica» dal riepilogo: il modulo riparte dalla bozza, modalità compresa, non dai valori del profilo. */
  const fromRecap = (useLocation().state as { fromRecap?: boolean } | null)?.fromRecap === true;
  const [draft] = useState(() => (fromRecap ? loadDraft()?.request ?? null : null));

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

  /** Bozza della chat (sola lettura): si rilegge a ogni ingresso; un errore vale come bozza vuota. Con «Modifica» dal riepilogo non serve. */
  const chatDraft = useQuery({ queryKey: ["chat", "draft"], queryFn: () => chatApi.draft(), staleTime: 0, gcTime: 0, enabled: !fromRecap, retry: false });
  // solo una lettura fatta in questo ingresso: una copia rimasta in cache può essere una bozza già consumata
  const draftReady = fromRecap || chatDraft.isFetchedAfterMount;

  // una sola semina per montaggio, quando sono arrivate sia le preferenze sia la bozza: per ogni campo bozza, poi preferenze, poi predefinito
  useEffect(() => {
    const p = prefs.data;
    if (seeded || !(p || prefs.isError) || !draftReady) return;
    setSeeded(true);
    const d = (chatDraft.isSuccess && !fromRecap ? chatDraft.data : undefined) ?? {};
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
  }, [prefs.data, prefs.isError, draftReady,chatDraft.isSuccess, chatDraft.data, fromRecap, seeded]);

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
  /** Richiesta vera: con ordine e spunte di questa ricerca. */
  const request = useMemo(() => (base ? withChoice(base, choice) : null), [base, choice]);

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
  const items = useMemo<StructureListItem[]>(() => {
    if (!candidates || !current) return [];
    const byId = new Map(candidates.map((c) => [c.structureId, c]));
    const shown = visibleStructures(current, candidates.map((c) => c.structureId));
    return shown.map((v) => {
      const c = byId.get(v.id)!;
      const ft = preview.data?.criteria.footballType;
      return {
        id: c.structureId,
        title: c.structureName,
        meta: [c.fieldIds.length === 1 ? t("structure.fields.one") : t("structure.fields.many", { n: c.fieldIds.length }), priceRange(c.minPriceCents, c.maxPriceCents)].join(" · "),
        ...(ft != null ? { visual: { footballType: ft, photoUrl: c.photoUrl } } : {}),
        checked: v.checked,
      };
    });
  }, [candidates, current, preview.data?.criteria.footballType, t]);
  const noneSelected = items.length > 0 && !items.some((it) => it.checked);

  const review = () => {
    if (!request || !valid) return setDateError(true);
    if (auto === null) return; // la casella non ha ancora un valore: niente modalità decisa di nascosto
    if (noneSelected) return;
    saveDraft({ request });
    navigate("/prenota/riepilogo");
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
            <InfoTip title={t("search.structures.title")}>{t("search.structures.hint")}</InfoTip>
          </h2>
        )}
        <StructureList
          items={items}
          onChange={(next) => current && setChoice(applyVisible(current, next.map((x) => ({ id: x.id, checked: x.checked }))))}
          labels={{ first: t("search.form.prima-preferenza-effettiva"), other: t("search.form.alternativa-ammessa"), excluded: t("search.structures.excluded") }}
        />
        {preview.data && items.length === 0 && <InfoNote>{t("form.noFields")}</InfoNote>}
        {noneSelected && <InfoNote>{t("search.structures.noneSelected")}</InfoNote>}
      </div>
      <ActionButton onClick={review} disabled={auto === null || noneSelected}>{t("action.rivedi-la-richiesta")}</ActionButton>
    </PlayerFrame>
  );
}
