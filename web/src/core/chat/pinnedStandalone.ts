// Senza `PinnedProvider` (pagine montate da sole, prove) la barra aperta è una sola per tutto il modulo.
let standalone: string | null = null;
const listeners = new Set<() => void>();

export const standaloneSnapshot = (): string | null => standalone;

export function subscribeStandalone(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function setStandalone(group: string | null): void {
  if (standalone === group) return;
  standalone = group;
  listeners.forEach((l) => l());
}

/** Solo per le prove: lo stato fuori dal provider riparte da «tutto chiuso». */
export const resetStandalonePinned = (): void => setStandalone(null);
