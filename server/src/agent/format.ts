/** Formattazione italiana di date e orari (Europe/Rome), senza dipendenze. */
import { domainConfig } from "../domain/config";
import { addDays, localEndToUtc, localToUtc, utcToLocal, ymd } from "../domain/time";

const tz = () => domainConfig.timezone;

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

export function hhmm(d: Date): string {
  return new Intl.DateTimeFormat("it-IT", { timeZone: tz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

/** «Venerdì 30 ottobre» */
export function dayLabel(d: Date): string {
  return cap(new Intl.DateTimeFormat("it-IT", { timeZone: tz(), weekday: "long", day: "numeric", month: "long" }).format(d));
}

/** «Venerdì 30 ottobre», con l'anno («… 2038») quando non è quello in corso. */
export function dayLabelY(d: Date, now: Date = new Date()): string {
  const year = (x: Date) => new Intl.DateTimeFormat("it-IT", { timeZone: tz(), year: "numeric" }).format(x);
  return year(d) === year(now) ? dayLabel(d) : `${dayLabel(d)} ${year(d)}`;
}

/** «Venerdì 30 ottobre · 21:00–22:30» */
export function slotLabel(start: Date, end: Date): string {
  return `${dayLabel(start)} · ${hhmm(start)}–${hhmm(end)}`;
}

/** Periodo di un avviso: «Venerdì 30 ottobre · 21:00–22:30», o su più giorni «Venerdì 30 ottobre 21:00 – Sabato 31 ottobre 10:00». */
export function periodLabel(start: Date, end: Date): string {
  return dayLabel(start) === dayLabel(end) ? slotLabel(start, end) : `${dayLabel(start)} ${hhmm(start)} – ${dayLabel(end)} ${hhmm(end)}`;
}

/** Periodo in frase: «giovedì 17 dicembre dalle 14:00 alle 15:30», o su più giorni «da giovedì 17 dicembre 14:00 a venerdì 18 dicembre 10:00». */
export function periodPhrase(start: Date, end: Date): string {
  const lc = (d: Date) => dayLabel(d).toLowerCase();
  return lc(start) === lc(end) ? `${lc(start)} dalle ${hhmm(start)} alle ${hhmm(end)}` : `da ${lc(start)} ${hhmm(start)} a ${lc(end)} ${hhmm(end)}`;
}

/** «2026-12-17T14:00» (ora locale) → istante UTC; un eventuale Z/offset aggiunto dal modello si ignora (l'ora e sempre quella del muro); null se non valido. */
export function parseLocalIso(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s.trim());
  if (!m) return null;
  return localToUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
}

export function euro(cents: number): string {
  const v = cents / 100;
  return `€ ${Number.isInteger(v) ? v : v.toFixed(2).replace(".", ",")}`;
}

/** «€ 30» quando il minimo e il massimo coincidono, altrimenti «€ 30–€ 40». */
export function priceRange(minCents: number, maxCents: number): string {
  return minCents === maxCents ? euro(minCents) : `${euro(minCents)}–${euro(maxCents)}`;
}

/** «1 campo» / «3 campi». */
export const fieldCountLabel = (n: number): string => (n === 1 ? "1 campo" : `${n} campi`);

/** Data/ora locale per il prompt: «domenica 1 novembre 2026, 18:42». */
export function nowLabel(now: Date): string {
  return new Intl.DateTimeFormat("it-IT", {
    timeZone: tz(),
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
}

/** Prossimi 14 giorni con data ISO: aiuta il modello a risolvere «venerdì», «domani», «sabato». */
export function calendarHint(now: Date): string {
  const today = utcToLocal(now, tz());
  const lines: string[] = [];
  for (let i = 0; i < 14; i++) {
    const p = addDays(today, i);
    const d = localToUtc(p.year, p.month, p.day, 12, 0, tz());
    const w = new Intl.DateTimeFormat("it-IT", { timeZone: tz(), weekday: "long" }).format(d);
    const tag = i === 0 ? "oggi" : i === 1 ? "domani" : i === 2 ? "dopodomani" : "";
    lines.push(`${w} ${ymd(p)}${tag ? ` (${tag})` : ""}`);
  }
  return `Date dei prossimi giorni: ${lines.join("; ")}.`;
}

/** Istante UTC da data locale `YYYY-MM-DD` e `HH:MM` (Europe/Rome). */
export function localInstant(date: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const hour = Number(t[1]);
  const minute = Number(t[2]);
  if (hour > 23 || minute > 59) return null;
  const month = Number(d[2]);
  const day = Number(d[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return localToUtc(Number(d[1]), month, day, hour, minute, tz());
}

/** Come `localInstant` ma per un orario di FINE: "00:00" e' la mezzanotte di fine di `date` (le 00:00 del giorno dopo). */
export function localEndInstant(date: string, time: string): Date | null {
  const start = localInstant(date, time);
  if (!start) return null;
  const t = /^(\d{1,2}):(\d{2})$/.exec(time)!;
  if (Number(t[1]) !== 0 || Number(t[2]) !== 0) return start;
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)!;
  return localEndToUtc({ year: Number(d[1]), month: Number(d[2]), day: Number(d[3]) }, time, tz());
}

/** «sab 22/11 18:00»: data e ora brevi per riconoscere una prenotazione scelta senza codice. */
export function shortSlot(d: Date): string {
  const day = new Intl.DateTimeFormat("it-IT", { timeZone: tz(), weekday: "short", day: "2-digit", month: "2-digit" }).format(d).replace(/\./g, "");
  return `${day} ${hhmm(d)}`;
}
