import { afterEach, describe, expect, test, vi } from "vitest";
import { readPushDeviceStatus, resetPushSubscription, ensurePushSubscription, removePushSubscriptionForLogout, startPushSession, syncPushSubscription } from "./push";

const KEY = "BPublicKeyDiProvaPublicKeyDiProvaPublicKeyDiProvaPublicKeyDiProva";

function stubBrowser(permission: NotificationPermission, ready: Promise<unknown>) {
  const requestPermission = vi.fn(async () => "granted");
  vi.stubGlobal("Notification", { permission, requestPermission });
  vi.stubGlobal("PushManager", class {});
  Object.defineProperty(navigator, "serviceWorker", { value: { ready }, configurable: true });
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  return { requestPermission, fetchMock };
}

const registration = () => ({
  pushManager: {
    getSubscription: async () => ({ toJSON: () => ({ endpoint: "https://push.test.invalid/1", keys: { p256dh: "p", auth: "a" } }) }),
    subscribe: vi.fn(),
  },
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("syncPushSubscription (riallineamento all'avvio)", () => {
  test("permesso già concesso: invia l'iscrizione al server senza chiedere il permesso", async () => {
    const { requestPermission, fetchMock } = stubBrowser("granted", Promise.resolve(registration()));
    expect(await syncPushSubscription(KEY)).toBe("subscribed");
    expect(requestPermission).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/api/me/push-subscriptions");
  });

  test("permesso non ancora chiesto: non fa nulla (il permesso si chiede solo all'avvio della ricerca)", async () => {
    const { requestPermission, fetchMock } = stubBrowser("default", Promise.resolve(registration()));
    expect(await syncPushSubscription(KEY)).toBe("skipped");
    expect(requestPermission).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("service worker mai pronto: errore visibile dopo il timeout, nessuna attesa infinita", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { fetchMock } = stubBrowser("granted", new Promise(() => undefined));
    const out = syncPushSubscription(KEY);
    await vi.advanceTimersByTimeAsync(10_000);
    // errore del service worker, non «browser senza supporto»: l'interfaccia può riproporre il tentativo
    expect(await out).toBe("failed");
    expect(warn).toHaveBeenCalledWith("[push] subscription failed:", expect.any(Error));
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("ensurePushSubscription: esiti", () => {
  test("browser senza PushManager: unsupported; permesso negato: denied; senza chiave: skipped", async () => {
    stubBrowser("default", Promise.resolve(registration()));
    Reflect.deleteProperty(window, "PushManager");
    expect(await ensurePushSubscription(KEY)).toBe("unsupported");
    stubBrowser("denied", Promise.resolve(registration()));
    expect(await ensurePushSubscription(KEY)).toBe("denied");
    expect(await ensurePushSubscription(null)).toBe("skipped");
  });

  test("errore del server nel salvataggio: failed", async () => {
    const { fetchMock } = stubBrowser("granted", Promise.resolve(registration()));
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: "x" }), { status: 500, headers: { "content-type": "application/json" } }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await ensurePushSubscription(KEY)).toBe("failed");
    warn.mockRestore();
  });
});

describe("removePushSubscriptionForLogout (logout del gestore)", () => {
  const endpoint = "https://push.test.invalid/1";
  function stubLogout(opts: { unsubscribe?: () => Promise<boolean>; getRegistration?: () => Promise<unknown>; server?: (url: string) => Promise<Response> } = {}) {
    const unsubscribe = vi.fn(opts.unsubscribe ?? (async () => true));
    const sub = { endpoint, unsubscribe, toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }) };
    const reg = { pushManager: { getSubscription: async () => sub, subscribe: vi.fn(async () => sub) } };
    Object.defineProperty(navigator, "serviceWorker", { value: { ready: Promise.resolve(reg), getRegistration: opts.getRegistration ?? (async () => reg) }, configurable: true });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => (opts.server ? opts.server(`${init?.method} ${String(input)}`) : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })));
    vi.stubGlobal("fetch", fetchMock);
    return { unsubscribe, fetchMock, reg };
  }

  test("server raggiungibile: prima si toglie dal server (con l'endpoint), poi sempre dal browser", async () => {
    const { unsubscribe, fetchMock } = stubLogout();
    await removePushSubscriptionForLogout();
    const call = fetchMock.mock.calls[0]!;
    expect(String(call[0])).toContain("/api/me/push-subscriptions");
    expect(call[1]).toMatchObject({ method: "DELETE" });
    expect(String(call[1]!.body)).toContain(endpoint);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("server in errore: l'iscrizione si toglie comunque dal browser e non si lancia", async () => {
    const { unsubscribe } = stubLogout({ server: async () => new Response(JSON.stringify({ error: "x" }), { status: 500, headers: { "content-type": "application/json" } }) });
    await expect(removePushSubscriptionForLogout()).resolves.toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("server che non risponde: dopo ~2 s si procede e si toglie dal browser, in meno di 3 s", async () => {
    vi.useFakeTimers();
    const { unsubscribe } = stubLogout({ server: () => new Promise<Response>(() => undefined) });
    const t0 = Date.now();
    const done = removePushSubscriptionForLogout();
    await vi.advanceTimersByTimeAsync(2999);
    await done;
    expect(Date.now() - t0).toBeLessThanOrEqual(3000);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("service worker che non risponde: il logout non resta bloccato oltre 3 s e non lancia", async () => {
    vi.useFakeTimers();
    stubLogout({ getRegistration: () => new Promise(() => undefined) });
    const t0 = Date.now();
    const done = removePushSubscriptionForLogout();
    await vi.advanceTimersByTimeAsync(3000);
    await expect(done).resolves.toBeUndefined();
    expect(Date.now() - t0).toBeLessThanOrEqual(3000);
  });

  test("unsubscribe del browser che fallisce: errore registrato, nessuna eccezione", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubLogout({
      unsubscribe: async () => {
        throw new Error("boom");
      },
    });
    await expect(removePushSubscriptionForLogout()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("[push] unsubscribe failed:", expect.any(Error));
    warn.mockRestore();
  });

  test("un riallineamento che parte dopo l'inizio del logout non iscrive; riparte con la sessione successiva", async () => {
    const { unsubscribe } = stubLogout();
    const out = removePushSubscriptionForLogout();
    expect(await syncPushSubscription(KEY)).toBe("skipped");
    await out;
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(await ensurePushSubscription(KEY)).toBe("skipped");
    startPushSession();
    const next = stubBrowser("granted", Promise.resolve(registration()));
    expect(await syncPushSubscription(KEY)).toBe("subscribed");
    expect(next.fetchMock).toHaveBeenCalledTimes(1);
  });

  test("subscribe() ancora in corso al logout: l'iscrizione nata dopo non viene salvata sul server", async () => {
    startPushSession();
    let finish!: (s: unknown) => void;
    const created = new Promise((r) => (finish = r));
    const reg = { pushManager: { getSubscription: async () => null, subscribe: vi.fn(() => created) } };
    const { fetchMock } = stubBrowser("granted", Promise.resolve(reg));
    const sync = syncPushSubscription("BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U");
    await vi.waitFor(() => expect(reg.pushManager.subscribe).toHaveBeenCalled());
    const out = removePushSubscriptionForLogout();
    finish({ toJSON: () => ({ endpoint: "https://push.test.invalid/9", keys: { p256dh: "p", auth: "a" } }) });
    expect(await sync).toBe("skipped");
    await out;
    expect((fetchMock.mock.calls as unknown[][]).filter((c) => String(c[0]).includes("push-subscriptions") && (c[1] as RequestInit | undefined)?.method !== "DELETE")).toHaveLength(0);
    startPushSession();
  });

  test("un riallineamento in corso non ricrea l'iscrizione dopo il logout", async () => {
    let release!: (r: unknown) => void;
    const ready = new Promise((r) => (release = r));
    startPushSession();
    const { fetchMock } = stubBrowser("granted", ready);
    const subscribe = vi.fn();
    const reg = { pushManager: { getSubscription: async () => null, subscribe } };
    Object.defineProperty(navigator, "serviceWorker", { value: { ready, getRegistration: async () => undefined }, configurable: true });
    const sync = syncPushSubscription(KEY);
    const out = removePushSubscriptionForLogout();
    release(reg);
    expect(await sync).toBe("skipped");
    await out;
    expect(subscribe).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    // una nuova sessione può riallinearsi di nuovo
    startPushSession();
    const next = stubBrowser("granted", Promise.resolve(registration()));
    expect(await syncPushSubscription(KEY)).toBe("subscribed");
    expect(next.fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("stato e riattivazione del dispositivo (#113)", () => {
  const status = { known: true, stale: true, lastAlertSentAt: null, lastAckAt: null };
  const reg = (existing: unknown, subscribe = vi.fn(async () => ({ toJSON: () => ({ endpoint: "https://push.test.invalid/2", keys: { p256dh: "p", auth: "a" } }) }))) => ({
    pushManager: { getSubscription: async () => existing, subscribe },
  });

  test("readPushDeviceStatus: senza iscrizione null; con iscrizione chiede lo stato per quell'endpoint", async () => {
    const { fetchMock } = stubBrowser("granted", Promise.resolve(reg(null)));
    expect(await readPushDeviceStatus()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    stubBrowser("granted", Promise.resolve(reg({ endpoint: "https://push.test.invalid/1" })));
    const f = vi.fn(async () => new Response(JSON.stringify(status), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", f);
    expect((await readPushDeviceStatus())?.stale).toBe(true);
    expect(String((f.mock.calls[0] as unknown[])[0])).toContain("/api/me/push-subscriptions/status");
    expect(JSON.parse(String(((f.mock.calls[0] as unknown[])[1] as RequestInit).body))).toEqual({ endpoint: "https://push.test.invalid/1" });
  });

  const VAPID = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
  const fresh = { endpoint: "https://push.test.invalid/new", toJSON: () => ({ endpoint: "https://push.test.invalid/new", keys: { p256dh: "p", auth: "a" } }) };
  function resetSetup(unsub: () => Promise<boolean>, fetchStatus = (m: string) => (m === "DELETE" || m === "POST" ? 200 : 200)) {
    let current: unknown = { endpoint: "https://push.test.invalid/old", unsubscribe: vi.fn(async () => unsub().then((r) => (r && (current = null), r))) };
    const subscribe = vi.fn(async () => ((current = fresh), fresh));
    const { fetchMock } = stubBrowser("granted", Promise.resolve({ pushManager: { getSubscription: async () => current, subscribe } }));
    const order: string[] = [];
    (fetchMock as unknown as { mockImplementation: (f: (u: unknown, i?: RequestInit) => Promise<Response>) => void }).mockImplementation(async (_u, init) => {
      const m = String(init?.method);
      order.push(`${m} ${String(init?.body)}`);
      return new Response(JSON.stringify({ ok: true }), { status: fetchStatus(m), headers: { "content-type": "application/json" } });
    });
    return { subscribe, order, fetchMock };
  }

  test("resetPushSubscription: annulla la vecchia nel browser, ne crea una nuova, la invia, e solo per ultimo toglie dal server il vecchio endpoint", async () => {
    const { subscribe, order } = resetSetup(async () => true);
    expect(await resetPushSubscription(VAPID)).toBe("subscribed");
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(order).toHaveLength(2);
    expect(order[0]).toMatch(/^POST .*push\.test\.invalid\/new/);
    expect(order[1]).toMatch(/^DELETE .*push\.test\.invalid\/old/);
  });

  test("unsubscribe che dà false o lancia: «failed», il server non viene toccato", async () => {
    for (const unsub of [async () => false, async () => Promise.reject(new Error("no"))]) {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { subscribe, order } = resetSetup(unsub);
      expect(await resetPushSubscription(VAPID)).toBe("failed");
      expect(subscribe).not.toHaveBeenCalled();
      expect(order).toHaveLength(0);
      warn.mockRestore();
    }
  });

  test("la riga vecchia non si toglie dal server: il risultato resta «subscribed»", async () => {
    const { order } = resetSetup(async () => true, (m) => (m === "DELETE" ? 500 : 201));
    expect(await resetPushSubscription(VAPID)).toBe("subscribed");
    expect(order.some((o) => o.startsWith("DELETE"))).toBe(true);
  });
});
