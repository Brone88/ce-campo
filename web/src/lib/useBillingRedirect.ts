import { useState } from "react";
import type { CopyKey } from "../copy/it";
import { errorCode } from "../core/api";

/**
 * Manda l'utente a Stripe (Checkout o portale): `go(run)` chiede l'indirizzo e lo apre; `busy` finché la risposta non arriva
 * (poi la pagina cambia), `error` è la chiave del testo se la richiesta non riesce.
 */
export function useBillingRedirect(notConfigured: CopyKey, onAlreadySubscribed?: () => unknown) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CopyKey | null>(null);
  const go = async (run: () => Promise<{ url: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await run();
      window.location.assign(url);
    } catch (e) {
      const code = errorCode(e);
      // già abbonato: la pagina era indietro, si rilegge lo stato invece di mostrare un errore
      if (code === "already_subscribed" && onAlreadySubscribed) void onAlreadySubscribed();
      else setError(code === "billing_unavailable" ? notConfigured : "err.generic");
      setBusy(false);
    }
  };
  return { go, busy, error };
}
