import { localParts } from "../../pages/gestore/time";

const CALENDAR_PREFIX = "calendar:";

/**
 * Il target `calendar:<fieldId>:<iso>` mandato dal server (l'ISO ha i suoi due punti: si divide solo al primo).
 * `when` è l'istante, o `null` se la data manca o non è valida. Ogni altro target: `null`.
 */
export function parseCalendarTarget(target: string): { fieldId: string; when: Date | null } | null {
  if (!target.startsWith(CALENDAR_PREFIX)) return null;
  const rest = target.slice(CALENDAR_PREFIX.length);
  const cut = rest.indexOf(":");
  const fieldId = cut < 0 ? rest : rest.slice(0, cut);
  const iso = cut < 0 ? "" : rest.slice(cut + 1);
  const when = new Date(iso);
  return { fieldId, when: iso && !Number.isNaN(when.getTime()) ? when : null };
}

/**
 * Traduce il target di un'azione di navigazione in un percorso dell'app.
 * Il server manda `calendar:<fieldId>:<iso>`; qui diventa il Calendario su campo e giorno (Europe/Rome).
 * Data non valida: resta il campo, senza `giorno`. Ogni altro target passa com'è.
 */
export function navTarget(target: string): string {
  const parsed = parseCalendarTarget(target);
  if (!parsed) return target;
  const params = new URLSearchParams({ campo: parsed.fieldId });
  if (parsed.when) params.set("giorno", localParts(parsed.when, "Europe/Rome").date);
  return `/gestore/calendario?${params.toString()}`;
}
