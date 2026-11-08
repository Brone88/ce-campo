import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GeocodeResponse } from "@cecampo/shared";
import { api } from "../../core/api";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { FieldBox, FieldInput } from "../FieldBox/FieldBox";
import styles from "./AddressCombobox.module.css";

export type AddressResult = GeocodeResponse["results"][number];
export type AddressKind = "address" | "place";

/** Stato di un campo indirizzo: il testo digitato, il suggerimento scelto e il civico (scritto a mano o di Photon). */
export interface AddressValue {
  text: string;
  picked: AddressResult | null;
  number: string | null;
}

export const emptyAddress: AddressValue = { text: "", picked: null, number: null };

const MIN_CHARS = 3;
const DEBOUNCE_MS = 300;

/** Testo mostrato dopo la scelta: via (e civico) per gli indirizzi, l'etichetta per i luoghi. */
export function pickedText(r: AddressResult, number: string | null, kind: AddressKind): string {
  return kind === "place" ? r.label : [r.street ?? r.label, number].filter(Boolean).join(" ");
}

export function pickAddress(r: AddressResult, kind: AddressKind): AddressValue {
  return { text: pickedText(r, r.houseNumber, kind), picked: r, number: r.houseNumber };
}

export interface SavedAddress {
  street: string | null;
  streetNumber: string | null;
  postalCode: string | null;
  city: string | null;
  province: string | null;
  lat: number | null;
  lng: number | null;
}

/** Indirizzo già salvato: vale come scelto solo se ha via e coordinate; altrimenti resta testo da riscegliere. */
export function savedAddress(s: SavedAddress): AddressValue {
  const text = [s.street, s.streetNumber].filter(Boolean).join(" ");
  if (!s.street || s.lat == null || s.lng == null) return { text, picked: null, number: s.streetNumber };
  const label = [text, s.postalCode, s.city].filter(Boolean).join(", ");
  return {
    text,
    number: s.streetNumber,
    picked: { label, lat: s.lat, lng: s.lng, street: s.street, houseNumber: s.streetNumber, postalCode: s.postalCode, city: s.city, province: s.province },
  };
}

/** Via e civico da inviare: la via è quella del suggerimento, mai il testo spezzato. */
export function addressParts(v: AddressValue): { street: string; streetNumber: string | null; lat: number; lng: number } | null {
  const p = v.picked;
  if (!p) return null;
  return { street: p.street ?? p.label, streetNumber: v.number, lat: p.lat, lng: p.lng };
}

/** C'è del testo ma nessun suggerimento scelto: all'invio va mostrato l'errore. */
export const needsPick = (v: AddressValue): boolean => v.text.trim() !== "" && v.picked === null;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Dopo una scelta, solo il civico finale può cambiare senza perderla. */
function editPicked(v: AddressValue, text: string, kind: AddressKind): AddressValue {
  const p = v.picked;
  if (p) {
    const typed = text.trim();
    if (kind === "place" || !p.street) {
      if (text === pickedText(p, v.number, kind)) return { ...v, text };
    } else {
      if (typed === p.street) return { text, picked: p, number: null };
      // civico italiano: 12, 12A, 12 bis, 12/B, 12-14, snc (gli spazi ai bordi sono gia' tolti da trim);
      // sono ammesse anche le forme a meta' digitazione ("12/", "s", "sn"), che non diventano civico
      const m = typed.match(new RegExp(`^${escapeRegExp(p.street)}\\s+(\\d+(?:[/-]\\w*)?(?:\\s?[A-Za-z]{1,4})?|snc|sn?)$`, "i"));
      if (m) return { text, picked: p, number: /^sn?$/i.test(m[1]!) ? null : m[1]!.replace(/[/-]$/, "") };
    }
  }
  return { text, picked: null, number: null };
}

type Search = (q: string, o: { kind: AddressKind; lat?: number; lng?: number }) => Promise<GeocodeResponse>;
type ClassNames = Partial<Record<"anchor" | "input" | "list" | "option" | "status", string>>;

interface CoreProps {
  id?: string;
  kind: AddressKind;
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  /** Punto di partenza che orienta i risultati (la casa salvata del giocatore). */
  bias?: { lat: number; lng: number } | null;
  required?: boolean;
  /** Nome accessibile dell'elenco dei suggerimenti (l'etichetta del campo). */
  label?: string;
  /** Il campo ha un errore mostrato dal riquadro come `<id>-error` (FieldBox). */
  invalid?: boolean;
  /** Sostituisce il messaggio di stato (es. durante la geolocalizzazione). */
  status?: string;
  /** Mostra la nota © OpenStreetMap · Photon sotto il campo. */
  attribution?: boolean;
  classNames?: ClassNames;
  search?: Search;
}

