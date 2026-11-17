/**
 * Foto mostrata al giocatore per (struttura, formato): il primo campo ATTIVO ordinato per preferito, nome, id.
 * Regola stretta: se quel campo non ha foto il risultato e' null, anche se altri campi del formato ne hanno.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { photoUrlOf } from "../storage/field-photos";

const { fields } = schema;

export interface PhotoGroup {
  structureId: string;
  footballType: number;
}
const groupKey = (g: PhotoGroup) => `${g.structureId}:${g.footballType}`;

/** Versione batch: una query per tutte le strutture. Chiave della mappa: `structureId:footballType`. */
export async function groupPhotoUrls(groups: PhotoGroup[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (groups.length === 0) return out;
  const wanted = new Set(groups.map(groupKey));
  const rows = await db
    .select({ id: fields.id, structureId: fields.structureId, footballType: fields.footballType, photoKey: fields.photoKey })
    .from(fields)
    .where(and(eq(fields.status, "active"), inArray(fields.structureId, [...new Set(groups.map((g) => g.structureId))])))
    .orderBy(desc(fields.preferred), asc(fields.name), asc(fields.id));
  for (const r of rows) {
    const k = groupKey(r);
    if (wanted.has(k) && !out.has(k)) out.set(k, photoUrlOf(r));
  }
  for (const k of wanted) if (!out.has(k)) out.set(k, null);
  return out;
}

export async function groupPhotoUrl(structureId: string, footballType: number): Promise<string | null> {
  return (await groupPhotoUrls([{ structureId, footballType }])).get(groupKey({ structureId, footballType })) ?? null;
}

/** photoUrl dei campi indicati (null se senza foto). */
export async function fieldPhotoUrls(fieldIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (fieldIds.length === 0) return out;
  const rows = await db.select({ id: fields.id, photoKey: fields.photoKey }).from(fields).where(inArray(fields.id, [...new Set(fieldIds)]));
  for (const r of rows) out.set(r.id, photoUrlOf(r));
  return out;
}

/** Opzione di ricerca: con campo assegnato la foto di quel campo, altrimenti la regola del gruppo. Stesso ordine dell'input. */
export async function optionPhotoUrls(items: Array<PhotoGroup & { fieldId: string | null }>): Promise<Array<string | null>> {
  const [byField, byGroup] = await Promise.all([
    fieldPhotoUrls(items.flatMap((i) => (i.fieldId ? [i.fieldId] : []))),
    groupPhotoUrls(items.filter((i) => !i.fieldId)),
  ]);
  return items.map((i) => (i.fieldId ? (byField.get(i.fieldId) ?? null) : (byGroup.get(groupKey(i)) ?? null)));
}
