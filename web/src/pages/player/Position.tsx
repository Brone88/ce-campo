import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GeocodeResponse, HomeInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldInput } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import own from "./Position.module.css";

type Candidate = GeocodeResponse["results"][number];

const MIN_CHARS = 3;
const DEBOUNCE_MS = 300;
const RADIUS_MAX = 48;

/** «Dove ti trovi di solito?» (Figma 106:2863): indirizzo (Photon via server) o posizione del dispositivo, più il raggio massimo. */
export function Position() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Candidate | null>(null);
  const [radius, setRadius] = useState(10);
  const [seeded, setSeeded] = useState(false);
  const [query, setQuery] = useState("");
  const [locating, setLocating] = useState(false);
  const [geoMsg, setGeoMsg] = useState<"geoDenied" | "unavailable" | "none" | null>(null);

  const home = prefs.data?.home ?? null;
  // sale a ogni modifica del testo, scelta di un candidato o uscita dalla pagina: un esito di geolocalizzazione partito prima va ignorato
  const stamp = useRef(0);
  useEffect(
    () => () => {
      stamp.current += 1;
    },
    [],
  );

  // una sola volta: un refetch non deve sovrascrivere ciò che l'utente ha già modificato
  useEffect(() => {
    const p = prefs.data;
    if (!p || seeded) return;
    setSeeded(true);
    setText((typedAlready) => typedAlready || (p.home?.label ?? ""));
    setRadius(p.radiusKm);
  }, [prefs.data, seeded]);

  const typed = text.trim();
  // niente ricerca finché il testo è quello già scelto o quello della posizione attuale
  const searchable = typed.length >= MIN_CHARS && typed !== picked?.label && typed !== home?.label;

  useEffect(() => {
    const id = window.setTimeout(() => setQuery(searchable ? typed : ""), DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [typed, searchable]);

  const found = useQuery({ queryKey: ["geocode", query], queryFn: () => api.me.geocode(query), enabled: query !== "", staleTime: 60_000, retry: false });

  const save = useMutation({
    mutationFn: (body: HomeInput) => api.me.setHome(body),
    onSuccess: (saved, body) => {
      qc.setQueryData(["me", "prefs"], saved);
      toast(body.home === null && home ? t("position.removed") : t("position.saved"));
      navigate("/account");
    },
    onError: () => toast(t("err.generic")),
  });

  const choose = (r: Candidate) => {
    stamp.current += 1;
    setLocating(false);
    setPicked(r);
    setText(r.label);
    setGeoMsg(null);
  };

  const locate = () => {
    setGeoMsg(null);
    if (!navigator.geolocation) return setGeoMsg("geoDenied");
    const started = ++stamp.current;
    const stale = () => stamp.current !== started;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const first = (await api.me.reverseGeocode(pos.coords.latitude, pos.coords.longitude)).results[0];
          if (stale()) return;
          if (first) choose(first);
          else setGeoMsg("none");
        } catch {
          if (!stale()) setGeoMsg("unavailable");
        } finally {
          if (!stale()) setLocating(false);
        }
      },
      () => {
        if (stale()) return;
        setGeoMsg("geoDenied");
        setLocating(false);
      },
      { timeout: 10_000, maximumAge: 60_000 },
    );
  };

  const live = searchable && query === typed;
  const results = live && !found.isFetching ? (found.data?.results ?? []) : [];
  const status = locating
    ? t("position.searching")
    : geoMsg
      ? t(`position.${geoMsg}`)
      : !searchable
        ? ""
        : found.isError && live
          ? t("position.unavailable")
          : !live || found.isFetching
            ? t("position.searching")
            : results.length
              ? ""
              : t("position.none");

  // posizione da salvare: il candidato scelto, la posizione attuale se il testo è invariato, nessuna se il campo è vuoto
  const target: HomeInput["home"] | undefined = picked
    ? { lat: picked.lat, lng: picked.lng, label: picked.label }
    : home?.label && typed === home.label
      ? { lat: home.lat, lng: home.lng, label: home.label }
      : typed === ""
        ? null
        : undefined;

  return (
    <PlayerFrame>
      <section>
        <p className={own.eyebrow}>{t("position.eyebrow")}</p>
        <h1 className={styles.title}>{t("position.title")}</h1>
        <p className={styles.lede}>{t("position.lede")}</p>
      </section>

      <section className={own.card}>
        {prefs.isError && (
          <p className={own.status} role="alert">
            {t("err.generic")}
          </p>
        )}
        <label className={own.label} htmlFor="position-address">
          {t("position.addressLabel")}
        </label>
        <FieldInput
          id="position-address"
          className={own.address}
          type="text"
          autoComplete="off"
          value={text}
          onChange={(e) => {
            stamp.current += 1;
            setLocating(false);
            setText(e.target.value);
            setPicked(null);
            setGeoMsg(null);
          }}
        />
        {results.length > 0 && (
          <ul className={own.results}>
            {results.map((r) => (
              <li key={`${r.lat},${r.lng},${r.label}`}>
                <button type="button" className={own.result} onClick={() => choose(r)}>
                  {r.label}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className={own.status} role="status">
          {status}
        </p>
        <button type="button" className={own.locate} disabled={locating} onClick={locate}>
          {t("position.useLocation")}
        </button>
        <p className={own.attribution}>{t("position.attribution")}</p>

        <div className={own.radiusRow}>
          <label className={own.label} htmlFor="position-radius">
            {t("position.radiusLabel")}
          </label>
          <output className={own.radiusValue} htmlFor="position-radius">
            {t("position.radiusValue", { n: radius })}
          </output>
        </div>
        <input
          id="position-radius"
          className={own.slider}
          type="range"
          min={0}
          max={RADIUS_MAX}
          step={1}
          value={radius}
          aria-valuetext={`${radius} km`}
          style={{ "--fill": `${(radius / RADIUS_MAX) * 100}%` } as CSSProperties}
          onChange={(e) => setRadius(Number(e.target.value))}
        />
        <div className={own.ends}>
          <span>{t("position.radiusMin")}</span>
          <span>{t("position.radiusMax")}</span>
        </div>
        <p className={own.hint}>{t("position.hint")}</p>

        <ActionButton disabled={!seeded || save.isPending || target === undefined} onClick={() => target !== undefined && save.mutate({ home: target, radiusKm: radius })}>
          {t("position.save")}
        </ActionButton>
        <p className={own.note}>{t("position.storedNote")}</p>
      </section>
    </PlayerFrame>
  );
}
