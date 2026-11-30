import { useSyncExternalStore } from "react";

/** Shell desktop del gestore. */
export const SHELL_QUERY = "(min-width: 1024px)";
/** Chat fissa a destra. */
export const DOCK_QUERY = "(min-width: 1280px)";

type Subscribe = (onChange: () => void) => () => void;

// una sola funzione di iscrizione per query: React non si reiscrive a ogni render
const subscribers = new Map<string, Subscribe>();

function subscriberFor(query: string): Subscribe {
  let subscribe = subscribers.get(query);
  if (!subscribe) {
    subscribe = (onChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    };
    subscribers.set(query, subscribe);
  }
  return subscribe;
}

/** Vero se la media query vale adesso; senza `matchMedia` (test, vecchi browser) è sempre falso, cioè il mobile. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    subscriberFor(query),
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}
