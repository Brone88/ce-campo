/**
 * Bozza della richiesta di ricerca tra «Scegli la tua partita» (UC04) e «Prima di partire» (UC03).
 * Sta in sessionStorage solo per sopravvivere a un ricaricamento: se non è disponibile (finestra privata,
 * dati bloccati) l'app funziona comunque, la bozza vive in memoria.
 */
import type { SearchMode, SearchRequest } from "@cecampo/shared";

export interface SearchDraft {
  request: SearchRequest;
  /** Modalità scelta nel modulo (override della sola ricerca); null = quella del profilo. */
  mode: SearchMode | null;
}

const KEY = "cecampo.searchDraft";
let memory: SearchDraft | null = null;

export function saveDraft(d: SearchDraft): void {
  memory = d;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* si resta in memoria */
  }
}

export function loadDraft(): SearchDraft | null {
  if (memory) return memory;
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as SearchDraft) : null;
  } catch {
    return null;
  }
}

export function clearDraft(): void {
  memory = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* niente da fare */
  }
}
