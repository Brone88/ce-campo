import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type Environment, type FootballType, type Prefs as PrefsData, type SearchMode } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { Icon } from "../../components/Icon/Icon";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { ModeSelector } from "../../components/ModeSelector/ModeSelector";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api } from "../../core/api";
import { distanceKm, km } from "../../core/format";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";


/** La posizione si cambia solo da «La tua posizione»: salvando le preferenze non la si riscrive. */
const withoutHome = ({ home: _home, ...rest }: PrefsData): PrefsData => rest;

/** UC29: preferenze globali. Ordine (↑/↓ e drag-and-drop), esclusioni, filtri predefiniti e modalità. */
export function Prefs() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: () => api.player.catalog(), staleTime: 5 * 60_000 });
  const fields = catalog.data?.fields ?? [];
  // una riga per struttura: il giocatore ordina ed esclude strutture, non campi
  const structures = useMemo(() => {
    const m = new Map<string, { structureId: string; structureName: string; lat: number | null; lng: number | null; types: number[] }>();
    for (const f of fields) {
      const s = m.get(f.structureId) ?? { structureId: f.structureId, structureName: f.structureName, lat: f.lat, lng: f.lng, types: [] };
      if (!s.types.includes(f.footballType)) s.types.push(f.footballType);
      m.set(f.structureId, s);
    }
    for (const s of m.values()) s.types.sort((a, b) => a - b);
    return m;
  }, [fields]);

  const [order, setOrder] = useState<string[]>([]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [type, setType] = useState<FootballType | null>(null);
  const [radius, setRadius] = useState(10);
  const [env, setEnv] = useState<Environment | "">("");
  const [price, setPrice] = useState("");
  const [mode, setMode] = useState<SearchMode>("manual");
  const [dragging, setDragging] = useState<number | null>(null);
  const [synced, setSynced] = useState(false);
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    const p = prefs.data;
    if (!p || !catalog.data || seeded) return;
    setSeeded(true);
    const known = new Set(catalog.data.fields.map((f) => f.structureId));
    const listed = p.orderedStructureIds.filter((id) => known.has(id));
    const rest = [...known].filter((id) => !listed.includes(id));
    setOrder([...listed, ...rest]);
    setExcluded(new Set(p.excludedStructureIds));
    setType(p.footballType);
    setRadius(p.radiusKm);
    setEnv(p.environment ?? "");
    setPrice(p.maxPriceCents != null ? String(p.maxPriceCents / 100) : "");
    setMode(p.automaticBookingDefault ? "auto" : "manual");
  }, [prefs.data, catalog.data, seeded]);

  const save = useMutation({
    mutationFn: (body: PrefsData) => api.me.savePrefs(body),
    onSuccess: (saved) => {
      qc.setQueryData(["me", "prefs"], saved);
      setSynced(true);
    },
    onError: () => toast(t("err.generic")),
  });

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return;
    const next = [...order];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    setOrder(next);
    setSynced(false);
  };
  const toggle = (id: string) => {
    const next = new Set(excluded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExcluded(next);
    setSynced(false);
  };

  const server = prefs.data;
  const euros = Number(price);
  const saveAll = () =>
    server &&
    save.mutate({
      ...withoutHome(server),
      orderedStructureIds: order,
      excludedStructureIds: [...excluded],
      footballType: type,
      radiusKm: radius,
      environment: env === "" ? null : env,
      maxPriceCents: price !== "" && Number.isFinite(euros) ? Math.round(euros * 100) : null,
    });
  const saveMode = () => server && save.mutate({ ...withoutHome(server), automaticBookingDefault: mode === "auto" });

  const home = server?.home;

  return (
    <PlayerFrame>
      <section>
        <h1 className={styles.title}>{t("prefs.le-mie-preferenze")}</h1>
        <p className={styles.lede}>
          {t("prefs.drag-and-drop-o-pulsanti-sposta-su-s")}
          <InfoTip title={t("prefs.exclude")}>{t("prefs.structureExcludedNote")}</InfoTip>
        </p>
      </section>

      <ol className={form.form}>
        {order.map((id, i) => {
          const f = structures.get(id);
          if (!f) return null;
          const off = excluded.has(id);
          const dist = home && f.lat != null && f.lng != null ? km(distanceKm(home, { lat: f.lat, lng: f.lng })) : null;
          const types = f.types.map((n) => t("form.sportOption", { n })).join(", ");
          const state = off ? t("prefs.structureExcluded") : t("prefs.structureIncluded");
          return (
            <li
              key={id}
              draggable
              className={cx(dragging === i && form.dragging)}
              onDragStart={() => setDragging(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragging !== null) move(dragging, i);
                setDragging(null);
              }}
              onDragEnd={() => setDragging(null)}
            >
              <Row
                indicator={String(i + 1).padStart(2, "0")}
                title={f.structureName}
                subtitle={
                  dist
                    ? t("prefs.structureMetaKm", { types, state, km: dist })
                    : t("prefs.structureMeta", { types, state })
                }
                muted={off}
                controls={
                  <>
                    <button type="button" className={form.controlsBtn} onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={t("prefs.up")}>
                      <span className={form.controlsIcon}><Icon name="arrow-up" /></span>
                    </button>
                    <button type="button" className={form.controlsBtn} onClick={() => move(i, i + 1)} disabled={i === order.length - 1} aria-label={t("prefs.down")}>
                      <span className={form.controlsIcon}><Icon name="arrow-down" /></span>
                    </button>
                    <button type="button" className={form.textBtn} onClick={() => toggle(id)}>
                      {off ? t("prefs.reactivate") : t("prefs.exclude")}
                    </button>
                  </>
                }
              />
            </li>
          );
        })}
      </ol>

      <section className={form.form}>
        <h2 className={styles.heading}>{t("prefs.filtri-predefiniti")}</h2>
        <FieldBox label={t("search.form.sport-e-capienza")}>
          {(id) => (
            <FieldSelect id={id} value={type ?? ""} onChange={(e) => setType(e.target.value === "" ? null : (Number(e.target.value) as FootballType))}>
              <option value="">{t("form.any")}</option>
              {FOOTBALL_TYPES.map((n) => (
                <option key={n} value={n}>
                  {t("form.sportOption", { n })}
                </option>
              ))}
            </FieldSelect>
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
        <ActionButton disabled={save.isPending || !server} onClick={saveAll}>
          {t("action.salva-preferenze")}
        </ActionButton>
      </section>

      <section className={form.form}>
        <h2 className={styles.heading}>{t("prefs.come-vuoi-prenotare-di-solito")}</h2>
        <ModeSelector value={mode} onChange={setMode} info={t("prefs.questa-scelta-vale-per-le-prossime-r")} />
        <p className={form.hint}>{t("prefs.predefinito-per-le-prossime-ricerche")}</p>
        <ActionButton variant="secondary" disabled={save.isPending || !server} onClick={saveMode}>
          {t("action.salva-modalita")}
        </ActionButton>
      </section>

      {synced && (
        <p className={form.hint} role="status">
          {t("prefs.preferenze-sincronizzate")}
        </p>
      )}
    </PlayerFrame>
  );
}
