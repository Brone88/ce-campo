/**
 * Clic su una push (#104): il service worker sceglie questa finestra e le manda `{ type: "open-url", id, url }`.
 * Qui si conferma subito (senza conferma il service worker ricarica la finestra) e si naviga dentro l'app con il router:
 * niente reload, quindi il testo scritto resta e i controlli sui moduli non salvati valgono. Solo URL della stessa origine.
 */
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

export function PushOpenListener() {
  const navigate = useNavigate();
  useEffect(() => {
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    if (!sw?.addEventListener) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: unknown; id?: unknown; url?: unknown } | null;
      if (data?.type !== "open-url" || typeof data.id !== "string" || typeof data.url !== "string") return;
      let target: URL;
      try {
        target = new URL(data.url, window.location.origin);
      } catch {
        return;
      }
      if (target.origin !== window.location.origin) return;
      const reply = { type: "open-url-ack", id: data.id };
      const source = e.source as { postMessage?: (m: unknown) => void } | null;
      (source?.postMessage ? source : sw.controller)?.postMessage?.(reply);
      navigate(`${target.pathname}${target.search}${target.hash}`);
    };
    sw.addEventListener("message", onMessage);
    return () => sw.removeEventListener("message", onMessage);
  }, [navigate]);
  return null;
}
