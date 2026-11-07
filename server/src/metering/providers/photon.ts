/** Geocoder Photon (komoot): ricerca indirizzi senza chiave. Nessun consumo da misurare (servizio pubblico gratuito). */
import { ProviderError } from "./errors";

export interface GeoResult {
  label: string;
  lat: number;
  lng: number;
}

const PHOTON_URL = "https://photon.komoot.io/api/";
const PHOTON_REVERSE_URL = "https://photon.komoot.io/reverse";
/** Bias di default quando l'utente non ha ancora una posizione: Roma. */
const DEFAULT_BIAS = { lat: 41.9, lng: 12.5 };

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string | undefined>;
}

/** Via e civico (o nome), CAP, citta, regione, paese: senza duplicati. */
export function addressLabel(feature: PhotonFeature): string {
  const p = feature.properties ?? {};
  const street = p.street ? [p.street, p.housenumber].filter(Boolean).join(" ") : p.name;
  const parts = [street, p.postcode, p.city || p.town || p.village || p.county, p.state, p.country].filter((x): x is string => Boolean(x));
  return [...new Set(parts)].join(", ").slice(0, 200);
}

/** GET su Photon e conversione delle feature in candidati; gli errori del provider diventano ProviderError. */
async function fetchResults(url: string, params: URLSearchParams): Promise<GeoResult[]> {
  let res: Response;
  try {
    res = await fetch(`${url}?${params}`, {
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
    const lat = c[1];
    const lng = c[0];
    out.push({ label: addressLabel(f) || `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng });
  }
  return out;
}

export function geocode(q: string, bias?: { lat: number; lng: number }): Promise<GeoResult[]> {
  const at = bias ?? DEFAULT_BIAS;
  return fetchResults(PHOTON_URL, new URLSearchParams({ q, limit: "5", lat: String(at.lat), lon: String(at.lng) }));
}

/** Indirizzo piu vicino a una coordinata (la posizione del dispositivo). */
export function reverseGeocode(lat: number, lng: number): Promise<GeoResult[]> {
  return fetchResults(PHOTON_REVERSE_URL, new URLSearchParams({ lat: String(lat), lon: String(lng), limit: "1" }));
}
