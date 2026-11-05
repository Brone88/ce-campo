/** Catalog and eligibility: the player's filtered, ordered list (docs/01 §2.1, UC29). */
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";

const { fields, structures } = schema;

export interface CatalogField {
  fieldId: string;
  structureId: string;
  fieldName: string;
  structureName: string;
  footballType: number;
  environment: "indoor" | "outdoor";
  priceCents: number;
  lat: number | null;
  lng: number | null;
}

export interface Criteria {
  footballType?: number | null;
  environment?: "indoor" | "outdoor" | null;
  maxPriceCents?: number | null;
  /** 0-48 km (D11). */
  radiusKm: number;
  /** Search location, or the player's home. Without it the distance filter is not applied. */
  location?: { lat: number; lng: number } | null;
}

export interface ListedField extends CatalogField {
  rank: number;
  distanceKm: number | null;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371.0088;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Active fields of active structures. */
export async function loadCatalog(): Promise<CatalogField[]> {
  const rows = await db
    .select({
      fieldId: fields.id,
      structureId: structures.id,
      fieldName: fields.name,
      structureName: structures.name,
      footballType: fields.footballType,
      environment: fields.environment,
      priceCents: fields.price90Cents,
      lat: structures.lat,
      lng: structures.lng,
    })
    .from(fields)
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(eq(fields.status, "active"));
  const active = await db.select({ id: structures.id }).from(structures).where(eq(structures.status, "active"));
  const ok = new Set(active.map((s) => s.id));
  return rows.filter((r) => ok.has(r.structureId));
}

/**
 * The global preference order, completed with catalog fields the player never ranked (stable by names).
 * Filters never reorder it: they only hide (docs/01 §2.1).
 */
export function globalOrder(catalog: CatalogField[], orderedFieldIds: string[]): CatalogField[] {
  const byId = new Map(catalog.map((f) => [f.fieldId, f]));
  const seen = new Set<string>();
  const out: CatalogField[] = [];
  for (const id of orderedFieldIds) {
    const f = byId.get(id);
    if (f && !seen.has(id)) {
      out.push(f);
      seen.add(id);
    }
  }
  const rest = catalog
    .filter((f) => !seen.has(f.fieldId))
    .sort(
      (a, b) =>
        a.structureName.localeCompare(b.structureName) ||
        a.fieldName.localeCompare(b.fieldName) ||
        a.fieldId.localeCompare(b.fieldId),
    );
  return [...out, ...rest];
}

/** Filtered list in global relative order; rank is 1-based; `list[0]` is the effective first choice. */
export function buildList(
  catalog: CatalogField[],
  orderedFieldIds: string[],
  excludedFieldIds: string[],
  criteria: Criteria,
): ListedField[] {
  const excluded = new Set(excludedFieldIds);
  const result: ListedField[] = [];
  for (const f of globalOrder(catalog, orderedFieldIds)) {
    if (excluded.has(f.fieldId)) continue;
    if (criteria.footballType != null && f.footballType !== criteria.footballType) continue;
    if (criteria.environment && f.environment !== criteria.environment) continue;
    if (criteria.maxPriceCents != null && f.priceCents > criteria.maxPriceCents) continue;
    let distanceKm: number | null = null;
    if (criteria.location) {
      // structures without coordinates do not enter distance filters (docs/03 §1)
      if (f.lat == null || f.lng == null) continue;
      distanceKm = haversineKm(criteria.location, { lat: f.lat, lng: f.lng });
      if (distanceKm > criteria.radiusKm) continue;
    }
    result.push({ ...f, rank: result.length + 1, distanceKm });
  }
  return result;
}
