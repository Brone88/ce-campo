import { localParts } from "../../pages/gestore/time";

const CALENDAR_PREFIX = "calendar:";

/**
 * Traduce il target di un'azione di navigazione in un percorso dell'app.
 * Il server manda `calendar:<fieldId>:<iso>` (l'ISO ha i suoi due punti: si divide solo al primo);
 * qui diventa il Calendario su campo e giorno (Europe/Rome). Data non valida: resta il campo, senza `giorno`.
 * Ogni altro target passa com'è.
 */
export function navTarget(target: string): string {
  if (!target.startsWith(CALENDAR_PREFIX)) return target;
  const rest = target.slice(CALENDAR_PREFIX.length);
  const cut = rest.indexOf(":");
  const fieldId = cut < 0 ? rest : rest.slice(0, cut);
  const iso = cut < 0 ? "" : rest.slice(cut + 1);
  const params = new URLSearchParams({ campo: fieldId });
  const when = new Date(iso);
  if (iso && !Number.isNaN(when.getTime())) params.set("giorno", localParts(when, "Europe/Rome").date);
  return `/gestore/calendario?${params.toString()}`;
}
