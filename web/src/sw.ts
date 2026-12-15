/// <reference lib="webworker" />
import { addPlugins, precacheAndRoute, cleanupOutdatedCaches, matchPrecache } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { handleNotificationClick, type ClickWindow } from "./swClick";
import { pushData, showThenAck } from "./swAck";
import { healPoisonedPrecache, precacheGuardPlugin } from "./swAssetGuard";

declare const self: ServiceWorkerGlobalScope;

cleanupOutdatedCaches();
// Prima di precacheAndRoute: niente HTML salvato al posto di un asset, e download che scavalcano la cache HTTP (Trello #133).
addPlugins([precacheGuardPlugin]);
// directoryIndex vuoto (disattivato): senza, "/" combacia con index.html in precache e la start_url della PWA
// verrebbe servita cache-first con la shell vecchia, saltando la NavigationRoute rete-prima.
precacheAndRoute(self.__WB_MANIFEST, { directoryIndex: "" });

// SPA: ogni navigazione serve l'app shell, tranne le route del server (con l'API su un altro dominio non passano di qui, ma in dev e same-origin sì).
// Rete prima: dopo un deploy anche la prima visita (es. il link d'invito nella mail) riceve l'index.html nuovo e quindi il bundle
// nuovo, senza ricaricare la pagina a meta' compilazione. La copia precaricata serve solo offline o con rete troppo lenta.
const SHELL_TIMEOUT_MS = 3000;
registerRoute(
  new NavigationRoute(
    async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), SHELL_TIMEOUT_MS);
      try {
        // "/" e non "/index.html": Pages risponde a /index.html con 308 -> /, e una risposta rediretta
        // non e' accettata come risposta a una navigazione.
        const res = await fetch("/", { cache: "no-store", signal: ctrl.signal });
        if (res.ok && !res.redirected) return res;
        if (res.ok) return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
      } catch {
        /* offline o rete lenta: si ripiega sulla copia precaricata */
      } finally {
        clearTimeout(timer);
      }
      return (await matchPrecache("/index.html")) ?? Response.error();
    },
    {
      // /admin: l'admin non è una PWA, le sue pagine vanno sempre in rete (Trello #133).
      denylist: [/^\/admin(\/|$)/, /^\/api\//, /^\/webhooks\//, /^\/identity\//, /^\/spid\//, /^\/internal\//, /^\/healthz/, /^\/manifest\.webmanifest/],
    },
  ),
);

self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      // Voci salvate come HTML da un SW precedente (Trello #133): l'install salta gli URL già in cache, quindi vanno riparate qui.
      for (const name of (await caches.keys()).filter((n) => n.startsWith("workbox-precache-"))) {
        await healPoisonedPrecache<Request>(await caches.open(name), (url, init) => fetch(url, init)).catch(() => undefined);
      }
      await self.clients.claim();
    })(),
  ),
);

interface PushPayload {
  title?: string;
  body?: string;
  url?: string;
  tag?: string;
  ackUrl?: string;
}

self.addEventListener("push", (event) => {
  const data = pushData(
    () => (event.data ? event.data.json() : {}),
    () => event.data?.text(),
  ) as PushPayload;
  event.waitUntil(
    showThenAck(
      data,
      () =>
        self.registration.showNotification(data.title ?? self.registration.scope, {
          body: data.body,
          tag: data.tag,
          icon: "/icons/icon-192.png?v=3",
          badge: "/icons/badge-96.png?v=3",
          data: { url: data.url ?? "/" },
        }),
      (url, init) => fetch(url, init),
    ),
  );
});

// Messaggi delle pagine (la conferma `open-url-ack` del clic su una push): un ascoltatore per clic in corso.
const pageListeners = new Set<(data: unknown) => void>();
self.addEventListener("message", (e) => {
  for (const fn of [...pageListeners]) fn(e.data);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = (event.notification.data as { url?: string } | undefined)?.url;
  event.waitUntil(
    handleNotificationClick(raw, {
      origin: self.location.origin,
      windows: async () => (await self.clients.matchAll({ type: "window", includeUncontrolled: true })) as unknown as ClickWindow[],
      openWindow: (url) => self.clients.openWindow(url),
      listen: (fn) => {
        pageListeners.add(fn);
        return () => void pageListeners.delete(fn);
      },
      newId: () => (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    }),
  );
});
