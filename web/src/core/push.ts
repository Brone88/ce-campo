/**
 * Web Push (D4): il permesso si chiede all'avvio della PRIMA ricerca, mai al caricamento della pagina.
 * `ensurePushSubscription` va chiamato dentro il gestore del click che avvia la ricerca (serve un gesto utente).
 * - senza chiave VAPID (GET /api/config) o senza supporto del browser: non fa nulla;
 * - permesso "default": lo chiede (è questo a renderlo «la prima volta»);
 * - permesso "granted": registra l'iscrizione se manca; "denied": non insiste.
 */
import { api } from "./api";

/** "failed": errore del service worker o del server (si può riprovare); "unsupported": il browser non ha le funzioni. */
export type PushResult = "subscribed" | "denied" | "unsupported" | "skipped" | "failed";

const SW_READY_TIMEOUT_MS = 10_000;

const toKey = (b64: string): Uint8Array<ArrayBuffer> => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

/** Sale a ogni logout del gestore: un'iscrizione in corso, partita prima, non deve ricrearsi dopo (#104). */
let generation = 0;
const inFlight = new Set<Promise<unknown>>();
/** Vero dall'inizio del logout fino alla sessione successiva: nessuna nuova iscrizione. */
let loggingOut = false;

/** Una sessione è iniziata (o continua): si può di nuovo iscrivere. */
export function startPushSession(): void {
  loggingOut = false;
}

export async function ensurePushSubscription(vapidPublicKey: string | null | undefined): Promise<PushResult> {
  const run = ensure(vapidPublicKey, generation);
  inFlight.add(run);
  try {
    return await run;
  } finally {
    inFlight.delete(run);
  }
}

async function ensure(vapidPublicKey: string | null | undefined, gen: number): Promise<PushResult> {
  if (!vapidPublicKey || loggingOut) return "skipped";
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
    if (gen !== generation) return "skipped";
    const existing = await reg.pushManager.getSubscription();
    if (gen !== generation) return "skipped";
    const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(vapidPublicKey) }));
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return "failed";
    if (gen !== generation) return "skipped";
    await api.me.pushSubscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } });
    return "subscribed";
  } catch (e) {
    console.warn("[push] subscription failed:", e);
    return "failed";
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

const LOGOUT_SETTLE_MS = 500;
const LOGOUT_SUBSCRIPTION_MS = 700;
const LOGOUT_SERVER_MS = 1500;
const LOGOUT_TOTAL_MS = 3000;

const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      () => (clearTimeout(timer), resolve(undefined)),
    );
  });

async function removeSubscription(): Promise<void> {
  loggingOut = true;
  generation += 1;
  if (inFlight.size) await within(Promise.allSettled([...inFlight]), LOGOUT_SETTLE_MS);
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const reg = await within(Promise.resolve(navigator.serviceWorker.getRegistration()), LOGOUT_SUBSCRIPTION_MS);
  const sub = await within(Promise.resolve(reg?.pushManager.getSubscription()), LOGOUT_SUBSCRIPTION_MS);
  if (!sub) return;
  // al server solo con un tempo breve e senza errori; nel browser invece sempre: un computer condiviso non deve ricevere altro
  await within(
    (async () => api.me.pushUnsubscribe(sub.endpoint))(),
    LOGOUT_SERVER_MS,
  );
  try {
    await sub.unsubscribe();
  } catch (e) {
    console.warn("[push] unsubscribe failed:", e);
  }
}

/**
 * Logout del gestore (prima di chiudere la sessione): toglie l'iscrizione dal server (best effort) e poi sempre dal browser.
 * Non fa attendere più di ~3 s e non lancia. Un riallineamento in corso non ricrea l'iscrizione.
 */
export async function removePushSubscriptionForLogout(): Promise<void> {
  try {
    await within(removeSubscription(), LOGOUT_TOTAL_MS);
  } catch (e) {
    console.warn("[push] logout cleanup failed:", e);
  }
}

/** Stato di questo dispositivo sul server (#113): `stale` = l'ultima notifica da confermare non è stata confermata. Senza iscrizione: null. */
export async function readPushDeviceStatus(): Promise<{ known: boolean; stale: boolean } | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const reg = await within(Promise.resolve(navigator.serviceWorker.ready), SW_READY_TIMEOUT_MS);
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return null;
  return api.me.pushStatus(sub.endpoint);
}

/**
 * Riattiva le notifiche: toglie l'iscrizione dal browser, ne crea una nuova (nuovo endpoint) e la invia al server; solo per ultima
 * cosa, best effort, toglie dal server la riga dell'endpoint vecchio. Se il browser non annulla la vecchia iscrizione: "failed",
 * senza toccare il server. Un riallineamento in corso, partito prima, non reinvia l'endpoint vecchio.
 */
export async function resetPushSubscription(vapidPublicKey: string | null | undefined): Promise<PushResult> {
  generation += 1;
  let oldEndpoint: string | null = null;
  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const reg = await within(Promise.resolve(navigator.serviceWorker.ready), SW_READY_TIMEOUT_MS);
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        oldEndpoint = sub.endpoint;
        if ((await sub.unsubscribe()) !== true) return "failed";
      }
    }
  } catch (e) {
    console.warn("[push] reset failed:", e);
    return "failed";
  }
  const result = await ensurePushSubscription(vapidPublicKey);
  if (oldEndpoint) {
    try {
      const reg = await within(Promise.resolve(navigator.serviceWorker.ready), SW_READY_TIMEOUT_MS);
      const now = await reg?.pushManager.getSubscription();
      if (now?.endpoint !== oldEndpoint) await api.me.pushUnsubscribe(oldEndpoint);
    } catch {
      /* la riga vecchia la toglie il server alla prima push respinta */
    }
  }
  return result;
}
