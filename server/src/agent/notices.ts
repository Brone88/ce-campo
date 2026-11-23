/** Avvisi di struttura e di campo (Trello #63) nel testo dell'agente: pertinenza, ordine e lettura in blocco. */
import type { ChatWidget } from "@cecampo/shared";
import { getSearch } from "../domain";
import { activeStructureNotices, type StructureNotice } from "../domain/notes";

export type NoticeMap = Map<string, StructureNotice[]>;

/**
 * Regola unica di pertinenza: gli avvisi della struttura (fieldId null) sempre; quelli di campo solo se il campo e tra
 * `fieldIds`. `fieldIds` assente = nessuna informazione sul campo: tutti gli avvisi di campo della struttura.
 * Ordine: struttura prima, poi campi; dal piu recente (come nell'app).
 */
export function relevantNotices(list: StructureNotice[] | undefined, fieldIds?: readonly string[] | null): StructureNotice[] {
  if (!list?.length) return [];
  const ids = fieldIds ? new Set(fieldIds) : null;
  const kept = list.filter((n) => n.fieldId === null || !ids || ids.has(n.fieldId));
  return [...kept.filter((n) => n.fieldId === null).reverse(), ...kept.filter((n) => n.fieldId !== null).reverse()];
}

/** Forma data al modello: testo e campo (null = tutta la struttura). */
export const noticeBrief = (n: StructureNotice) => ({ text: n.text, field: n.fieldName });

/** Chiave dei campi candidati di una struttura dentro una ricerca. */
export const searchFieldsKey = (searchId: string, structureId: string) => `${searchId}:${structureId}`;

/** Avvisi vivi per struttura e campi candidati delle schede di una ricerca senza campo assegnato (per `relevantNotices`). */
export interface NoticeContext {
  byStructure: NoticeMap;
  searchFields: Map<string, string[]>;
}

/** Le strutture dei widget che mostrano avvisi nel testo (schede di risultato, elenco strutture). */
export function noticeStructureIds(widgets: ChatWidget[]): string[] {
  const ids = new Set<string>();
  for (const w of widgets) {
    if (w.type === "result_card" && w.refs?.structureId) ids.add(w.refs.structureId);
    if (w.type === "structure_picker" || (w.type === "search_confirm" && w.items)) for (const it of w.items ?? []) ids.add(it.structureId);
  }
  return [...ids];
}

/** Una query per gli avvisi e una per ricerca (schede senza campo assegnato) per messaggio; niente senza strutture. */
export async function prefetchNotices(widgets: ChatWidget[]): Promise<NoticeContext> {
  const searchFields = new Map<string, string[]>();
  const searchIds = new Set<string>();
  for (const w of widgets) if (w.type === "result_card" && w.refs?.searchId && w.refs.structureId && !w.refs.fieldId) searchIds.add(w.refs.searchId);
  const [byStructure, searches] = await Promise.all([activeStructureNotices(noticeStructureIds(widgets)), Promise.all([...searchIds].map(async (id) => [id, await getSearch(id)] as const))]);
  for (const [id, view] of searches) for (const o of view?.options ?? []) searchFields.set(searchFieldsKey(id, o.structureId), o.fieldId ? [o.fieldId] : o.fieldIds);
  return { byStructure, searchFields };
}
