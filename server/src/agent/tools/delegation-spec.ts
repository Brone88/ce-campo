/** Argomenti di «Segna disponibile» in forma testuale (date/orari locali) -> DelegationSpec del dominio. */
import { dayRange, type DelegationSpec } from "../../domain";
import { localEndInstant, localInstant } from "../format";

export interface DelegationArgs {
  kind: "single" | "multiple" | "recurring";
  fieldId: string;
  date?: string;
  time?: string;
  from_time?: string;
  to_time?: string;
  weekdays?: number[];
  period_from?: string;
  period_to?: string;
  exceptions?: string[];
}

export function buildDelegationSpec(a: Record<string, unknown>): { spec: DelegationSpec } | { error: string } {
  const g = a as unknown as DelegationArgs;
  if (!g.fieldId) return { error: "field_required" };
  if (g.kind === "single") {
    const startAt = g.date && g.time ? localInstant(g.date, g.time) : null;
    if (!startAt) return { error: "date_and_time_required" };
    // senza to_time una partita (90'); con to_time l'intervallo scelto (alla mezz'ora, Trello #123)
    const endAt = g.to_time ? localEndInstant(g.date!, g.to_time) : null;
    if (g.to_time && !(endAt && startAt < endAt)) return { error: "range_required" };
    return { spec: { kind: "single", fieldId: g.fieldId, startAt, ...(endAt ? { endAt } : {}) } };
  }
  if (g.kind === "multiple") {
    const from = g.date && g.from_time ? localInstant(g.date, g.from_time) : null;
    const to = g.date && g.to_time ? localEndInstant(g.date, g.to_time) : null;
    return from && to && from < to ? { spec: { kind: "multiple", fieldId: g.fieldId, from, to } } : { error: "range_required" };
  }
  if (g.kind === "recurring") {
    if (!g.weekdays?.length || !g.from_time || !g.to_time || !g.period_from || !g.period_to) return { error: "recurrence_incomplete" };
    if (g.weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) return { error: "weekdays_invalid" };
    return {
      spec: {
        kind: "recurring",
        fieldId: g.fieldId,
        weekdays: g.weekdays,
        fromTime: g.from_time,
        toTime: g.to_time,
        periodFrom: g.period_from,
        periodTo: g.period_to,
        exceptions: g.exceptions ?? [],
      },
    };
  }
  return { error: "kind_invalid" };
}

/**
 * Come `buildDelegationSpec`, ma `multiple` con la sola data vale tutto il giorno della struttura (dall'apertura alla chiusura).
 * Anteprima e conferma costruiscono la richiesta con gli stessi argomenti: stesso spec.
 */
export function buildOpenSpec(
  a: Record<string, unknown>,
  st: { openingTime: string; closingTime: string; timezone: string },
): { spec: DelegationSpec } | { error: string } {
  const g = a as unknown as DelegationArgs;
  if (g.kind === "multiple" && g.date && !g.from_time && !g.to_time) {
    if (!g.fieldId) return { error: "field_required" };
    const day = dayRange(g.date, st);
    return day ? { spec: { kind: "multiple", fieldId: g.fieldId, from: day.from, to: day.to } } : { error: "range_required" };
  }
  return buildDelegationSpec(a);
}
