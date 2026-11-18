import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type Environment, type FootballType, type SearchMode, type SearchRequest } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { ModeSelector } from "../../components/ModeSelector/ModeSelector";
import { Row } from "../../components/Row/Row";
import { useFeatures } from "../../config/ConfigProvider";
import { api } from "../../core/api";
import { clearResume, saveDraft } from "../../core/draft";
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
  const { searchRecap } = useFeatures();
  useEffect(() => clearResume(), []);
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });

  const [startLocal, setStartLocal] = useState(() => isoToLocal(nextFridayAt21().toISOString()));
  const [type, setType] = useState<FootballType>(5);
  const [radius, setRadius] = useState(10);
  const [env, setEnv] = useState<Environment | "">("");
  const [price, setPrice] = useState("");
  const [mode, setMode] = useState<SearchMode | null>(null);
  const [seeded, setSeeded] = useState(false);
  const [dateError, setDateError] = useState(false);

  useEffect(() => {
    const p = prefs.data;
    if (!p || seeded) return;
    setSeeded(true);
    if (p.footballType) setType(p.footballType);
    setRadius(p.radiusKm);
    setEnv(p.environment ?? "");
    setPrice(p.maxPriceCents != null ? String(p.maxPriceCents / 100) : "");
    setMode(p.automaticBookingDefault ? "auto" : "manual");
  }, [prefs.data, seeded]);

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
      ...(searchRecap && mode ? { overrides: { mode } } : {}),
    };
  }, [startLocal, type, radius, env, price, mode, searchRecap]);

  const preview = useQuery({
    queryKey: ["preview", request],
    queryFn: () => api.player.previewSearch(request as SearchRequest),
    enabled: request !== null && valid,
    placeholderData: keepPreviousData,
  });

  const review = () => {
    if (!request || !valid) return setDateError(true);
    saveDraft({ request, mode: searchRecap ? mode : null });
    navigate("/prenota/riepilogo");
  };

  const list = preview.data?.list ?? [];
  return (
    <PlayerFrame>
      <h1 className={styles.title}>{t("search.form.scegli-la-tua-partita")}</h1>
      {searchRecap && mode && (
        <>
          <ModeSelector value={mode} onChange={setMode} />
          <InfoNote>{t("search.form.solo-per-questa-ricerca-il-profilo-n")}</InfoNote>
        </>
      )}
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
      <ActionButton onClick={review}>{t("action.rivedi-la-richiesta")}</ActionButton>
    </PlayerFrame>
  );
}