/**
 * Campo con suggerimenti (ARIA combobox): scrive input, elenco e stato come fratelli, senza un contenitore proprio,
 * così chi lo usa decide il riquadro. Il valore conta solo se scelto dall'elenco.
 */
export function AddressSuggest({ id, kind, value, onChange, bias, required, label, invalid, status: statusOverride, attribution = true, classNames, search }: CoreProps) {
  const t = useCopy();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState("");

  const typed = value.text.trim();
  const searchable = value.picked === null && typed.length >= MIN_CHARS;
  useEffect(() => {
    const h = window.setTimeout(() => setQuery(searchable ? typed : ""), DEBOUNCE_MS);
    return () => window.clearTimeout(h);
  }, [typed, searchable]);

  const run: Search = search ?? ((q, o) => api.geo.suggest(q, o));
  // la ricerca parte solo per il testo attuale e non ancora scelto: una chiave cambiata a scelta fatta non ne rilancia una
  const live = searchable && query === typed;
  const found = useQuery({
    queryKey: ["geo", "suggest", kind, query, bias?.lat ?? null, bias?.lng ?? null],
    queryFn: () => run(query, { kind, ...(bias ? { lat: bias.lat, lng: bias.lng } : {}) }),
    enabled: live,
    staleTime: 60_000,
    retry: false,
  });

  const results = live && !found.isFetching ? (found.data?.results ?? []) : [];
  const shown = open && results.length > 0;
  const own = !searchable ? "" : found.isError && live ? t("address.unavailable") : !live || found.isFetching ? t("address.searching") : results.length ? "" : t("address.none");
  const status = statusOverride ?? own;
  const statusId = `${listId}-status`;
  const describedBy = [invalid && id ? `${id}-error` : "", status ? statusId : ""].filter(Boolean).join(" ") || undefined;
  const optionId = (i: number) => `${listId}-${i}`;

  // la voce attiva da tastiera resta visibile nella tendina che scorre
  useEffect(() => {
    if (active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, listId]);

  const choose = (r: AddressResult) => {
    setOpen(false);
    setActive(-1);
    onChange(pickAddress(r, kind));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (results.length === 0) return;
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i < 0 ? (step === 1 ? 0 : results.length - 1) : (i + step + results.length) % results.length));
    } else if (e.key === "Enter" && shown && active >= 0) {
      e.preventDefault();
      choose(results[active]!);
    } else if (e.key === "Escape" && shown) {
      e.preventDefault();
      setOpen(false);
      setActive(-1);
    }
  };

  return (
    <>
      <div className={cx(styles.anchor, classNames?.anchor)}>
        <FieldInput
          id={id}
          className={classNames?.input}
          type="text"
          role="combobox"
          aria-expanded={shown}
          aria-controls={listId}
          aria-activedescendant={shown && active >= 0 ? optionId(active) : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          required={required}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          value={value.text}
          onChange={(e) => {
            setOpen(true);
            setActive(-1);
            onChange(editPicked(value, e.target.value, kind));
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        <ul id={listId} role="listbox" aria-label={label} className={cx(styles.list, classNames?.list)} hidden={!shown}>
          {shown &&
            results.map((r, i) => (
              <li
                key={`${r.lat},${r.lng},${r.label}`}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                className={cx(styles.option, classNames?.option)}
                // il mouse non deve togliere il fuoco al campo prima del clic
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(r)}
              >
                {r.label}
              </li>
            ))}
        </ul>
      </div>
      <p id={statusId} className={cx(styles.status, classNames?.status)} role="status">
        {status}
      </p>
      {attribution && <p className={styles.attribution}>{t("address.attribution")}</p>}
    </>
  );
}

interface Props extends CoreProps {
  label: string;
  error?: string;
}

/** Campo indirizzo nel riquadro standard dei moduli. */
export function AddressCombobox({ label, error, ...core }: Props) {
  return (
    <FieldBox label={label} error={error}>
      {(id) => <AddressSuggest {...core} id={id} label={label} invalid={!!error} />}
    </FieldBox>
  );
}
