/**
 * L'«altro orario libero» di un «no» (Trello #126): «da – a» come orari (HH:MM) sul giorno della verifica, nel fuso della struttura.
 * Le regole rispecchiano `resolveFreeInterval` in server/src/domain/checkAlternative.ts e devono restare allineate.
 * Rispecchia `resolveFreeInterval` del server (mezzanotte, spostamenti entro 6 ore, passato, sovrapposizione, copertura): il server resta
 * l'autorità, qui serve a dire l'errore prima dell'invio.
 */
import { addDays, localParts } from "./time";

export type FreeCode = "unclear" | "same" | "past" | "half_hour" | "overlaps_busy" | "covers_slot";

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const SIX_HOURS = 6 * 3600_000;

/** L'orario è su :00 o :30 (testo HH:MM). */
export const isHalfHourText = (hm: string): boolean => /^\d{1,2}:[03]0$/.test(hm);

const minutesOf = (hm: string): number => {
  const [h = "0", m = "0"] = hm.split(":");
  return Number(h) * 60 + Number(m);
};

/** Istante UTC dell'ora locale `ymd` + `minutes` nel fuso `tz` (minutes può superare 1440). */
export function localInstant(ymdDay: string, minutes: number, tz: string): number {
  const [y, m, d] = ymdDay.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, 0, minutes);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const p = localParts(new Date(guess), tz);
    const [py, pm, pd] = p.date.split("-").map(Number) as [number, number, number];
    const shown = Date.UTC(py, pm - 1, pd, 0, minutesOf(p.time));
    const diff = wall - shown;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

const intervalOf = (day: string, from: string, to: string, tz: string): { start: number; end: number } | null => {
  const fm = minutesOf(from);
  const tm = minutesOf(to);
  if (fm === tm) return null;
  return { start: localInstant(day, fm, tz), end: localInstant(day, tm < fm ? tm + 1440 : tm, tz) };
};

export function resolveFreeInterval(input: {
  checkStartAt: string;
  checkEndAt: string;
  tz: string;
  from: string;
  to: string;
  /** L'intervallo occupato (ISO), se valido. */
  busy?: { from: string; to: string };
  now?: Date;
}): { ok: true; start: number; end: number } | { ok: false; code: FreeCode } {
  const { tz } = input;
  const checkStart = new Date(input.checkStartAt).getTime();
  const checkEnd = new Date(input.checkEndAt).getTime();
  const now = (input.now ?? new Date()).getTime();
  if (!HHMM.test(input.from) || !HHMM.test(input.to)) return { ok: false, code: "unclear" };
  if (minutesOf(input.from) === minutesOf(input.to)) return { ok: false, code: "same" };
  const day = localParts(input.checkStartAt, tz).date;
  let iv = intervalOf(day, input.from, input.to, tz)!; // from ≠ to: mai null
  // una verifica che attraversa (o finisce a) mezzanotte: «00:30 – 02:00» detto di 23:00–00:30 è il giorno dopo
  if (iv.end <= checkStart) {
    const shifted = intervalOf(addDays(day, 1), input.from, input.to, tz);
    if (shifted && shifted.start > checkStart && shifted.start - checkEnd <= SIX_HOURS) iv = shifted;
  }
  // una verifica appena dopo mezzanotte: «22:00 – 23:30» detto di 00:30–02:00 è la sera prima
  if (iv.start - checkEnd > SIX_HOURS) {
    const prev = intervalOf(addDays(day, -1), input.from, input.to, tz);
    if (prev && prev.end <= checkEnd && prev.start >= checkStart - SIX_HOURS) {
      if (prev.end <= now) return { ok: false, code: "past" };
      iv = prev;
    }
  }
  if (iv.end <= now) return { ok: false, code: "past" };
  if (!isHalfHourText(input.from) || !isHalfHourText(input.to)) return { ok: false, code: "half_hour" };
  if (input.busy) {
    const bf = new Date(input.busy.from).getTime();
    const bt = new Date(input.busy.to).getTime();
    if (bf < iv.end && iv.start < bt) return { ok: false, code: "overlaps_busy" };
  }
  if (iv.start <= checkStart && iv.end >= checkEnd) return { ok: false, code: "covers_slot" };
  return { ok: true, start: iv.start, end: iv.end };
}
