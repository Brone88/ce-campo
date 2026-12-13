/**
 * L'ultima ricerca avviata dal tab «Calendario» (Trello #129): resta fissata in cima a entrambi i tab finché è viva
 * o finché la prenotazione in cui è finita è futura. Si ricorda per utente, nel browser.
 */
import { useMemo, useSyncExternalStore } from "react";

export interface CalendarPractice {
  searchId: string;
  createdAt: string;
}

const keyOf = (userId: string) => `cecampo.calendarPractice.${userId}`;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function read(userId: string): string | null {
  try {
    return localStorage.getItem(keyOf(userId));
  } catch {
    return null;
  }
}

export function rememberCalendarPractice(userId: string, practice: CalendarPractice): void {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify(practice));
  } catch {
    // memoria piena o negata: la ricerca resta quella attiva
  }
  notify();
}

export function forgetCalendarPractice(userId: string): void {
  try {
    localStorage.removeItem(keyOf(userId));
  } catch {
    // niente da togliere
  }
  notify();
}

function parse(raw: string | null): CalendarPractice | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<CalendarPractice>;
    return typeof v.searchId === "string" && typeof v.createdAt === "string" ? { searchId: v.searchId, createdAt: v.createdAt } : null;
  } catch {
    return null;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useCalendarPractice(userId: string | undefined): CalendarPractice | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => (userId ? read(userId) : null),
    () => null,
  );
  return useMemo(() => parse(raw), [raw]);
}
