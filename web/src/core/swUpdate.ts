// Aggiornamento del service worker per la PWA installata: da sfondo la pagina
// non naviga, quindi il browser non cerca un SW nuovo e il bundle resta vecchio.

const UPDATE_THROTTLE_MS = 60_000;
const UPDATE_INTERVAL_MS = 30 * 60_000;
const RELOAD_GUARD_MS = 10_000;
const PRELOAD_KEY = "sw-preload-reload-at";
const CONTROLLER_KEY = "sw-controller-reload-at";

let reloading = false;

function reloadOnce(): void {
  if (reloading) return;
  reloading = true;
  window.location.reload();
}

// true se si può ricaricare (nessun reload negli ultimi 10 s) e segna il reload; se sessionStorage manca, via libera
function takeReloadSlot(key: string): boolean {
  try {
    const last = Number(sessionStorage.getItem(key) ?? 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return false;
    sessionStorage.setItem(key, String(Date.now()));
  } catch {
    // sessionStorage non disponibile
  }
  return true;
}

const moduleSrc = (doc: Document | string): string | null => {
  const html = typeof doc === "string" ? doc : doc.documentElement.outerHTML;
  const match = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']|<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["']/i.exec(html);
  const src = match?.[1] ?? match?.[2];
  if (!src) return null;
  try {
    return new URL(src, window.location.origin).pathname;
  } catch {
    return null;
  }
};

// La pagina aperta usa un bundle diverso da quello servito ora? Se la rete fallisce, no (riprova al prossimo rientro).
async function isStale(): Promise<boolean> {
  try {
    const res = await fetch("/", { cache: "no-store" });
    if (!res.ok) return false;
    const latest = moduleSrc(await res.text());
    const current = moduleSrc(document);
    return latest !== null && current !== null && latest !== current;
  } catch {
    return false;
  }
}

const isEditing = (): boolean => {
  const el = document.activeElement;
  // Su mobile il tocco su «Invia» porta il focus sul pulsante: dentro un form o con un invio in corso si resta in modifica.
  if (document.body.dataset.chatBusy) return true;
  return !!el && (el.matches("input, textarea, select, [contenteditable]") || !!el.closest("form"));
};

async function onControllerChange(): Promise<void> {
  if (!(await isStale())) return;
  if (document.visibilityState === "hidden" || !isEditing()) {
    if (takeReloadSlot(CONTROLLER_KEY)) reloadOnce();
    return;
  }
  // l'utente sta scrivendo: ricarica quando va in sfondo
  const onHide = () => {
    if (document.visibilityState !== "hidden") return;
    // il listener resta finché il reload parte davvero: uno slot rifiutato non perde l'aggiornamento
    if (!takeReloadSlot(CONTROLLER_KEY)) return;
    document.removeEventListener("visibilitychange", onHide);
    reloadOnce();
  };
  document.addEventListener("visibilitychange", onHide);
}

export const isAdminPath = (path: string): boolean => path === "/admin" || path.startsWith("/admin/");

export function registerServiceWorker(): void {
  // Chunk lazy non più disponibili dopo un deploy: ricarica, ma senza cicli (nel ramo bloccato l'errore resta a Vite).
  window.addEventListener("vite:preloadError", (event) => {
    if (!takeReloadSlot(PRELOAD_KEY)) return;
    event.preventDefault();
    reloadOnce();
  });

  if (!("serviceWorker" in navigator)) return;
  // L'admin non è una PWA: non registra né aggiorna il service worker (Trello #133).
  if (isAdminPath(window.location.pathname)) return;

  let hadController = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) {
      hadController = true; // primo claim: niente reload, ma i prossimi cambi sì
      return;
    }
    void onControllerChange();
  });

  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });

  let lastUpdate = Date.now();
  const check = () => {
    const now = Date.now();
    if (now - lastUpdate < UPDATE_THROTTLE_MS) return;
    lastUpdate = now;
    void navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.update())
      .catch(() => {
        lastUpdate = 0; // fallito: il prossimo evento riprova
      });
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) check();
  });
  window.addEventListener("online", check);
  window.addEventListener("focus", check);
  window.setInterval(() => {
    if (document.visibilityState === "visible") check();
  }, UPDATE_INTERVAL_MS);
}
