import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useLogout, useMe } from "./session";

const uuid = "00000000-0000-4000-8000-000000000001";
const meOf = (role: "gestore" | "player") => ({
  user: { id: uuid, name: "Nome", email: "n@example.com", role, phone: null },
  verification: { email: true, phone: true, identity: false, identityMethod: null },
  missing: [],
  canBook: false,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: [],
});

const endpoint = "https://push.test.invalid/1";
let order: string[];

function stub(role: "gestore" | "player", opts: { server?: "ok" | "500" } = {}) {
  order = [];
  const unsubscribe = vi.fn(async () => (order.push("browser-unsubscribe"), true));
  const sub = { endpoint, unsubscribe };
  const getRegistration = vi.fn(async () => ({ pushManager: { getSubscription: async () => sub } }));
  Object.defineProperty(navigator, "serviceWorker", { value: { getRegistration }, configurable: true });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/api/me")) return json(meOf(role));
    if (url.includes("push-subscriptions")) {
      order.push("server-unsubscribe");
      return opts.server === "500" ? json({ error: "x" }, 500) : json({ ok: true });
    }
    if (url.includes("logout")) {
      order.push(`logout:${init?.method}`);
      return json({ ok: true });
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { unsubscribe, getRegistration };
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, children));
  return renderHook(() => ({ logout: useLogout(), me: useMe() }), { wrapper });
}

describe("useLogout e iscrizione push", () => {
  test("gestore, server ok: prima server e browser, poi la sessione", async () => {
    const { unsubscribe } = stub("gestore");
    const { result } = setup();
    await waitFor(() => expect(result.current.me.data?.user?.role).toBe("gestore"));
    await act(() => result.current.logout());
    expect(order).toEqual(["server-unsubscribe", "browser-unsubscribe", "logout:POST"]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("gestore, server in errore: l'iscrizione si toglie comunque dal browser e il logout avviene", async () => {
    const { unsubscribe } = stub("gestore", { server: "500" });
    const { result } = setup();
    await waitFor(() => expect(result.current.me.data?.user?.role).toBe("gestore"));
    await act(() => result.current.logout());
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(order.at(-1)).toBe("logout:POST");
  });

  test("gestore, service worker bloccato: il logout avviene comunque entro il limite", async () => {
    stub("gestore");
    Object.defineProperty(navigator, "serviceWorker", { value: { getRegistration: () => new Promise(() => undefined) }, configurable: true });
    const { result } = setup();
    await waitFor(() => expect(result.current.me.data?.user?.role).toBe("gestore"));
    const t0 = Date.now();
    await act(() => result.current.logout());
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(order).toEqual(["logout:POST"]);
  }, 8000);

  test("giocatore: invariato, nessuna lettura dell'iscrizione e nessuna chiamata push", async () => {
    const { unsubscribe, getRegistration } = stub("player");
    const { result } = setup();
    await waitFor(() => expect(result.current.me.data?.user?.role).toBe("player"));
    await act(() => result.current.logout());
    expect(order).toEqual(["logout:POST"]);
    expect(getRegistration).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();
  });
});
