import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";

const RETRY_MS = 2000;
const MAX_RETRIES = 5;

export type CheckoutReturn = "success" | "pending" | "cancelled" | null;

/**
 * Esito del ritorno da Stripe Checkout (`?esito=ok|annullato`). Con `ok` ma piano non ancora attivo («pending») rilegge
 * lo stato qualche volta: l'attivazione arriva dal webhook, dopo il ritorno dell'utente.
 */
export function useCheckoutReturn(activated: boolean, refetch: () => unknown): CheckoutReturn {
  const [params] = useSearchParams();
  const esito = params.get("esito");
  const waiting = esito === "ok" && !activated;
  const tries = useRef(0);
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => {
      if (tries.current++ >= MAX_RETRIES) {
        window.clearInterval(id);
        return;
      }
      void refetch();
    }, RETRY_MS);
    return () => window.clearInterval(id);
  }, [waiting, refetch]);
  if (esito === "annullato") return "cancelled";
  if (esito === "ok") return activated ? "success" : "pending";
  return null;
}
