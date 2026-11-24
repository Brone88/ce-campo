const eurFmt = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const eurFine = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", minimumFractionDigits: 4, maximumFractionDigits: 6 });
const pctFmt = new Intl.NumberFormat("it-IT", { style: "percent", maximumFractionDigits: 1 });

/** Prezzo in centesimi (campi). */
export const formatCents = (cents: number) => eurFmt.format(cents / 100);
/** Costo in micro-euro (report): precisione fine perché i singoli eventi costano frazioni di centesimo. */
export const formatMicros = (micros: number, currency = "EUR") =>
  (currency === "EUR" ? eurFine : new Intl.NumberFormat("it-IT", { style: "currency", currency, minimumFractionDigits: 4, maximumFractionDigits: 6 })).format(micros / 1e6);
export const formatPercent = (ratio: number) => pctFmt.format(ratio);

export const formatDateTime = (iso: string, timeZone = "Europe/Rome") =>
  new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(iso));

export const formatTime = (iso: string, timeZone = "Europe/Rome") =>
  new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(iso));

export const formatDay = (iso: string, timeZone = "Europe/Rome") =>
  new Intl.DateTimeFormat("it-IT", { weekday: "long", hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(iso));

/** Minuti dalla mezzanotte -> «HH:MM». */
export const minutesToTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** «HH:MM» -> minuti, NaN se non valido. */
export const timeToMinutes = (v: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
};

/** «12,50» o «12.5» -> centesimi interi; NaN se non valido. */
export const eurosToCents = (v: string) => {
  // Vuoto non è zero: un prezzo mancante resta invalido.
  if (v.trim() === "") return Number.NaN;
  const n = Number(v.replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : Number.NaN;
};
export const centsToEuros = (c: number) => String(c / 100);

export const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
