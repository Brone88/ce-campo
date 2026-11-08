/** /api/geo/* — suggerimenti di indirizzi e geocoding inverso (Photon). Pubblico: serve anche in registrazione e all'admin. */
import { Router } from "express";
import { geocode, reverseGeocode, type GeoKind, type GeoResult } from "../../metering/providers/photon";
import { ProviderError } from "../../metering/providers/errors";
import type { AppOptions } from "../../http/options";
import { limiter } from "../../http/ratelimit";
import { httpError } from "../../http/util";

/** Un solo candidato per etichetta (confronto senza maiuscole e spazi ai bordi). */
export function dedupeByLabel<T extends { label: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = i.label.trim().toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; results: GeoResult[] }>();

/** Svuota la cache dei suggerimenti (solo per i test). */
export function clearGeoCache(): void {
  cache.clear();
}

async function cached(key: string, load: () => Promise<GeoResult[]>): Promise<GeoResult[]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.results;
  const results = dedupeByLabel(await load());
  cache.delete(key);
  cache.set(key, { at: Date.now(), results });
  // Mappa ordinata per inserimento: oltre il tetto si scarta la voce piu' vecchia.
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return results;
}

const num = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);

export function geoRouter(opts: AppOptions): Router {
  const r = Router();
  const geoLimit = limiter(opts.rateLimit, 60_000, 60);

  /** Candidati per un testo. Il bias (lat/lng) c'e' solo se il client lo manda. */
  r.get("/suggest", geoLimit, async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q.length < 3 || q.length > 200) throw httpError(400, "invalid_query");
    const kind: GeoKind | undefined = req.query.kind === "address" ? "address" : req.query.kind === "place" ? "place" : undefined;
    if (!kind) throw httpError(400, "invalid_query");
    const lat = num(req.query.lat);
    const lng = num(req.query.lng);
    const bias = Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
    const key = `${kind}|${q.toLowerCase()}|${bias ? `${bias.lat.toFixed(2)},${bias.lng.toFixed(2)}` : "-"}`;
    try {
      res.json({ results: await cached(key, () => geocode(q, { kind, bias })) });
    } catch (e) {
      if (e instanceof ProviderError) throw httpError(502, "geocoder_unavailable");
      throw e;
    }
  });

  /** «Usa la mia posizione»: da una coordinata del dispositivo all'indirizzo piu vicino. */
  r.get("/reverse", geoLimit, async (req, res) => {
    const lat = num(req.query.lat);
    const lng = num(req.query.lng);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) throw httpError(400, "invalid_query");
    try {
      res.json({ results: dedupeByLabel(await reverseGeocode(lat, lng)) });
    } catch (e) {
      if (e instanceof ProviderError) throw httpError(502, "geocoder_unavailable");
      throw e;
    }
  });

  return r;
}
