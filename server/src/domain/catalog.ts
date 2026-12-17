/** Catalog and eligibility: the player's filtered, ordered list (docs/01 §2.1, UC29). */
import { and, eq, ne } from "drizzle-orm";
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
  /** Orari di gioco e fuso della struttura (HH:MM locali): l'inizio di una ricerca deve cadere dentro. */
  openingTime: string;
  closingTime: string;
  timezone: string;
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

export interface ListedStructure {
  structureId: string;
  structureName: string;
  /** 1-based position in the player's order; every field of the structure shares it. */
  rank: number;
  /** The fields of the structure that pass the filters (ordered by name). */
  fieldIds: string[];
  fieldNames: string[];
  fields: CatalogField[];
  minPriceCents: number;
  maxPriceCents: number;
  environments: Array<"indoor" | "outdoor">;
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

/** Active fields of active structures; a structure whose service expired (Trello #115) takes no new searches. */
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
      openingTime: structures.openingTime,
      closingTime: structures.closingTime,
      timezone: structures.timezone,
    })
    .from(fields)
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(eq(fields.status, "active"));
  const active = await db
    .select({ id: structures.id })
    .from(structures)
    .where(and(eq(structures.status, "active"), ne(structures.serviceState, "expired")));
  const ok = new Set(active.map((s) => s.id));
  return rows.filter((r) => ok.has(r.structureId));
}

/**
 * The structure preference order, completed with the structures the player never ranked (stable by name).
 * Filters never reorder it: they only hide (docs/01 §2.1).
 */
export function structureOrder(catalog: CatalogField[], orderedStructureIds: string[]): string[] {
  const names = new Map<string, string>();
  for (const f of catalog) names.set(f.structureId, f.structureName);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of orderedStructureIds) {
    if (names.has(id) && !seen.has(id)) {
      out.push(id);
      seen.add(id);
    }
  }
  const rest = [...names.keys()]
    .filter((id) => !seen.has(id))
    .sort((a, b) => names.get(a)!.localeCompare(names.get(b)!) || a.localeCompare(b));
  return [...out, ...rest];
}

/**
 * Filtered list of structures in preference order; rank is 1-based; `list[0]` is the effective first choice.
 * A structure is listed when at least one of its fields passes the filters (format, environment, price per field,
 * radius); its price is the range of those fields.
 */
export function buildStructureList(
  catalog: CatalogField[],
  orderedStructureIds: string[],
  excludedStructureIds: string[],
  criteria: Criteria,
): ListedStructure[] {
  const excluded = new Set(excludedStructureIds);
  const byStructure = new Map<string, CatalogField[]>();
  for (const f of catalog) {
    if (excluded.has(f.structureId)) continue;
    if (criteria.footballType != null && f.footballType !== criteria.footballType) continue;
    if (criteria.environment && f.environment !== criteria.environment) continue;
    if (criteria.maxPriceCents != null && f.priceCents > criteria.maxPriceCents) continue;
    const list = byStructure.get(f.structureId) ?? [];
    list.push(f);
    byStructure.set(f.structureId, list);
  }
  const result: ListedStructure[] = [];
  for (const structureId of structureOrder(catalog, orderedStructureIds)) {
    const fs = byStructure.get(structureId);
    if (!fs) continue;
    const first = fs[0]!;
    let distanceKm: number | null = null;
    if (criteria.location) {
      // structures without coordinates do not enter distance filters (docs/03 §1)
      if (first.lat == null || first.lng == null) continue;
      distanceKm = haversineKm(criteria.location, { lat: first.lat, lng: first.lng });
      if (distanceKm > criteria.radiusKm) continue;
    }
    const sorted = [...fs].sort((a, b) => a.fieldName.localeCompare(b.fieldName) || a.fieldId.localeCompare(b.fieldId));
    const prices = sorted.map((f) => f.priceCents);
    result.push({
      structureId,
      structureName: first.structureName,
      rank: result.length + 1,
      fieldIds: sorted.map((f) => f.fieldId),
      fieldNames: sorted.map((f) => f.fieldName),
      fields: sorted,
      minPriceCents: Math.min(...prices),
      maxPriceCents: Math.max(...prices),
      environments: [...new Set(sorted.map((f) => f.environment))].sort(),
      distanceKm,
    });
  }
  return result;
}
