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

/**
 * Stato di un campo indirizzo: il testo digitato, il suggerimento scelto, il civico (a mano o di Photon) e il CAP.
 * Il CAP lo scrive sempre l'utente (o è quello già salvato): non arriva mai dal suggerimento.
 */
export interface AddressValue {
  text: string;
  picked: AddressResult | null;
  number: string | null;
  postalCode: string | null;
}

export const emptyAddress: AddressValue = { text: "", picked: null, number: null, postalCode: null };

const MIN_CHARS = 3;
const DEBOUNCE_MS = 300;

/** "Comune (SIGLA)": il comune con la provincia tra parentesi se c'è. */
const cityWithProvince = (city: string | null, province: string | null) => (city ? `${city}${province ? ` (${province})` : ""}` : null);

/** Testo mostrato dopo la scelta: "<via>, <comune> (<sigla>)" per gli indirizzi (senza civico né CAP), l'etichetta per i luoghi. */
export function pickedText(r: AddressResult, kind: AddressKind): string {
  return kind === "place" ? r.label : [r.street ?? r.label, cityWithProvince(r.city, r.province)].filter(Boolean).join(", ");
}

export function pickAddress(r: AddressResult, kind: AddressKind): AddressValue {
  return { text: pickedText(r, kind), picked: r, number: r.houseNumber, postalCode: null };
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

/**
 * Indirizzo già salvato: vale come scelto solo se ha via e coordinate; altrimenti resta testo ("via, comune") da riscegliere.
 * Il civico è sempre a parte.
 */
export function savedAddress(s: SavedAddress): AddressValue {
  if (!s.street || s.lat == null || s.lng == null) {
    return { text: [s.street, s.city].filter(Boolean).join(", "), picked: null, number: s.streetNumber, postalCode: s.postalCode };
  }
  const place = cityWithProvince(s.city, s.province);
  return {
    text: [s.street, place].filter(Boolean).join(", "),
    number: s.streetNumber,
    postalCode: s.postalCode,
    picked: {
      label: [s.street, place].filter(Boolean).join(", "),
      lat: s.lat,
      lng: s.lng,
      street: s.street,
      houseNumber: s.streetNumber,
      postalCode: s.postalCode,
      city: s.city,
      province: s.province,
    },
  };
}

/** Il valore è quello di partenza, senza modifiche (testo, civico, CAP e scelta). */
export const sameAddress = (a: AddressValue, b: AddressValue): boolean =>
  a.text === b.text && a.picked === b.picked && (a.number ?? "") === (b.number ?? "") && (a.postalCode ?? "") === (b.postalCode ?? "");

/** Cinque cifre: il CAP da inviare. */
export const isCap = (s: string | null): s is string => !!s && /^\d{5}$/.test(s);

/** Dati da inviare: la via è quella del suggerimento, mai il testo digitato. Senza scelta, comune o CAP valido: `null`. */
export function addressParts(v: AddressValue): {
  street: string;
  streetNumber: string | null;
  postalCode: string;
  city: string;
  province: string | null;
  lat: number;
  lng: number;
} | null {
  const p = v.picked;
  const cap = v.postalCode?.trim() ?? null;
  if (!p || !p.city || !isCap(cap)) return null;
  return { street: p.street ?? p.label, streetNumber: v.number?.trim() || null, postalCode: cap, city: p.city, province: p.province, lat: p.lat, lng: p.lng };
}

/** C'è del testo ma nessun suggerimento utilizzabile (nessuna scelta, o senza comune): all'invio va mostrato l'errore. */
export const needsPick = (v: AddressValue): boolean => v.text.trim() !== "" && (v.picked === null || !v.picked.city);

/** Qualsiasi modifica del testo toglie la scelta; civico e CAP restano come sono. */
function editPicked(v: AddressValue, text: string): AddressValue {
  return { ...v, text, picked: null };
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
  /** Mostra la nota di attribuzione sotto il campo. */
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
    const next = pickAddress(r, kind);
    // civico e CAP già scritti restano: la scelta porta il civico solo se ne ha uno, il CAP mai
    onChange({ ...next, number: next.number ?? value.number, postalCode: value.postalCode });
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
            onChange(editPicked(value, e.target.value));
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

interface StructureAddressProps {
  /** Etichette dei tre campi: indirizzo, civico, CAP. */
  labels: { address: string; civico: string; cap: string };
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  required?: boolean;
  /** Indirizzo salvato: finché il valore è uguale non c'è nulla da inviare, quindi il CAP non è obbligatorio. */
  initial?: AddressValue;
  error?: string;
  search?: Search;
}

/**
 * Indirizzo di una struttura: ricerca (via, comune e provincia vengono dalla scelta), civico facoltativo e CAP.
 * Il CAP è sempre un campo di testo scritto dall'utente; è obbligatorio quando l'indirizzo sta per essere inviato.
 */
export function StructureAddress({ labels, value, onChange, required, initial, error, search }: StructureAddressProps) {
  const sending = (required || value.text.trim() !== "") && !(initial && sameAddress(value, initial));
  const onAddress = (next: AddressValue) => {
    // indirizzo svuotato: anche civico e CAP vanno via, come nel salvataggio
    if (next.text.trim() === "") return onChange({ ...next, number: null, postalCode: null });
    // scelto un altro comune: il CAP salvato era del vecchio comune, quello scritto dall'utente resta
    const savedCity = initial?.picked?.city;
    if (next.picked?.city && savedCity && next.picked.city !== savedCity && next.postalCode === initial?.postalCode) return onChange({ ...next, postalCode: null });
    onChange(next);
  };
  return (
    <>
      <AddressCombobox kind="address" label={labels.address} required={required} value={value} onChange={onAddress} error={error} search={search} />
      <FieldBox label={labels.civico}>
        {(id) => <FieldInput id={id} maxLength={10} autoComplete="off" value={value.number ?? ""} onChange={(e) => onChange({ ...value, number: e.target.value || null })} />}
      </FieldBox>
      <FieldBox label={labels.cap}>
        {(id) => (
          <FieldInput
            id={id}
            required={sending}
            inputMode="numeric"
            pattern="^\d{5}$"
            maxLength={5}
            autoComplete="postal-code"
            value={value.postalCode ?? ""}
            onChange={(e) => onChange({ ...value, postalCode: e.target.value || null })}
          />
        )}
      </FieldBox>
    </>
  );
}
