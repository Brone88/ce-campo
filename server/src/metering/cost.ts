/**
 * Costo effettivo di un evento di consumo (docs/07 §3): il costo reale del fornitore, se riconciliato,
 * altrimenti la stima. Ogni somma dei report passa da qui, mai da `costMicros` direttamente.
 */
import { sql } from "drizzle-orm";
import { schema } from "../db/client";

/** Espressione SQL su `usage_events` (drizzle). */
export const effectiveCostSql = sql`coalesce(${schema.usageEvents.actualCostMicros}, ${schema.usageEvents.costMicros})`;

/** Stessa espressione per SQL grezzo, con l'alias della tabella. */
export const effectiveCostRaw = (alias: string) => `coalesce(${alias}.actual_cost_micros, ${alias}.cost_micros)`;

/** Somma di un gruppo di eventi: i `missing` restano fuori (mai 0), i riconciliati contano anche se erano `missing`. */
export const sumEffectiveCostSql = sql`coalesce(sum(${effectiveCostSql}) filter (where ${schema.usageEvents.missing} = false or ${schema.usageEvents.actualCostMicros} is not null), 0)`;

/** Costo di un evento gia' letto. */
export const effectiveCost = (e: { missing: boolean; costMicros: number | null; actualCostMicros?: number | null }): number =>
  e.actualCostMicros ?? (e.missing ? 0 : (e.costMicros ?? 0));

/** Come `effectiveCost`, ma `null` se non c'e' ne' costo reale ne' stima (evento da mostrare, non da sommare). */
export const effectiveCostOrNull = (e: { costMicros: number | null; actualCostMicros?: number | null }): number | null => e.actualCostMicros ?? e.costMicros;
