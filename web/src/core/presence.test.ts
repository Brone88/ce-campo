import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getTabId, PRESENCE_INTERVAL_MS, resetPresenceForTests, startPresence } from "./presence";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}

let fetchMock: ReturnType<typeof vi.fn>;
let beacon: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  resetPresenceForTests();
  setVisibility("visible");
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  beacon = vi.fn(() => true);
  Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "sendBeacon");
  setVisibility("visible");
});

const urlOf = (i: number) => String((fetchMock.mock.calls[i] as unknown[])[0]);

describe("presenza: id della scheda", () => {
  test("uno per caricamento di pagina (stesso valore finché il modulo vive), in forma di UUID", () => {
    const a = getTabId();
    expect(a).toMatch(UUID);
    expect(getTabId()).toBe(a);
  });

  test("senza crypto.randomUUID (browser vecchi) si genera comunque un UUID", () => {
    vi.stubGlobal("crypto", { getRandomValues: (b: Uint8Array) => b.fill(7) });
    expect(getTabId()).toMatch(UUID);
  });
});

describe("presenza: segnalazioni", () => {
  test("all'apertura del canale (e a ogni riapertura) segnala visibile, con cookie e keepalive", () => {
    const p = startPresence();
    expect(fetchMock).not.toHaveBeenCalled(); // senza canale aperto il server risponderebbe 409
    p.setOpen(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(urlOf(0)).toBe(`/api/events/presence?tab=${getTabId()}&visible=1`);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "POST", credentials: "include", keepalive: true });
    p.setOpen(false);
    p.setOpen(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    p.stop();
  });

  test("al cambio di visibilità segnala il nuovo stato", () => {
    const p = startPresence();
    p.setOpen(true);
    setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(urlOf(1)).toContain("visible=0");
    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(urlOf(2)).toContain("visible=1");
    p.stop();
  });

  test("ogni 20 secondi finché la pagina è visibile, mai da nascosta", () => {
    const p = startPresence();
    p.setOpen(true);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    setVisibility("hidden");
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    p.stop();
  });

  test("pagehide: visible=0 con sendBeacon; senza sendBeacon (o se lo rifiuta) ripiega su fetch keepalive", () => {
    const p = startPresence();
    p.setOpen(true);
    fetchMock.mockClear();
    window.dispatchEvent(new Event("pagehide"));
    expect(beacon).toHaveBeenCalledWith(expect.stringContaining("visible=0"));
    expect(fetchMock).not.toHaveBeenCalled();
    beacon.mockReturnValueOnce(false);
    window.dispatchEvent(new Event("pagehide"));
    expect(urlOf(0)).toContain("visible=0");
    Reflect.deleteProperty(navigator, "sendBeacon");
    window.dispatchEvent(new Event("pagehide"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    p.stop();
  });

  test("pageshow (cache avanti/indietro) segnala di nuovo", () => {
    const p = startPresence();
    p.setOpen(true);
    fetchMock.mockClear();
    window.dispatchEvent(new Event("pageshow"));
    expect(urlOf(0)).toContain("visible=1");
    p.stop();
  });

  test("409 (nessuna connessione) si ignora: si continua a segnalare; errori di rete idem, senza eccezioni", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "no_connection" }), { status: 409 }));
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    const p = startPresence();
    p.setOpen(true);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    p.stop();
  });

  test("404 (server senza l'endpoint) ferma le chiamate per questa pagina, anche con una nuova apertura", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const p = startPresence();
    p.setOpen(true);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS * 3);
    p.setOpen(false);
    p.setOpen(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    p.stop();
    const again = startPresence();
    again.setOpen(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    again.stop();
  });

  test("405 ferma come 404", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 405 }));
    const p = startPresence();
    p.setOpen(true);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS * 2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    p.stop();
  });

  test("stop: timer e ascoltatori spariscono", () => {
    const p = startPresence();
    p.setOpen(true);
    p.stop();
    fetchMock.mockClear();
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS * 3);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pageshow"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
  });
});

describe("presenza nel canale realtime", () => {
  const sources: Array<{ url: string; onopen?: () => void; onerror?: () => void; readyState: number; close: () => void; addEventListener: () => void }> = [];
  class FakeEventSource {
    static CLOSED = 2;
    onopen?: () => void;
    onerror?: () => void;
    readyState = 1;
    constructor(public url: string) {
      sources.push(this);
    }
    close() {}
    addEventListener() {}
  }
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: new QueryClient() }, children);

  beforeEach(() => {
    sources.length = 0;
    vi.stubGlobal("EventSource", FakeEventSource);
  });

  test("gestore: l'id della scheda è nell'URL del canale e si segnala all'apertura; allo smontaggio tutto si ferma", async () => {
    const { useRealtime } = await import("./realtime");
    const { unmount } = renderHook(() => useRealtime({ presence: true }), { wrapper });
    expect(sources[0]!.url).toBe(`/api/events?tab=${getTabId()}`);
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => sources[0]!.onopen?.());
    expect(urlOf(0)).toContain(`tab=${getTabId()}&visible=1`);
    unmount();
    fetchMock.mockClear();
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS * 2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("giocatore (senza presenza): URL senza scheda, nessuna chiamata", async () => {
    const { useRealtime } = await import("./realtime");
    renderHook(() => useRealtime(), { wrapper });
    expect(sources[0]!.url).toBe("/api/events");
    act(() => sources[0]!.onopen?.());
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS * 2);
    window.dispatchEvent(new Event("pagehide"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
  });
});
