import { describe, expect, test, vi } from "vitest";
import { healPoisonedPrecache, isHtmlForAsset, precacheGuardPlugin, type HealCache, type HealFetch } from "./swAssetGuard";

const ORIGIN = "https://campi.example.test";
const res = (type: string, status = 200) => new Response("x", { status, headers: { "content-type": type } });

describe("isHtmlForAsset", () => {
  test("HTML per un .js o .css di /assets/: sì", () => {
    expect(isHtmlForAsset(`${ORIGIN}/assets/AdminPlayers-abc.js`, "text/html; charset=utf-8")).toBe(true);
    expect(isHtmlForAsset(`${ORIGIN}/assets/index-abc.css?x=1`, "text/html")).toBe(true);
  });

  test("tipo giusto, altre cartelle o pagine HTML: no", () => {
    expect(isHtmlForAsset(`${ORIGIN}/assets/a.js`, "application/javascript")).toBe(false);
    expect(isHtmlForAsset(`${ORIGIN}/assets/404.html`, "text/html")).toBe(false);
    expect(isHtmlForAsset(`${ORIGIN}/index.html`, "text/html")).toBe(false);
    expect(isHtmlForAsset(`${ORIGIN}/sw.js`, "text/html")).toBe(false);
    expect(isHtmlForAsset(`${ORIGIN}/assets/a.js`, null)).toBe(false);
  });
});

describe("precacheGuardPlugin", () => {
  test("requestWillFetch: scarica con cache reload", async () => {
    const out = await precacheGuardPlugin.requestWillFetch({ request: new Request(`${ORIGIN}/assets/a.js`) });
    expect(out.cache).toBe("reload");
    expect(out.url).toBe(`${ORIGIN}/assets/a.js`);
  });

  test("requestWillFetch: una navigazione resta com'è", async () => {
    const nav = { mode: "navigate" } as Request;
    expect(await precacheGuardPlugin.requestWillFetch({ request: nav })).toBe(nav);
  });

  test("cacheWillUpdate: rifiuta HTML per un asset e gli errori, accetta il resto", async () => {
    const js = { url: `${ORIGIN}/assets/a.js`, mode: "cors" };
    const html = { url: `${ORIGIN}/index.html`, mode: "cors" };
    expect(await precacheGuardPlugin.cacheWillUpdate({ request: js, response: res("text/html") })).toBeNull();
    expect(await precacheGuardPlugin.cacheWillUpdate({ request: js, response: res("application/javascript", 404) })).toBeNull();
    const ok = res("application/javascript");
    expect(await precacheGuardPlugin.cacheWillUpdate({ request: js, response: ok })).toBe(ok);
    const page = res("text/html");
    expect(await precacheGuardPlugin.cacheWillUpdate({ request: html, response: page })).toBe(page);
  });
});

function fakeCache(entries: Record<string, Response>): HealCache & { store: Map<string, Response> } {
  const store = new Map(Object.entries(entries));
  return {
    store,
    keys: async () => [...store.keys()].map((url) => ({ url })),
    match: async (k) => store.get(k.url),
    put: async (k, r) => void store.set(k.url, r),
  };
}

describe("healPoisonedPrecache", () => {
  const bad = `${ORIGIN}/assets/AdminPlayers-abc.js`;
  const good = `${ORIGIN}/assets/index-def.js`;
  const shell = `${ORIGIN}/index.html?__WB_REVISION__=1`;

  test("riscarica con cache reload solo le voci HTML degli asset e le sostituisce", async () => {
    const cache = fakeCache({ [bad]: res("text/html"), [good]: res("application/javascript"), [shell]: res("text/html") });
    const fresh = res("application/javascript");
    const f = vi.fn<HealFetch>(async () => fresh);
    expect(await healPoisonedPrecache(cache, f)).toEqual([bad]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith(bad, expect.objectContaining({ cache: "reload" }));
    expect(cache.store.get(bad)).toBe(fresh);
  });

  test("rete giù, errore o di nuovo HTML: la voce resta e nessun rifiuto", async () => {
    for (const f of [
      vi.fn<HealFetch>(async () => {
        throw new TypeError("offline");
      }),
      vi.fn<HealFetch>(async () => res("text/plain", 404)),
      vi.fn<HealFetch>(async () => res("text/html")),
    ]) {
      const poisoned = res("text/html");
      const cache = fakeCache({ [bad]: poisoned });
      await expect(healPoisonedPrecache(cache, f)).resolves.toEqual([]);
      expect(cache.store.get(bad)).toBe(poisoned);
    }
  });
});
