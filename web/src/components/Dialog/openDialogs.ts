/**
 * Registro dei dialog aperti: il `Dialog` condiviso vi si iscrive quando si apre davvero e si cancella una sola volta
 * (chiusura, chiusura forzata, smontaggio). Serve a chi deve aspettare che non ce ne siano altri (verifiche in diretta).
 */
import { useSyncExternalStore } from "react";

let next = 1;
const open = new Map<number, boolean>(); // id → dialog in diretta
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Iscrive un dialog aperto; l'annullamento restituito si può chiamare più volte. */
export function registerDialog(live = false): () => void {
  const id = next++;
  open.set(id, live);
  emit();
  return () => {
    if (open.delete(id)) emit();
  };
}

/** Quanti dialog sono aperti; di norma i dialog in diretta non contano (non si bloccano da soli). */
export function openDialogCount(includeLive = false): number {
  let n = 0;
  for (const live of open.values()) if (includeLive || !live) n++;
  return n;
}

export function subscribeDialogs(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** C'è un dialog aperto diverso da quello in diretta. */
export function useOtherDialogOpen(): boolean {
  return useSyncExternalStore(subscribeDialogs, () => openDialogCount() > 0, () => false);
}
