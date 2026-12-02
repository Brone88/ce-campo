/** Le pagine che mostrano la navigazione del gestore (GestoreFrame) si segnalano finché sono montate: da lì dipende il dialog in diretta. */
import { useSyncExternalStore } from "react";

let shown = 0;
const listeners = new Set<() => void>();

export function registerNavFrame(): () => void {
  let done = false;
  shown++;
  listeners.forEach((l) => l());
  return () => {
    if (done) return;
    done = true;
    shown--;
    listeners.forEach((l) => l());
  };
}

export function useNavFrameShown(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => shown > 0,
    () => false,
  );
}
