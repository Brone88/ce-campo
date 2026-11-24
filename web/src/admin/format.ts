const eurFmt = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const eurFine = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", minimumFractionDigits: 4, maximumFractionDigits: 6 });

/** Prezzo in centesimi (campi). */
export const formatCents = (cents: number) => eurFmt.format(cents / 100);
/** Costo in micro-euro (report): precisione fine perché i singoli eventi costano frazioni di centesimo. */
export const formatMicros = (micros: number, currency = "EUR") =>
  (currency === "EUR" ? eurFine : new Intl.NumberFormat("it-IT", { style: "currency", currency, minimumFractionDigits: 4, maximumFractionDigits: 6 })).format(micros / 1e6);
/** Prezzo presunto di una sessione: due decimali, «< 0,01 €» sotto il centesimo (il costo vero resta in micro-euro). */
export const formatEstimate = (micros: number) => (micros <= 0 ? eurFmt.format(0) : micros < 10_000 ? `< ${eurFmt.format(0.01)}` : eurFmt.format(micros / 1e6));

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

/** «24 nov, 18:42»: data e ora brevi delle sessioni (senza l'anno). */
export const formatSessionDate = (iso: string, timeZone = "Europe/Rome") =>
  new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(iso));
