/**
 * Time helpers. All instants are UTC `Date`s; user-facing wall-clock times are interpreted in
 * Europe/Rome (or the structure's timezone). No dependency: Intl only, DST-correct.
 */
import { domainConfig } from "./config";

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Wall-clock parts of an instant in `tz`. */
export function utcToLocal(d: Date, tz: string = domainConfig.timezone): LocalParts {
  const out: Record<string, number> = {};
  for (const p of fmt(tz).formatToParts(d)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return {
    year: out.year!,
    month: out.month!,
    day: out.day!,
    hour: out.hour!,
    minute: out.minute!,
    second: out.second!,
  };
}

/** Offset (ms) of `tz` from UTC at the instant `d`. */
function offsetAt(d: Date, tz: string): number {
  const p = utcToLocal(d, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(d.getTime() / 1000) * 1000;
}

/** Wall-clock time in `tz` -> UTC instant. Gap times move forward, ambiguous times pick the earlier instant. */
export function localToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  tz: string = domainConfig.timezone,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const want = new Date(guess); // normalises overflowing days/hours (e.g. day 32)
  // offsets on both sides of any transition within a day of the wall-clock time
  const before = offsetAt(new Date(guess - 86_400_000), tz);
  const after = offsetAt(new Date(guess + 86_400_000), tz);
  const matches = [...new Set([guess - before, guess - after])]
    .filter((utc) => {
      const p = utcToLocal(new Date(utc), tz);
      return (
        p.year === want.getUTCFullYear() &&
        p.month === want.getUTCMonth() + 1 &&
        p.day === want.getUTCDate() &&
        p.hour === want.getUTCHours() &&
        p.minute === want.getUTCMinutes()
      );
    })
    .sort((a, b) => a - b);
  // ambiguous (autumn) -> earlier instant; non-existent (spring gap) -> shifted forward using the old offset
  return new Date(matches[0] ?? guess - before);
}

export function parseHHMM(s: string): { hour: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`invalid HH:MM "${s}"`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function parseYMD(s: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error(`invalid YYYY-MM-DD "${s}"`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export function ymd(p: { year: number; month: number; day: number }): string {
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** ISO weekday 1 (Mon) .. 7 (Sun) of a calendar date. */
export function isoWeekday(p: { year: number; month: number; day: number }): number {
  const wd = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** Calendar date + n days (pure date arithmetic, no tz). */
export function addDays(p: { year: number; month: number; day: number }, n: number) {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * Istante di un orario di FINE sul giorno locale `day`: "00:00" e' la mezzanotte che chiude quel giorno (le 00:00 del giorno dopo),
 * ogni altro orario cade nello stesso giorno. Un solo punto per chiusura, ricorrenze e strumenti dell'agente.
 */
export function localEndToUtc(day: { year: number; month: number; day: number }, hhmm: string, tz: string = domainConfig.timezone): Date {
  const t = parseHHMM(hhmm);
  const d = t.hour === 0 && t.minute === 0 ? addDays(day, 1) : day;
  return localToUtc(d.year, d.month, d.day, t.hour, t.minute, tz);
}

export function addMinutes(d: Date, minutes: number): Date {
  return new Date(d.getTime() + minutes * 60_000);
}

/** Half-open interval overlap. */
export function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Mezz'ora in millisecondi: le celle del calendario del gestore e gli orari di inizio dei giocatori (Trello #123). */
export const HALF_HOUR_MS = 30 * 60_000;

/** L'istante cade esattamente su :00 o :30 dell'ora locale di `tz` (secondi e millisecondi compresi). */
export function isHalfHour(d: Date, tz: string = domainConfig.timezone): boolean {
  if (Number.isNaN(d.getTime()) || d.getTime() % 1000 !== 0) return false;
  const p = utcToLocal(d, tz);
  return p.second === 0 && p.minute % 30 === 0;
}

/** La mezz'ora locale (:00 o :30) a cui `d` appartiene (per difetto). */
export function floorHalfHour(d: Date, tz: string = domainConfig.timezone): Date {
  const p = utcToLocal(d, tz);
  return new Date(d.getTime() - (p.minute % 30) * 60_000 - p.second * 1000 - (((d.getTime() % 1000) + 1000) % 1000));
}

/** La prima mezz'ora locale non prima di `d` (per eccesso). */
export function ceilHalfHour(d: Date, tz: string = domainConfig.timezone): Date {
  const f = floorHalfHour(d, tz);
  return f.getTime() === d.getTime() ? f : new Date(f.getTime() + HALF_HOUR_MS);
}

export const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
export const pad = (s: string) => (s.length === 4 ? `0${s}` : s);

/** «da – a» su un giorno locale (YYYY-MM-DD); se la fine precede l'inizio attraversa la mezzanotte. */
export function intervalOf(date: string, from: string, to: string, tz: string): { start: Date; end: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !HHMM.test(from) || !HHMM.test(to)) return null;
  const d = parseYMD(date);
  const probe = new Date(Date.UTC(d.year, d.month - 1, d.day));
  if (probe.getUTCFullYear() !== d.year || probe.getUTCMonth() + 1 !== d.month || probe.getUTCDate() !== d.day) return null;
  const f = parseHHMM(from);
  const t = parseHHMM(to);
  const fm = f.hour * 60 + f.minute;
  const tm = t.hour * 60 + t.minute;
  if (fm === tm) return null;
  const endDay = tm < fm ? addDays(d, 1) : d; // 23:00-01:00 attraversa la mezzanotte
  return {
    start: localToUtc(d.year, d.month, d.day, f.hour, f.minute, tz),
    end: localToUtc(endDay.year, endDay.month, endDay.day, t.hour, t.minute, tz),
  };
}
