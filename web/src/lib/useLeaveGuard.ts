import { useEffect } from "react";
import { useBlocker, type Blocker } from "react-router-dom";

/**
 * Blocca l'uscita da una pagina con dati non salvati finché `when` è vero: la navigazione interna
 * (link, indietro del browser) si ferma sul blocker, che la pagina risolve con proceed/reset nel proprio dialog;
 * chiusura o ricarica della scheda passano dal messaggio nativo del browser.
 */
export function useLeaveGuard(when: boolean, allow?: (pathname: string) => boolean): Blocker {
  // `allow` lascia passare le uscite volute dall'app (es. sessione scaduta o logout verso il login), che il dialog
  // non potrebbe gestire perché la pagina viene smontata.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => when && nextLocation.pathname !== currentLocation.pathname && !allow?.(nextLocation.pathname));

  useEffect(() => {
    if (!when) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [when]);

  return blocker;
}
