import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ACK_TIMEOUT_MS, handleNotificationClick, pickWindow, sameOriginUrl, type ClickDeps, type ClickWindow } from "./swClick";

const ORIGIN = "https://app.example";

function win(url: string, extra: Partial<ClickWindow> = {}): ClickWindow & { focus: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn>; navigate: ReturnType<typeof vi.fn> } {
  return { url, focus: vi.fn(async () => undefined), postMessage: vi.fn(), navigate: vi.fn(async () => undefined), ...extra } as never;
}

function setup(windows: ClickWindow[]) {
  const listeners = new Set<(d: unknown) => void>();
  const openWindow = vi.fn(async () => undefined);
  let n = 0;
  const deps: ClickDeps = {
    origin: ORIGIN,
    windows: async () => windows,
    openWindow,
    listen: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    newId: () => `id-${++n}`,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const deliver = (d: unknown) => [...listeners].forEach((fn) => fn(d));
  return { deps, openWindow, deliver, listeners };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("il tempo di attesa della conferma è 1500 ms", () => expect(ACK_TIMEOUT_MS).toBe(1500));

describe("clic sulla push: indirizzo", () => {
  test("solo la stessa origine; altro (o non valido) apre la home", () => {
    expect(sameOriginUrl("/gestore/calendario?verifica=1", ORIGIN)).toBe(`${ORIGIN}/gestore/calendario?verifica=1`);
    expect(sameOriginUrl(`${ORIGIN}/a`, ORIGIN)).toBe(`${ORIGIN}/a`);
    expect(sameOriginUrl("https://evil.example/x", ORIGIN)).toBe(`${ORIGIN}/`);
    expect(sameOriginUrl("//evil.example/x", ORIGIN)).toBe(`${ORIGIN}/`);
    expect(sameOriginUrl(undefined, ORIGIN)).toBe(`${ORIGIN}/`);
    expect(sameOriginUrl("http://[bad", ORIGIN)).toBe(`${ORIGIN}/`);
  });
});

describe("clic sulla push: scelta della finestra", () => {
  test("prima una del gestore visibile o con il focus, poi una qualsiasi dell'app; mai un'altra origine", () => {
    const player = win(`${ORIGIN}/prenota`, { visibilityState: "visible" });
    const hidden = win(`${ORIGIN}/gestore/calendario`, { visibilityState: "hidden" });
    const focused = win(`${ORIGIN}/gestore/account`, { visibilityState: "hidden", focused: true });
    const visible = win(`${ORIGIN}/gestore/calendario`, { visibilityState: "visible" });
    const foreign = win("https://evil.example/gestore", { visibilityState: "visible" });
    expect(pickWindow([foreign, player, hidden, visible], ORIGIN)).toBe(visible);
    expect(pickWindow([foreign, player, hidden, focused], ORIGIN)).toBe(focused);
    expect(pickWindow([foreign, player, hidden], ORIGIN)).toBe(player);
    expect(pickWindow([foreign], ORIGIN)).toBeUndefined();
    expect(pickWindow([], ORIGIN)).toBeUndefined();
  });
});

describe("clic sulla push: conferma della pagina", () => {
  test("con la conferma entro il limite: nessuna navigazione, finestra in primo piano", async () => {
    const w = win(`${ORIGIN}/gestore/calendario`, { visibilityState: "visible" });
    const s = setup([w]);
    const done = handleNotificationClick("/gestore/calendario?verifica=c1", s.deps);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.focus).toHaveBeenCalled();
    expect(w.postMessage).toHaveBeenCalledWith({ type: "open-url", id: "id-1", url: `${ORIGIN}/gestore/calendario?verifica=c1` });
    s.deliver({ type: "open-url-ack", id: "id-1" });
    await done;
    expect(w.navigate).not.toHaveBeenCalled();
    expect(s.openWindow).not.toHaveBeenCalled();
    expect(s.listeners.size).toBe(0);
  });

  test("conferme con un altro id o un altro tipo non contano", async () => {
    const w = win(`${ORIGIN}/gestore`);
    const s = setup([w]);
    const done = handleNotificationClick("/x", s.deps);
    await vi.advanceTimersByTimeAsync(0);
    s.deliver({ type: "open-url-ack", id: "altro" });
    s.deliver({ type: "altro", id: "id-1" });
    s.deliver(null);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    await done;
    expect(w.navigate).toHaveBeenCalledWith(`${ORIGIN}/x`);
  });

  test("senza conferma in 1500 ms: come prima, si naviga la finestra", async () => {
    const w = win(`${ORIGIN}/gestore`);
    const s = setup([w]);
    const done = handleNotificationClick("/gestore/calendario", s.deps);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS - 1);
    expect(w.navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(w.navigate).toHaveBeenCalledTimes(1);
    expect(w.navigate).toHaveBeenCalledWith(`${ORIGIN}/gestore/calendario`);
  });

  test("una conferma tardiva non provoca una seconda navigazione", async () => {
    const w = win(`${ORIGIN}/gestore`);
    const s = setup([w]);
    const done = handleNotificationClick("/gestore/calendario", s.deps);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    await done;
    s.deliver({ type: "open-url-ack", id: "id-1" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(w.navigate).toHaveBeenCalledTimes(1);
    expect(s.openWindow).not.toHaveBeenCalled();
  });

  test("finestra senza navigate e senza conferma: si apre una nuova finestra", async () => {
    const w = win(`${ORIGIN}/gestore`);
    delete (w as { navigate?: unknown }).navigate;
    const s = setup([w]);
    const done = handleNotificationClick("/a", s.deps);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    await done;
    expect(s.openWindow).toHaveBeenCalledWith(`${ORIGIN}/a`);
  });

  test("un focus rifiutato non impedisce di avvisare la pagina", async () => {
    const w = win(`${ORIGIN}/gestore`);
    w.focus.mockRejectedValue(new Error("no"));
    const s = setup([w]);
    const done = handleNotificationClick("/a", s.deps);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.postMessage).toHaveBeenCalled();
    s.deliver({ type: "open-url-ack", id: "id-1" });
    await done;
    expect(w.navigate).not.toHaveBeenCalled();
  });
});

describe("clic sulla push: casi senza finestra o con altra origine", () => {
  test("nessuna finestra: si apre una nuova", async () => {
    const s = setup([]);
    await handleNotificationClick("/gestore/prenotazioni/b1", s.deps);
    expect(s.openWindow).toHaveBeenCalledWith(`${ORIGIN}/gestore/prenotazioni/b1`);
  });

  test("indirizzo di un'altra origine: si apre `/`, e alla finestra scelta si manda `/`", async () => {
    const w = win(`${ORIGIN}/gestore`);
    const s = setup([w]);
    const done = handleNotificationClick("https://evil.example/phish", s.deps);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.postMessage).toHaveBeenCalledWith({ type: "open-url", id: "id-1", url: `${ORIGIN}/` });
    s.deliver({ type: "open-url-ack", id: "id-1" });
    await done;
    const none = setup([]);
    await handleNotificationClick("https://evil.example/phish", none.deps);
    expect(none.openWindow).toHaveBeenCalledWith(`${ORIGIN}/`);
  });
});
