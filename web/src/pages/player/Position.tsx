import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HomeInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { AddressSuggest, emptyAddress, pickAddress, type AddressResult, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
import { useToast } from "../../components/Toast/Toast";
import { api } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import own from "./Position.module.css";

const RADIUS_MAX = 48;

/** «Dove ti trovi di solito?» (Figma 106:2863): indirizzo (Photon via server) o posizione del dispositivo, più il raggio massimo. */
export function Position() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });
  const [address, setAddress] = useState<AddressValue>(emptyAddress);
  const [radius, setRadius] = useState(10);
  const [seeded, setSeeded] = useState(false);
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
    // la casa salvata vale come scelta: finché il testo non cambia si può salvare così com'è
    const h = p.home;
    setAddress((typedAlready) =>
      typedAlready.text || !h?.label
        ? typedAlready
        : { text: h.label, number: null, postalCode: null, picked: { label: h.label, lat: h.lat, lng: h.lng, street: null, houseNumber: null, postalCode: null, city: null, province: null } },
    );
    setRadius(p.radiusKm);
  }, [prefs.data, seeded]);

  const typed = address.text.trim();

  const save = useMutation({
    mutationFn: (body: HomeInput) => api.me.setHome(body),
    onSuccess: (saved, body) => {
      qc.setQueryData(["me", "prefs"], saved);
      toast(body.home === null && home ? t("position.removed") : t("position.saved"));
      navigate("/account");
    },
    onError: () => toast(t("err.generic")),
  });

  const choose = (r: AddressResult) => {
    stamp.current += 1;
    setLocating(false);
    setAddress(pickAddress(r, "place"));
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
          const first = (await api.geo.reverse(pos.coords.latitude, pos.coords.longitude)).results[0];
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

  // durante la geolocalizzazione il messaggio di stato è il suo, non quello della ricerca
  const status = locating ? t("position.searching") : geoMsg ? t(`position.${geoMsg}`) : undefined;

  // posizione da salvare: il candidato scelto (o la casa già salvata), nessuna se il campo è vuoto
  const picked = address.picked;
  const target: HomeInput["home"] | undefined = picked ? { lat: picked.lat, lng: picked.lng, label: picked.label } : typed === "" ? null : undefined;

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
        <AddressSuggest
          id="position-address"
          label={t("position.addressLabel")}
          kind="place"
          value={address}
          bias={home ? { lat: home.lat, lng: home.lng } : null}
          status={status}
          attribution={false}
          classNames={{ anchor: own.addressAnchor, input: own.address, list: own.results, option: own.result, status: own.status }}
          onChange={(next) => {
            stamp.current += 1;
            setLocating(false);
            setAddress(next);
            setGeoMsg(null);
          }}
        />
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
