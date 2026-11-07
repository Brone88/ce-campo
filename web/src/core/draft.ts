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

/**
 * Due segni di sessione per il giro delle verifiche, con lo stesso schema della bozza
 * (sessionStorage in try/catch, altrimenti memoria).
 * - ripresa: la ricerca è stata interrotta da `verification_required`; a verifiche complete si torna al riepilogo;
 * - contesto: SPID parte da `/account/verifiche` ma il server rimanda sempre a `/verifiche`.
 */
const RESUME_KEY = "cecampo.verifyResume";
const CONTEXT_KEY = "cecampo.verifyContext";
const flags = new Map<string, string>();

function setFlag(key: string, value: string): void {
  flags.set(key, value);
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* si resta in memoria */
  }
}

function readFlag(key: string): string | null {
  const mem = flags.get(key);
  if (mem !== undefined) return mem;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function dropFlag(key: string): void {
  flags.delete(key);
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* niente da fare */
  }
}

export function markResume(): void {
  setFlag(RESUME_KEY, "1");
}

/** Sola lettura: il segno resta finché non lo toglie `clearResume`. */
export function hasResume(): boolean {
  return readFlag(RESUME_KEY) === "1";
}

export function clearResume(): void {
  dropFlag(RESUME_KEY);
}

export function setVerifyContext(): void {
  setFlag(CONTEXT_KEY, "account");
}

/** Legge e consuma il segno del contesto account. */
export function takeVerifyContext(): boolean {
  const on = readFlag(CONTEXT_KEY) === "account";
  dropFlag(CONTEXT_KEY);
  return on;
}
