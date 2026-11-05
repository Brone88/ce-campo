/** Argomenti di delega in forma testuale (date/orari locali) -> DelegationSpec del dominio. */
import type { DelegationSpec } from "../../domain";
import { localInstant } from "../format";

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
    return startAt ? { spec: { kind: "single", fieldId: g.fieldId, startAt } } : { error: "date_and_time_required" };
  }
  if (g.kind === "multiple") {
    const from = g.date && g.from_time ? localInstant(g.date, g.from_time) : null;
    const to = g.date && g.to_time ? localInstant(g.date, g.to_time) : null;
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
