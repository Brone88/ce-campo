import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type Environment, type FootballType, type SearchRequest } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { CheckField } from "../../components/CheckField/CheckField";
import { Row } from "../../components/Row/Row";
import { api } from "../../core/api";
import { clearResume, loadDraft, saveDraft } from "../../core/draft";
import { isoToLocal, localToIso, nextFridayAt21, priceRange } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";
import { rowLead } from "../../components/FieldVisual/rowLead";


/** UC04: modulo di ricerca. Il server calcola la lista ordinata (preview) a ogni modifica. */
export function SearchForm() {
  const t = useCopy();
  const navigate = useNavigate();
  useEffect(() => clearResume(), []);
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });

  /** «Modifica» dal riepilogo: il modulo riparte dalla bozza, modalità compresa, non dai valori del profilo. */
  const fromRecap = (useLocation().state as { fromRecap?: boolean } | null)?.fromRecap === true;
  const [draft] = useState(() => (fromRecap ? loadDraft()?.request ?? null : null));

  const [startLocal, setStartLocal] = useState(() => isoToLocal(draft?.startAt ?? nextFridayAt21().toISOString()));
  const [type, setType] = useState<FootballType>((draft?.footballType as FootballType | undefined) ?? 5);
  const [radius, setRadius] = useState(draft?.radiusKm ?? 10);
  const [env, setEnv] = useState<Environment | "">(draft?.environment ?? "");
  const [price, setPrice] = useState(draft?.maxPriceCents != null ? String(draft.maxPriceCents / 100) : "");
  /** «Prenotazione automatica»: vale solo per questa ricerca; null finché le preferenze non sono arrivate. */
  const [auto, setAuto] = useState<boolean | null>(draft?.overrides?.mode ? draft.overrides.mode === "auto" : null);
  const [seeded, setSeeded] = useState(draft !== null);
  const [dateError, setDateError] = useState(false);

  useEffect(() => {
    const p = prefs.data;
    if (!p || seeded) return;
    setSeeded(true);
    if (p.footballType) setType(p.footballType);
    setRadius(p.radiusKm);
    setEnv(p.environment ?? "");
    setPrice(p.maxPriceCents != null ? String(p.maxPriceCents / 100) : "");
    setAuto((a) => a ?? p.automaticBookingDefault);
  }, [prefs.data, seeded]);

  // preferenze non leggibili: la casella vale quello che mostra (spenta), mai il predefinito nascosto del server
  useEffect(() => {
    if (prefs.isError) setAuto((a) => a ?? false);
  }, [prefs.isError]);

  const valid = startLocal !== "" && new Date(startLocal).getTime() > Date.now();
  const request = useMemo<SearchRequest | null>(() => {
    if (!startLocal || Number.isNaN(new Date(startLocal).getTime())) return null;
    const euros = Number(price);
    return {
      startAt: localToIso(startLocal),
      footballType: type,
      radiusKm: radius,
      environment: env === "" ? null : env,
      maxPriceCents: price !== "" && Number.isFinite(euros) ? Math.round(euros * 100) : null,
      ...(auto === null ? {} : { overrides: { mode: auto ? ("auto" as const) : ("manual" as const) } }),
    };
  }, [startLocal, type, radius, env, price, auto]);

  const preview = useQuery({
    queryKey: ["preview", request],
    queryFn: () => api.player.previewSearch(request as SearchRequest),
    enabled: request !== null && valid,
    placeholderData: keepPreviousData,
  });

  const review = () => {
    if (!request || !valid) return setDateError(true);
    if (auto === null) return; // la casella non ha ancora un valore: niente modalità decisa di nascosto
    saveDraft({ request });
    navigate("/prenota/riepilogo");
  };

  const list = preview.data?.list ?? [];
  return (
    <PlayerFrame>
      <h1 className={styles.title}>{t("search.form.scegli-la-tua-partita")}</h1>
      <CheckField checked={auto ?? false} onChange={setAuto} label={t("search.form.autoBooking")} disabled={auto === null} />
      <div className={form.form}>
        <FieldBox label={t("search.form.sport-e-capienza")}>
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
        <FieldBox label={t("search.form.data-e-ora-esatta")} error={dateError && !valid ? t("form.invalidDate") : undefined}>
          {(id) => (
            <FieldInput
              id={id}
              type="datetime-local"
              step={900}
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
        <FieldBox label={t("search.form.ambiente-e-budget")}>
          {(id) => (
            <>
              <FieldSelect id={id} value={env} onChange={(e) => setEnv(e.target.value as Environment | "")}>
                <option value="">{t("form.any")}</option>
                <option value="indoor">{t("form.indoor")}</option>
                <option value="outdoor">{t("form.outdoor")}</option>
              </FieldSelect>
              <FieldInput type="number" min={0} step={1} inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} aria-label={t("form.maxPrice")} placeholder={t("form.maxPrice")} />
            </>
          )}
        </FieldBox>
      </div>
      <div className={form.form}>
        {list.map((o, i) => (
          <Row
            key={o.structureId}
            {...rowLead(preview.data?.criteria.footballType, o.photoUrl, i)}
            title={o.structureName}
            subtitle={[i === 0 ? t("search.form.prima-preferenza-effettiva") : t("search.form.alternativa-ammessa"), o.fieldIds.length === 1 ? t("structure.fields.one") : t("structure.fields.many", { n: o.fieldIds.length }), priceRange(o.minPriceCents, o.maxPriceCents)].join(" · ")}
          />
        ))}
        {preview.data && list.length === 0 && <InfoNote>{t("form.noFields")}</InfoNote>}
      </div>
      <ActionButton onClick={review} disabled={auto === null}>{t("action.rivedi-la-richiesta")}</ActionButton>
    </PlayerFrame>
  );
}
