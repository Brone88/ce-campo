import { afterEach, describe, expect, test, vi } from "vitest";
import { syncPushSubscription } from "./push";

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
    expect(await out).toBe("unsupported");
    expect(warn).toHaveBeenCalledWith("[push] subscription failed:", expect.any(Error));
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
