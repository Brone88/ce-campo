import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type Listener = () => void;

const T0 = 1_000_000;

function stubBrowser(controlled: boolean, updateImpl: () => Promise<unknown> = async () => undefined) {
  const swListeners = new Map<string, Listener>();
  const update = vi.fn(updateImpl);
  const register = vi.fn(async () => ({ update }));
  const getRegistration = vi.fn(async () => ({ update }));
  Object.defineProperty(navigator, "serviceWorker", {
    value: {
      controller: controlled ? {} : null,
      register,
      getRegistration,
      addEventListener: (type: string, fn: Listener) => swListeners.set(type, fn),
    },
    configurable: true,
  });
  const reload = vi.fn();
  Object.defineProperty(window, "location", { value: { ...window.location, reload }, configurable: true });
  return { swListeners, update, register, reload };
}

// Il documento corrente usa /assets/old.js; il server serve `latest`
function stubFetch(latest: string | Error) {
  const fetchMock = vi.fn(async () => {
    if (latest instanceof Error) throw latest;
    return new Response(`<html><head><script type="module" crossorigin src="/assets/${latest}"></script></head></html>`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function start(controlled: boolean, updateImpl?: () => Promise<unknown>) {
  const env = stubBrowser(controlled, updateImpl);
  vi.resetModules();
  const { registerServiceWorker } = await import("./swUpdate");
  registerServiceWorker();
  window.dispatchEvent(new Event("load"));
  await vi.advanceTimersByTimeAsync(0);
  return env;
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

const realLocation = window.location;
const added: Array<[EventTarget, string, EventListener]> = [];

// Traccia i listener globali per toglierli a fine test (ogni test reimporta il modulo)
for (const target of [window, document]) {
  const original = target.addEventListener.bind(target);
  target.addEventListener = ((type: string, fn: EventListener, opts?: unknown) => {
    added.push([target, type, fn]);
    original(type, fn, opts as AddEventListenerOptions);
  }) as typeof target.addEventListener;
}

const removeListeners = () => {
  for (const [target, type, fn] of added.splice(0)) target.removeEventListener(type, fn);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  sessionStorage.clear();
  document.head.innerHTML = '<script type="module" src="/assets/old.js"></script>';
  document.body.innerHTML = '<input id="field" />';
  delete document.body.dataset.chatBusy;
  setVisibility("visible");
});

afterEach(() => {
  removeListeners();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  Object.defineProperty(window, "location", { value: realLocation, configurable: true });
});

describe("controllerchange", () => {
  test("pagina controllata e bundle diverso: ricarica una volta sola", async () => {
    stubFetch("new.js");
    const { swListeners, reload } = await start(true);
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("non controllata: il primo claim non ricarica, il secondo cambio sì", async () => {
    stubFetch("new.js");
    const { swListeners, reload } = await start(false);
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("bundle uguale: nessun reload", async () => {
    stubFetch("old.js");
    const { swListeners, reload } = await start(true);
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
  });

  test("rete assente: nessun reload", async () => {
    stubFetch(new Error("offline"));
    const { swListeners, reload } = await start(true);
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
  });

  test("campo in focus: reload rimandato a quando la pagina va in sfondo", async () => {
    stubFetch("new.js");
    const { swListeners, reload } = await start(true);
    document.getElementById("field")!.focus();
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    setVisibility("hidden");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("controllerchange durante un invio", () => {
  test("focus su un pulsante dentro un form: reload rimandato allo sfondo", async () => {
    stubFetch("new.js");
    document.body.innerHTML = '<form><button type="submit" id="send">Invia</button></form>';
    const { swListeners, reload } = await start(true);
    document.getElementById("send")!.focus();
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    setVisibility("hidden");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("invio in corso (chatBusy): reload rimandato allo sfondo", async () => {
    stubFetch("new.js");
    const { swListeners, reload } = await start(true);
    document.body.dataset.chatBusy = "1";
    swListeners.get("controllerchange")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    setVisibility("hidden");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("update()", () => {
  test("ritorno in primo piano: con throttle di 60 s", async () => {
    const { update, register } = await start(true);
    expect(register).toHaveBeenCalledWith("/sw.js");
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(update).not.toHaveBeenCalled(); // appena avviata
    vi.setSystemTime(T0 + 61_000);
    setVisibility("hidden");
    await vi.advanceTimersByTimeAsync(0);
    expect(update).not.toHaveBeenCalled();
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 90_000);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("pageshow solo se persisted; online e focus sono trigger", async () => {
    const { update } = await start(true);
    vi.setSystemTime(T0 + 61_000);
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await vi.advanceTimersByTimeAsync(0);
    expect(update).not.toHaveBeenCalled();
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 130_000);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(2);
    vi.setSystemTime(T0 + 200_000);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(3);
  });

  test("update() rifiutato: non consuma il throttle", async () => {
    let fail = true;
    const { update } = await start(true, async () => {
      if (fail) throw new Error("rete");
    });
    vi.setSystemTime(T0 + 61_000);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
    fail = false;
    window.dispatchEvent(new Event("online")); // stesso istante: riprova comunque
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(2);
  });

  test("intervallo di 30 min mentre la pagina è visibile", async () => {
    const { update } = await start(true);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("vite:preloadError", () => {
  test("ricarica con preventDefault, poi il guard blocca e lascia l'evento a Vite", async () => {
    const { reload } = await start(true);
    const first = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    removeListeners(); // nuova pagina (modulo fresco) entro 10 s
    const again = await start(true);
    const guarded = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(guarded);
    expect(guarded.defaultPrevented).toBe(false);
    expect(again.reload).not.toHaveBeenCalled();

    vi.setSystemTime(T0 + 11_000);
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(again.reload).toHaveBeenCalledTimes(1);
  });

  test("handler installato anche senza navigator.serviceWorker", async () => {
    Reflect.deleteProperty(navigator, "serviceWorker");
    const reload = vi.fn();
    Object.defineProperty(window, "location", { value: { ...window.location, reload }, configurable: true });
    vi.resetModules();
    const { registerServiceWorker } = await import("./swUpdate");
    registerServiceWorker();
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("admin", () => {
  test("da /admin non registra il service worker, ma il reload su preloadError resta", async () => {
    const env = stubBrowser(false);
    Object.defineProperty(window, "location", { value: { ...window.location, pathname: "/admin/giocatori", reload: env.reload }, configurable: true });
    vi.resetModules();
    const { registerServiceWorker } = await import("./swUpdate");
    registerServiceWorker();
    window.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(0);
    expect(env.register).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(env.reload).toHaveBeenCalledTimes(1);
  });

  test("isAdminPath", async () => {
    const { isAdminPath } = await import("./swUpdate");
    expect(isAdminPath("/admin")).toBe(true);
    expect(isAdminPath("/admin/strutture/1")).toBe(true);
    expect(isAdminPath("/administrator")).toBe(false);
    expect(isAdminPath("/gestore")).toBe(false);
  });
});
