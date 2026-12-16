/**
 * Stato condiviso del tutorial (Trello #64): quale serie è aperta e se l'ha aperta l'utente da Account.
 * Lo guidano l'host (apertura automatica), le righe di Account e le verifiche in diretta del gestore.
 */
import { useSyncExternalStore } from "react";

export type TutorialSeries = "giocatore" | "gestore";
export interface TutorialState {
  serie: TutorialSeries;
  /** Aperto da Account: parte subito, non tocca il flag di sessione. */
  fromAccount: boolean;
}

let state: TutorialState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openTutorial(serie: TutorialSeries, opts: { fromAccount?: boolean } = {}): void {
  state = { serie, fromAccount: opts.fromAccount === true };
  emit();
}

export function closeTutorial(): void {
  if (!state) return;
  state = null;
  emit();
}

export const getTutorialState = (): TutorialState | null => state;

export function useTutorialState(): TutorialState | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => state,
    () => null,
  );
}

const seenKey = (serie: TutorialSeries) => `cc.tutorial.seen.${serie}`;

/** Già visto in questa sessione del browser (sessionStorage). */
export function tutorialSeen(serie: TutorialSeries): boolean {
  try {
    return sessionStorage.getItem(seenKey(serie)) === "1";
  } catch {
    return false;
  }
}

export function markTutorialSeen(serie: TutorialSeries): void {
  try {
    sessionStorage.setItem(seenKey(serie), "1");
  } catch {
    /* sessionStorage non disponibile: il tutorial può ripresentarsi, niente di grave */
  }
}

/** Una verifica o uno spostamento in diretta entra in coda (gestore): il tutorial si chiude, senza salvare, e per questa sessione non torna. */
export function dismissTutorialForUrgent(): void {
  markTutorialSeen("gestore");
  if (state?.serie === "gestore") closeTutorial();
}
