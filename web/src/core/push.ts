/**
 * Web Push (D4): il permesso si chiede all'avvio della PRIMA ricerca, mai al caricamento della pagina.
 * `ensurePushSubscription` va chiamato dentro il gestore del click che avvia la ricerca (serve un gesto utente).
 * - senza chiave VAPID (GET /api/config) o senza supporto del browser: non fa nulla;
 * - permesso "default": lo chiede (è questo a renderlo «la prima volta»);
 * - permesso "granted": registra l'iscrizione se manca; "denied": non insiste.
 */
import { api } from "./api";

export type PushResult = "subscribed" | "denied" | "unsupported" | "skipped";

const SW_READY_TIMEOUT_MS = 10_000;

const toKey = (b64: string): Uint8Array<ArrayBuffer> => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

export async function ensurePushSubscription(vapidPublicKey: string | null | undefined): Promise<PushResult> {
  if (!vapidPublicKey) return "skipped";
  if (typeof Notification === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) return "unsupported";
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  try {
    // `ready` non si risolve mai senza un service worker registrato (vite dev, sw.js non installato): meglio un errore visibile.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`service worker not ready after ${SW_READY_TIMEOUT_MS} ms`)), SW_READY_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(vapidPublicKey) }));
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return "unsupported";
    await api.me.pushSubscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } });
    return "subscribed";
  } catch (e) {
    console.warn("[push] subscription failed:", e);
    return "unsupported";
  }
}

/**
 * All'avvio della parte autenticata: se il permesso è già "granted", riallinea l'iscrizione sul server
 * (recupera un'iscrizione fallita alla prima ricerca, o il cambio utente sullo stesso browser). Non chiede mai il permesso.
 */
export async function syncPushSubscription(vapidPublicKey: string | null | undefined): Promise<PushResult> {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return "skipped";
  return ensurePushSubscription(vapidPublicKey);
}
