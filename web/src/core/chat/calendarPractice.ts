/**
 * L'ultima ricerca avviata dal tab «Calendario» (Trello #129): resta fissata in cima a entrambi i tab finché è viva;
 * prenotata, resta (come prenotazione) solo se vista viva in questa pagina, poi la fissa la chat (D54). Si ricorda per
 * utente, nel browser.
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

/**
 * Le ricerche del Calendario viste vive in questa pagina: se diventano una prenotazione la barra resta e si aggiorna (non sparisce
 * per ricomparire con l'avviso della chat). Solo in memoria: ricaricando o con «Nuova chat» non c'è più, e la prenotazione la
 * fissa soltanto la chat (D54).
 */
const seenLive = new Set<string>();
export const markCalendarLive = (searchId: string): void => void seenLive.add(searchId);
export const seenLiveInPage = (searchId: string): boolean => seenLive.has(searchId);
let handoffVersion = 0;
export function clearCalendarHandoff(): void {
  seenLive.clear();
  handoffVersion++;
  notify();
}
/** Cambia a ogni `clearCalendarHandoff`: chi legge `seenLiveInPage` si ricalcola. */
export const useCalendarHandoffVersion = (): number => useSyncExternalStore(subscribe, () => handoffVersion, () => 0);

export function useCalendarPractice(userId: string | undefined): CalendarPractice | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => (userId ? read(userId) : null),
    () => null,
  );
  return useMemo(() => parse(raw), [raw]);
}
