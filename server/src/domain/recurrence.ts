/**
 * Espansione di una regola di ricorrenza in giorni (Trello #103 per «Segna aperto», #112 per occupazioni e chiusure):
 * giorni della settimana, finestra oraria locale convertita in UTC, limite di 400 giorni, date escluse.
 * Un solo punto per le tre: ogni caller decide che cosa fare della finestra di ogni giorno.
 */
import { addDays, isoWeekday, localToUtc, parseHHMM, parseYMD, ymd } from "./time";

export interface RecurrenceRule {
  /** ISO weekdays: 1 = Monday .. 7 = Sunday. */
  weekdays: number[];
  fromTime: string; // HH:MM local
  toTime: string; // HH:MM local
  periodFrom: string; // YYYY-MM-DD
  periodTo: string; // YYYY-MM-DD
  exceptions?: string[]; // YYYY-MM-DD
}

export interface RecurrenceDay {
  /** `YYYY-MM-DD` locale. */
  date: string;
  day: { year: number; month: number; day: number };
  /** La finestra `fromTime`-`toTime` di quel giorno, in UTC. */
  start: Date;
  end: Date;
  exception: boolean;
}

export const MAX_PERIOD_MS = 400 * 24 * 3600_000;

export function recurrenceDays(rule: RecurrenceRule, tz: string): RecurrenceDay[] | { error: "period_too_long" } {
  const exceptions = new Set(rule.exceptions ?? []);
  const from = parseHHMM(rule.fromTime);
  const to = parseHHMM(rule.toTime);
  const pf = parseYMD(rule.periodFrom);
  const pt = parseYMD(rule.periodTo);
  if (Date.UTC(pt.year, pt.month - 1, pt.day) - Date.UTC(pf.year, pf.month - 1, pf.day) > MAX_PERIOD_MS) return { error: "period_too_long" };
  const out: RecurrenceDay[] = [];
  let day = pf;
  for (let i = 0; i < 402 && ymd(day) <= ymd(pt); i++, day = addDays(day, 1)) {
    if (!rule.weekdays.includes(isoWeekday(day))) continue;
    out.push({
      date: ymd(day),
      day,
      start: localToUtc(day.year, day.month, day.day, from.hour, from.minute, tz),
      end: localToUtc(day.year, day.month, day.day, to.hour, to.minute, tz),
      exception: exceptions.has(ymd(day)),
    });
  }
  return out;
}
