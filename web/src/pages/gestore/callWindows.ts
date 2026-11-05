/**
 * Fasce in cui l'assistente può chiamare il gestore (UC34, docs/03 §5): conversione tra la vista del widget
 * (giorni scelti + al massimo due fasce orarie) e `windows` dell'API (una riga per giorno e fascia, minuti locali).
 */
import type { CallWindowsInput } from "@cecampo/shared";

export interface Range {
  start: number;
  end: number;
}
export type ApiWindow = CallWindowsInput["windows"][number];

export const WEEKDAYS = [1, 2, 3, 4, 5];
export const WEEKEND = [6, 7];
export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

export const RANGE_PRESETS: Record<"day" | "lunch" | "evening", Range> = {
  day: { start: 540, end: 1260 },
  lunch: { start: 720, end: 840 },
  evening: { start: 1080, end: 1260 },
};

export const DEFAULT_VIEW = { days: ALL_DAYS, ranges: [RANGE_PRESETS.day] };

export const sameDays = (a: number[], b: number[]): boolean => a.length === b.length && [...a].sort().join() === [...b].sort().join();
export const sameRange = (a: Range | undefined, b: Range): boolean => !!a && a.start === b.start && a.end === b.end;

/** Fasce valide: 1–2, inizio < fine, senza sovrapposizioni. */
export function rangesValid(ranges: Range[]): boolean {
  if (ranges.length < 1 || ranges.length > 2) return false;
  if (ranges.some((r) => !(r.start >= 0 && r.end <= 1440 && r.start < r.end))) return false;
  if (ranges.length === 2) {
    const [a, b] = [...ranges].sort((x, y) => x.start - y.start) as [Range, Range];
    if (a.end > b.start) return false;
  }
  return true;
}

/** Giorni × fasce -> `windows` dell'API (max 28 righe: 7 giorni × 2 fasce). */
export function toWindows(days: number[], ranges: Range[]): ApiWindow[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  return [...new Set(days)].sort().flatMap((dayOfWeek) => sorted.map((r) => ({ dayOfWeek, startMinute: r.start, endMinute: r.end })));
}

/**
 * Vista del widget da `windows`: si prende la combinazione di fasce più diffusa e i giorni che la hanno.
 * Fasce diverse per giorno (impostabili solo dall'admin) non sono rappresentabili nel widget.
 */
export function fromWindows(windows: Array<{ dayOfWeek: number; startMinute: number; endMinute: number }>): { days: number[]; ranges: Range[] } {
  if (windows.length === 0) return { days: [...DEFAULT_VIEW.days], ranges: DEFAULT_VIEW.ranges.map((r) => ({ ...r })) };
  const byDay = new Map<number, Range[]>();
  for (const w of windows) byDay.set(w.dayOfWeek, [...(byDay.get(w.dayOfWeek) ?? []), { start: w.startMinute, end: w.endMinute }]);
  const groups = new Map<string, { days: number[]; ranges: Range[] }>();
  for (const [day, rs] of byDay) {
    const ranges = [...rs].sort((a, b) => a.start - b.start).slice(0, 2);
    const sig = ranges.map((r) => `${r.start}-${r.end}`).join("|");
    const g = groups.get(sig) ?? { days: [], ranges };
    g.days.push(day);
    groups.set(sig, g);
  }
  const best = [...groups.values()].sort((a, b) => b.days.length - a.days.length)[0]!;
  return { days: best.days.sort(), ranges: best.ranges };
}

export const formatMinutes = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const parseTime = (v: string): number => {
  const [h = "0", m = "0"] = v.split(":");
  return Number(h) * 60 + Number(m);
};
export const formatRange = (r: Range): string => `${formatMinutes(r.start)}–${formatMinutes(r.end)}`;
