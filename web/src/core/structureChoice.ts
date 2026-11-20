/**
 * Scelta delle strutture di UNA ricerca (Trello #77): ordine e spunte sull'ordine COMPLETO del catalogo.
 * Le strutture nascoste dai filtri (formato, prezzo, raggio…) restano al loro posto e con la loro spunta,
 * così cambiare formato non perde nulla. Lo stato è locale: il profilo non cambia mai.
 */
import type { SearchRequest } from "@cecampo/shared";

export interface StructureChoice {
  /** Tutte le strutture del catalogo, in ordine di preferenza. */
  order: string[];
  /** Quelle non spuntate (escluse da questa ricerca). */
  excluded: Set<string>;
}

export interface VisibleStructure {
  id: string;
  checked: boolean;
}

type Overrides = NonNullable<SearchRequest["overrides"]>;

/** Punto di partenza: l'ordine completato dal server e le esclusioni del profilo. */
export function seedChoice(fullOrder: string[], excludedIds: string[]): StructureChoice {
  return { order: [...fullOrder], excluded: new Set(excludedIds) };
}

/** Scelta salvata nella bozza (`overrides`), se c'è. */
export function choiceFromOverrides(overrides: SearchRequest["overrides"] | undefined): StructureChoice | null {
  if (!overrides?.orderedStructureIds) return null;
  return { order: [...overrides.orderedStructureIds], excluded: new Set(overrides.excludedStructureIds ?? []) };
}

/** Allinea la scelta al catalogo attuale: toglie gli id spariti, accoda i nuovi in fondo secondo l'ordine del server. */
export function reconcile(choice: StructureChoice, fullOrder: string[]): StructureChoice {
  const known = new Set(fullOrder);
  const kept = choice.order.filter((id) => known.has(id));
  const have = new Set(kept);
  const order = [...kept, ...fullOrder.filter((id) => !have.has(id))];
  const excluded = new Set([...choice.excluded].filter((id) => known.has(id)));
  return { order, excluded };
}

/** Le strutture visibili (quelle che passano i filtri) nell'ordine della scelta, con la spunta. */
export function visibleStructures(choice: StructureChoice, visibleIds: string[]): VisibleStructure[] {
  const visible = new Set(visibleIds);
  return choice.order.filter((id) => visible.has(id)).map((id) => ({ id, checked: !choice.excluded.has(id) }));
}

/**
 * Applica a `choice` ciò che l'utente ha fatto sulla lista visibile: il nuovo ordine delle visibili occupa
 * gli STESSI posti che le visibili occupavano nell'ordine completo (le nascoste non si spostano), e le spunte
 * delle visibili sostituiscono le precedenti (quelle delle nascoste restano).
 */
export function applyVisible(choice: StructureChoice, next: VisibleStructure[]): StructureChoice {
  const nextIds = new Set(next.map((n) => n.id));
  const order = [...choice.order];
  const slots = order.flatMap((id, i) => (nextIds.has(id) ? [i] : []));
  next.forEach((n, k) => {
    const slot = slots[k];
    if (slot !== undefined) order[slot] = n.id;
  });
  const excluded = new Set([...choice.excluded].filter((id) => !nextIds.has(id)));
  for (const n of next) if (!n.checked) excluded.add(n.id);
  return { order, excluded };
}

/** Per la richiesta: ordine completo ed esclusioni di questa ricerca. */
export function toOverrides(choice: StructureChoice): Pick<Overrides, "orderedStructureIds" | "excludedStructureIds"> {
  return { orderedStructureIds: [...choice.order], excludedStructureIds: [...choice.excluded] };
}

/** Richiesta senza la scelta delle strutture (resta `mode`): è la chiave dell'anteprima, che dipende solo da criteri e profilo. */
export function withoutStructures(request: SearchRequest): SearchRequest {
  const { overrides, ...rest } = request;
  if (!overrides) return request;
  const { orderedStructureIds: _o, excludedStructureIds: _e, ...mode } = overrides;
  return Object.keys(mode).length > 0 ? { ...rest, overrides: mode } : rest;
}

/** Richiesta con la scelta delle strutture (e `mode` se c'è). */
export function withChoice(request: SearchRequest, choice: StructureChoice | null): SearchRequest {
  const base = withoutStructures(request);
  if (!choice) return base;
  return { ...base, overrides: { ...base.overrides, ...toOverrides(choice) } };
}
