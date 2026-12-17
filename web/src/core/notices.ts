/**
 * Avvisi attivi delle strutture (#63): sempre dall'endpoint dedicato, mai dalla ricerca o dal widget salvato.
 * La chiave ["notices", ...] è invalidata dall'evento realtime `notice.updated`.
 */
import { useQueries } from "@tanstack/react-query";
import type { StructureNoticeView } from "@cecampo/shared";
import { api } from "./api";

/** L'endpoint accetta al massimo 20 strutture per richiesta: oltre, più richieste da 20, riunite in una mappa sola. */
const CHUNK = 20;
const EMPTY: Record<string, StructureNoticeView[]> = {};

/**
 * `enabled` false = non chiede nulla (la scheda non mostra avvisi in quello stato).
 * Ogni blocco ha chiave ["notices", ...ids]: l'evento realtime invalida quelli che contengono la struttura.
 */
export function useStructureNotices(structureIds: ReadonlyArray<string | null | undefined>, opts: { enabled?: boolean } = {}) {
  const ids = [...new Set(structureIds.filter((x): x is string => !!x))].sort();
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const queries = useQueries({
    queries: chunks.map((chunk) => ({
      queryKey: ["notices", ...chunk],
      queryFn: async () => (await api.player.notices(chunk)).notices,
      enabled: opts.enabled !== false,
    })),
  });
  const loaded = queries.filter((q) => q.data);
  const byStructure = loaded.length === 0 ? EMPTY : Object.assign({}, ...loaded.map((q) => q.data));
  return { byStructure, queries };
}

/**
 * Avvisi che riguardano chi guarda: quelli della struttura sempre; quelli di un campo solo se il campo è tra
 * `fieldIds` (null = campo non noto: tutti i campi della struttura). Un avviso con periodo resta solo se il periodo
 * tocca `slot` (senza slot: finché non è finito). Prima struttura, poi campi; i più recenti per primi.
 */
export function relevantNotices(list: readonly StructureNoticeView[] | undefined, fieldIds: readonly string[] | null, slot?: { startAt: string; endAt: string } | null): StructureNoticeView[] {
  const byNewest = (a: StructureNoticeView, b: StructureNoticeView) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);
  const now = Date.now();
  const all = (list ?? []).filter((n) => {
    if (!n.startsAt || !n.endsAt) return true;
    if (Date.parse(n.endsAt) <= now) return false;
    return !slot || (Date.parse(n.startsAt) < Date.parse(slot.endAt) && Date.parse(n.endsAt) > Date.parse(slot.startAt));
  });
  const whole = all.filter((n) => n.fieldId === null).sort(byNewest);
  const fields = all.filter((n) => n.fieldId !== null && (fieldIds === null || fieldIds.includes(n.fieldId))).sort(byNewest);
  return [...whole, ...fields];
}
