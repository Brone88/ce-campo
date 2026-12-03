/** Date e orari nel fuso della struttura (Europe/Rome), indipendenti da quello del browser. Nessun testo di interfaccia. */

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export interface LocalParts {
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  /** 1 = lunedì ... 7 = domenica */
  weekday: number;
}

export function localParts(iso: string | Date, tz: string): LocalParts {
  const p = Object.fromEntries(fmt(tz).formatToParts(typeof iso === "string" ? new Date(iso) : iso).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: WEEKDAYS.indexOf(String(p.weekday)) + 1 };
}

const toUtc = (ymd: string): Date => {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
};
const fromUtc = (d: Date): string => d.toISOString().slice(0, 10);

export const addDays = (ymd: string, n: number): string => fromUtc(new Date(toUtc(ymd).getTime() + n * 86_400_000));

/** Lunedì della settimana che contiene `ymd`. */
export function mondayOf(ymd: string): string {
  const wd = (toUtc(ymd).getUTCDay() + 6) % 7; // 0 = lunedì
  return addDays(ymd, -wd);
}

export const weekdayOf = (ymd: string): number => ((toUtc(ymd).getUTCDay() + 6) % 7) + 1;
export const dayNumber = (ymd: string): number => Number(ymd.slice(8, 10));

const monthDay = new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", day: "numeric", month: "long" });
const monthDayYear = new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
const longDay = new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });

const dayBadge = new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", day: "numeric", month: "short" });

/** «27 NOV»: giorno e mese breve in maiuscolo, senza punto (dal giorno YYYY-MM-DD). */
export const formatDayBadge = (ymd: string): string => dayBadge.format(toUtc(ymd)).replace(".", "").toUpperCase();

/** «30 ottobre» */
export const formatMonthDay = (ymd: string): string => monthDay.format(toUtc(ymd));
/** «30 ottobre 2026» */
export const formatMonthDayYear = (ymd: string): string => monthDayYear.format(toUtc(ymd));
/** «Venerdì 30 ottobre» */
export const formatLongDay = (ymd: string): string => {
  const s = longDay.format(toUtc(ymd));
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** «18:00–19:30» dal minuto della giornata locale. */
export const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const toMinutes = (time: string): number => {
  const [h = "0", m = "0"] = time.split(":");
  return Number(h) * 60 + Number(m);
};

/**
 * Un orario è uno slot della griglia se dura 90 minuti, parte a `apertura + k·90'` nel suo giorno locale e finisce entro la chiusura.
 * (Nelle due notti del cambio d'ora una griglia che parte prima delle 02:00 può essere letta male: accettato.)
 */
export function isGridSlot(startAt: string, endAt: string, structure: { openingTime: string; closingTime: string; timezone: string }): boolean {
  if (new Date(endAt).getTime() - new Date(startAt).getTime() !== 90 * 60_000) return false;
  const start = toMinutes(localParts(startAt, structure.timezone).time);
  const opening = toMinutes(structure.openingTime);
  // una chiusura a mezzanotte è la fine della giornata
  const closing = toMinutes(structure.closingTime) || 1440;
  return start >= opening && (start - opening) % 90 === 0 && start + 90 <= closing;
}

/**
 * Indirizzo del Calendario su campo, giorno e vista (`settimana`); i parametri vuoti non compaiono.
 * `/gestore/calendario` se non c'è niente.
 */
export function calendarHref({ campo, giorno, vista }: { campo?: string | null; giorno?: string | null; vista?: string | null }): string {
  const params = new URLSearchParams();
  if (campo) params.set("campo", campo);
  if (giorno) params.set("giorno", giorno);
  if (vista) params.set("vista", vista);
  const query = params.toString();
  return `/gestore/calendario${query ? `?${query}` : ""}`;
}

/**
 * Calendario sul campo e sul giorno d'inizio di una prenotazione, nel fuso della struttura del campo
 * (Europe/Rome finché le strutture non sono arrivate o se il campo non c'è).
 */
export function bookingCalendarHref(b: { fieldId: string; startAt: string }, structures: Array<{ structure: { timezone: string }; fields: Array<{ id: string }> }>): string {
  const tz = structures.find((s) => s.fields.some((f) => f.id === b.fieldId))?.structure.timezone ?? "Europe/Rome";
  return calendarHref({ campo: b.fieldId, giorno: localParts(b.startAt, tz).date });
}
