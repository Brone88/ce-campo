/** Formattazione di date, orari e importi (locale it-IT, fuso del browser). Non contiene testo di interfaccia. */
const LOCALE = "it-IT";

export const euro = (cents: number): string => {
  const v = cents / 100;
  return `€ ${Number.isInteger(v) ? v : v.toFixed(2).replace(".", ",")}`;
};

/** «€ 30» se il minimo e il massimo coincidono, altrimenti «€ 30–€ 40». */
export const priceRange = (minCents: number, maxCents: number): string =>
  minCents === maxCents ? euro(minCents) : `${euro(minCents)}–${euro(maxCents)}`;

const timeFmt = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long" });
const shortFmt = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long" });
const badgeFmt = new Intl.DateTimeFormat(LOCALE, { day: "2-digit", month: "short" });

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const timeOf = (iso: string): string => timeFmt.format(new Date(iso));
/** «Venerdì 30 ottobre» */
export const dayOf = (iso: string): string => cap(dayFmt.format(new Date(iso)));
/** «30 ottobre» */
export const dateOf = (iso: string): string => shortFmt.format(new Date(iso));
/** «30 ottobre · 21:00» */
export const shortWhen = (iso: string): string => `${shortFmt.format(new Date(iso))} · ${timeOf(iso)}`;
/** «Venerdì 30 ottobre · 21:00» */
export const longWhen = (iso: string): string => `${dayOf(iso)} · ${timeOf(iso)}`;
/** «21:00–22:30» */
export const rangeOf = (from: string, to: string): string => `${timeOf(from)}–${timeOf(to)}`;
/** «23 OTT» */
export const badgeOf = (iso: string): string => badgeFmt.format(new Date(iso)).replace(".", "").toUpperCase();
const periodDayFmt = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short" });
const periodDay = (iso: string): string => {
  const d = new Date(iso);
  const day = periodDayFmt.format(d).replace(/\./g, "").toLowerCase();
  return d.getFullYear() === new Date().getFullYear() ? day : `${day} ${d.getFullYear()}`;
};
/** «gio 17 dic · 14:00–15:30» (stesso giorno) o «gio 17 dic 14:00 – sab 19 dic 12:00»; vuoto se manca un estremo. */
export const periodOf = (startsAt?: string | null, endsAt?: string | null): string => {
  if (!startsAt || !endsAt) return "";
  const a = periodDay(startsAt);
  const b = periodDay(endsAt);
  return a === b ? `${a} · ${rangeOf(startsAt, endsAt)}` : `${a} ${timeOf(startsAt)} – ${b} ${timeOf(endsAt)}`;
};
export const minutesBetween = (from: string, to: string): number => Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60000);

/** Valore di <input type="datetime-local"> (ora locale) -> ISO con offset. */
export const localToIso = (v: string): string => new Date(v).toISOString();
export const isoToLocal = (iso: string): string => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Prossimo venerdì alle 21:00 (o oggi se è venerdì prima delle 21). */
export function nextFridayAt21(from = new Date()): Date {
  const d = new Date(from);
  d.setHours(21, 0, 0, 0);
  const add = (5 - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + add);
  if (d.getTime() <= from.getTime()) d.setDate(d.getDate() + 7);
  return d;
}

export const km = (n: number): string => n.toFixed(1).replace(".", ",").replace(/,0$/, "");

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

const eurFmt = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "EUR" });
/** «4,99 €» */
export const priceOf = (eur: number): string => eurFmt.format(eur);
