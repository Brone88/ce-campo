// Difese del precache contro un asset servito come HTML (Trello #133): con il vecchio fallback SPA di Pages
// un /assets/*.js mancante riceveva index.html con cache immutabile, e il SW lo salvava come se fosse il JS.

const ASSET_RE = /\/assets\/[^?#]+\.(?:js|css)(?:[?#]|$)/;

/** Un .js/.css di /assets/ arrivato come HTML: risposta da non usare. */
export function isHtmlForAsset(url: string, contentType: string | null): boolean {
  return ASSET_RE.test(url) && /^text\/html\b/i.test(contentType ?? "");
}

interface GuardRequest {
  url: string;
  mode: string;
}

/**
 * Plugin del precache. requestWillFetch: scarica dalla rete scavalcando la cache HTTP del browser (che può tenere
 * l'HTML per un anno) e la aggiorna. cacheWillUpdate: come quello predefinito di Workbox (niente >= 400), in più
 * rifiuta l'HTML al posto di un asset, così l'install fallisce invece di salvare una copia rotta.
 */
export const precacheGuardPlugin = {
  requestWillFetch: async ({ request }: { request: Request }): Promise<Request> =>
    request.mode === "navigate" ? request : new Request(request, { cache: "reload" }),
  cacheWillUpdate: async ({ request, response }: { request: GuardRequest; response: Response }): Promise<Response | null> => {
    if (!response || response.status >= 400) return null;
    if (isHtmlForAsset(request.url, response.headers.get("content-type"))) return null;
    return response;
  },
};

export interface HealCache<K extends { url: string } = { url: string }> {
  keys(): Promise<readonly K[]>;
  match(key: K): Promise<Response | undefined>;
  put(key: K, res: Response): Promise<void>;
}

export type HealFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Ripara le voci del precache già salvate come HTML: le riscarica con cache "reload" (che sistema anche la cache
 * HTTP del browser) e le sostituisce se la rete dà il file vero. Se la rete fallisce, la voce resta: si riprova
 * alla prossima attivazione. Restituisce gli URL riparati.
 */
export async function healPoisonedPrecache<K extends { url: string }>(cache: HealCache<K>, fetchFn: HealFetch): Promise<string[]> {
  const healed: string[] = [];
  for (const key of await cache.keys()) {
    if (!ASSET_RE.test(key.url)) continue;
    const cached = await cache.match(key);
    if (!cached || !isHtmlForAsset(key.url, cached.headers.get("content-type"))) continue;
    try {
      const fresh = await fetchFn(key.url, { cache: "reload", credentials: "same-origin" });
      if (!fresh.ok || isHtmlForAsset(key.url, fresh.headers.get("content-type"))) continue;
      await cache.put(key, fresh);
      healed.push(key.url);
    } catch {
      // rete assente: resta com'è
    }
  }
  return healed;
}
