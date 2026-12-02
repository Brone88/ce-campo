/**
 * Presenza (#104): il gestore dichiara al server se il portale è visibile in questa scheda, così la push di una verifica
 * parte solo se non lo è su nessun dispositivo. Il server tiene lo stato 45 s: si rinnova all'apertura del canale SSE, a
 * ogni cambio di visibilità e ogni 20 s finché la pagina è visibile. Nessun errore esce di qui e niente blocca il resto.
 */
import { api } from "./api";

export const PRESENCE_INTERVAL_MS = 20_000;

let tabId: string | null = null;
/** 404/405: il server non ha l'endpoint (versione precedente); per questa pagina non si chiama più. */
let unsupported = false;

/** Un id per caricamento di pagina, solo in memoria: una scheda duplicata ne ottiene uno suo. */
export function getTabId(): string {
  if (tabId) return tabId;
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") tabId = c.randomUUID();
  else {
    const bytes = new Uint8Array(16);
    if (typeof c?.getRandomValues === "function") c.getRandomValues(bytes);
    else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const h = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    tabId = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  return tabId;
}

/** Solo per i test. */
export function resetPresenceForTests(): void {
  tabId = null;
  unsupported = false;
}

export interface Presence {
  /** Il canale SSE è aperto (o chiuso): senza canale il server risponderebbe 409, quindi non si chiama. */
  setOpen: (open: boolean) => void;
  stop: () => void;
}

const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";

export function startPresence(): Presence {
  const tab = getTabId();
  let open = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const send = (visible: boolean, beacon = false) => {
    if (stopped || unsupported || !open) return;
    const url = api.presenceUrl(tab, visible);
    try {
      if (beacon && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(url)) return;
      void fetch(url, { method: "POST", credentials: "include", keepalive: true })
        .then((res) => {
          if (res.status === 404 || res.status === 405) {
            unsupported = true;
            clearInterval(timer);
          }
          // 409 no_connection e gli altri esiti: al prossimo giro (o alla prossima apertura del canale) si riprova
        })
        .catch(() => undefined);
    } catch {
      /* mai un errore verso il resto dell'app */
    }
  };

  const onVisibility = () => send(isVisible());
  const onPageHide = () => send(false, true);
  const onPageShow = () => send(isVisible());
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  timer = setInterval(() => {
    if (isVisible()) send(true);
  }, PRESENCE_INTERVAL_MS);

  return {
    setOpen: (value) => {
      open = value;
      if (value) send(isVisible());
    },
    stop: () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    },
  };
}
