/** Dalla bozza in linguaggio naturale (data/ora locali, sport, filtri) a un SearchDraft del dominio. */
import type { SearchDraft } from "../domain";
import { localInstant } from "./format";
import { playerContext } from "./queries";
import type { DraftState } from "./state";
import type { TurnCtx } from "./turn";

export type DraftResolution = { draft: SearchDraft; startAt: Date } | { missing: string[] };

/** Cosa manca davvero per chiedere un riepilogo (docs/01 §2.2: solo i dettagli mancanti). */
export async function draftToSearch(t: TurnCtx, d: DraftState): Promise<DraftResolution> {
  const missing: string[] = [];
  if (!d.date) missing.push("date");
  if (!d.time) missing.push("time");
  const startAt = d.date && d.time ? localInstant(d.date, d.time) : null;
  if (d.date && d.time && !startAt) missing.push("date_or_time_invalid");
  const { prefs } = await playerContext(t.user.id);
  const footballType = d.footballType ?? prefs?.footballType ?? null;
  if (footballType == null) missing.push("football_type");
  if (missing.length > 0 || !startAt) return { missing };
  return {
    startAt,
    draft: {
      startAt,
      footballType,
      ...(d.environment ? { environment: d.environment } : {}),
      ...(d.maxPriceCents != null ? { maxPriceCents: d.maxPriceCents } : {}),
      ...(d.radiusKm != null ? { radiusKm: d.radiusKm } : {}),
    },
  };
}

/** La bozza come la vede il modello: strutture per nome, mai gli id. */
export function publicDraft(d: DraftState): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...d };
  delete rest.offered;
  delete rest.askId;
  delete rest.profileId;
  delete rest.profileName;
  if (d.profileName) rest.profile = d.profileName;
  if (d.structures) rest.structures = d.structures.map((x) => x.name);
  return rest;
}
