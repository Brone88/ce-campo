/** Geocoder Photon (komoot): ricerca indirizzi senza chiave. Nessun consumo da misurare (servizio pubblico gratuito). */
import { ITALY_BBOX, provinceCode } from "@cecampo/shared";
import { env } from "../../config/env";
import { ProviderError } from "./errors";

export interface GeoResult {
  label: string;
  lat: number;
  lng: number;
  street: string | null;
  houseNumber: string | null;
  postalCode: string | null;
  city: string | null;
  /** Sigla (es. "RM"); `null` se Photon non da' una provincia riconoscibile. */
  province: string | null;
}

/** `address`: via (e civico) per le strutture; `place`: qualsiasi luogo (posizione del giocatore). */
export type GeoKind = "address" | "place";

interface PhotonProps {
  name?: string | null;
  street?: string | null;
  housenumber?: string | null;
  postcode?: string | null;
  city?: string | null;
  town?: string | null;
  village?: string | null;
  county?: string | null;
  state?: string | null;
  country?: string | null;
  countrycode?: string | null;
  type?: string | null;
  osm_key?: string | null;
}
interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: PhotonProps;
}

const base = () => (env.PHOTON_URL ?? "https://photon.komoot.io").replace(/\/+$/, "");
const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

/** Via e civico (o nome), CAP, citta, regione, paese: senza duplicati. Etichetta dei luoghi generici. */
export function addressLabel(feature: PhotonFeature): string {
  const p = feature.properties ?? {};
  const street = p.street ? [p.street, p.housenumber].filter(Boolean).join(" ") : p.name;
  const parts = [street, p.postcode, p.city || p.town || p.village || p.county, p.state, p.country].filter((x): x is string => Boolean(x));
  return [...new Set(parts)].join(", ").slice(0, 200);
}

/** Parti strutturate di una feature. Il nome della via sta in `street` (type house) o in `name` (type street). */
function parts(p: PhotonProps) {
  const isStreet = p.type === "street";
  return {
    street: clean(isStreet ? p.name : p.street),
    houseNumber: isStreet ? null : clean(p.housenumber),
    postalCode: clean(p.postcode),
    city: clean(p.city ?? p.town ?? p.village ?? (p.type === "city" ? p.name : null)),
    province: provinceCode(p.county, p.state),
  };
}

/** "<via>[ <civico>], <citta>[ (<PROV>)]": senza CAP (lo scrive l'utente), i pezzi mancanti si omettono. */
export function structuredLabel(x: { street: string | null; houseNumber: string | null; city: string | null; province: string | null }): string {
  const line1 = [x.street, x.houseNumber].filter(Boolean).join(" ");
  const city = x.city ? `${x.city}${x.province ? ` (${x.province})` : ""}` : "";
  return [line1, city].filter(Boolean).join(", ").slice(0, 200);
}

/** GET su Photon e conversione delle feature in candidati; gli errori del provider diventano ProviderError. */
async function fetchResults(path: string, params: URLSearchParams, kind: GeoKind | "reverse"): Promise<GeoResult[]> {
  let res: Response;
  try {
    res = await fetch(`${base()}${path}?${params}`, {
      headers: { "User-Agent": "ce-campo/1.0", Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    throw new ProviderError(`Photon network error: ${(e as Error).message}`, "photon", true);
  }
  if (!res.ok) throw new ProviderError(`Photon ${res.status}`, "photon", res.status === 429 || res.status >= 500, String(res.status));
  const body = (await res.json().catch(() => ({}))) as { features?: PhotonFeature[] };
  const out: GeoResult[] = [];
  for (const f of body.features ?? []) {
    const c = f.geometry?.coordinates;
    if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    const p = f.properties ?? {};
    if (p.countrycode && p.countrycode.toUpperCase() !== "IT") continue;
    const x = parts(p);
    if (kind === "address") {
      // Solo vie e civici: niente comuni, POI o fermate (osm_key highway di tipo house) nel campo "Via/piazza".
      if (p.type !== "street" && p.type !== "house") continue;
      if (p.type === "house" && p.osm_key === "highway") continue;
      // senza comune l'indirizzo non e' utilizzabile (la struttura salva via, comune e provincia insieme)
      if (!x.street || !x.city) continue;
    }
    const lat = c[1];
    const lng = c[0];
    const label = kind === "address" ? structuredLabel(x) : addressLabel(f);
    out.push({ label: label || `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng, ...x });
  }
  return out;
}

export function geocode(q: string, opts: { kind?: GeoKind; bias?: { lat: number; lng: number } } = {}): Promise<GeoResult[]> {
  const kind = opts.kind ?? "place";
  const params = new URLSearchParams({ q, limit: kind === "address" ? "10" : "5", bbox: `${ITALY_BBOX.west},${ITALY_BBOX.south},${ITALY_BBOX.east},${ITALY_BBOX.north}` });
  if (kind === "address") {
    params.append("layer", "street");
    params.append("layer", "house");
  }
  if (opts.bias) {
    params.set("lat", String(opts.bias.lat));
    params.set("lon", String(opts.bias.lng));
  }
  return fetchResults("/api/", params, kind);
}

/** Indirizzo piu vicino a una coordinata (la posizione del dispositivo). */
export function reverseGeocode(lat: number, lng: number): Promise<GeoResult[]> {
  return fetchResults("/reverse", new URLSearchParams({ lat: String(lat), lon: String(lng), limit: "1" }), "reverse");
}
