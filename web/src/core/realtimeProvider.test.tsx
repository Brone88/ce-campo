import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StaticConfigProvider } from "../config/ConfigProvider";
import { testConfig } from "../test/helpers";
import { PRESENCE_INTERVAL_MS, resetPresenceForTests } from "./presence";
import { removePushSubscriptionForLogout } from "./push";
import { RealtimeProvider } from "./realtime";
import { ME_KEY } from "./session";

const meOf = (role: "gestore" | "player") => ({
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Nome", email: "n@example.com", role, phone: null },
  verification: { email: true, phone: true, identity: false, identityMethod: null },
  missing: [],
  canBook: false,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: [],
});

const sources: FakeEventSource[] = [];
class FakeEventSource {
  static CLOSED = 2;
  onopen?: () => void;
  onerror?: () => void;
  readyState = 1;
  constructor(public url: string) {
    sources.push(this);
  }
  listeners: Record<string, Array<(ev: { data: string }) => void>> = {};
  close() {}
  addEventListener(type: string, fn: (ev: { data: string }) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, data: unknown) {
    for (const fn of this.listeners[type] ?? []) fn({ data: JSON.stringify(data) });
  }
}

let presenceCalls: string[];
let ackCalls: string[];
let ackStatus = 204;
let pushCalls: string[];
let swListeners: string[];

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}

function mount(role: "gestore" | "player", vapidPublicKey: string | null = null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/events/presence")) {
        presenceCalls.push(url);
        return new Response(null, { status: 204 });
      }
      if (url.includes("/api/gestore/alerts/ack")) {
        ackCalls.push(`${(init as RequestInit | undefined)?.method} ${url}`);
        return new Response(ackStatus === 204 ? null : "{}", { status: ackStatus });
      }
      if (url.includes("/api/me/push-subscriptions")) {
        pushCalls.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 201 });
      }
      if (url.endsWith("/api/me")) return new Response(JSON.stringify(meOf(role)), { status: 200 });
      return new Response("{}", { status: 404 });
    }),
  );
  // come in RequireAccess: il provider si monta con la sessione già letta
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(ME_KEY, meOf(role));
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig({ vapidPublicKey })}>
        <MemoryRouter>
          <RealtimeProvider>
            <p>dentro</p>
          </RealtimeProvider>
        </MemoryRouter>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sources.length = 0;
  presenceCalls = [];
  ackCalls = [];
  ackStatus = 204;
  pushCalls = [];
  swListeners = [];
  resetPresenceForTests();
  setVisibility("visible");
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("Notification", { permission: "default" });
  Object.defineProperty(navigator, "serviceWorker", {
    value: { addEventListener: (type: string) => swListeners.push(type), removeEventListener: () => undefined },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  setVisibility("visible");
});

describe("RealtimeProvider: presenza e clic sulla push", () => {
  test("gestore: l'URL del canale ha ?tab= e c'è l'ascolto dei messaggi del service worker; all'apertura segnala", async () => {
    mount("gestore");
    await waitFor(() => expect(sources.length).toBeGreaterThan(0));
    expect(sources[0]!.url).toMatch(/\/api\/events\?tab=[0-9a-f-]{36}$/);
    expect(swListeners).toContain("message");
    act(() => sources[0]!.onopen?.());
    await waitFor(() => expect(presenceCalls).toHaveLength(1));
    expect(presenceCalls[0]).toContain("visible=1");
  });

  test("giocatore: nessun ?tab= e nessuna chiamata di presenza, nemmeno dopo l'intervallo o al pagehide", async () => {
    mount("player");
    await waitFor(() => expect(sources.length).toBeGreaterThan(0));
    expect(sources[0]!.url).not.toContain("tab=");
    act(() => sources[0]!.onopen?.());
    window.dispatchEvent(new Event("pagehide"));
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 30));
    expect(presenceCalls).toHaveLength(0);
  });

  test("gestore, canale caduto (onerror): né l'intervallo da 20 s né un cambio di visibilità segnalano", async () => {
    mount("gestore");
    await waitFor(() => expect(sources.length).toBeGreaterThan(0));
    act(() => sources[0]!.onopen?.());
    await waitFor(() => expect(presenceCalls).toHaveLength(1));
    act(() => sources[0]!.onerror?.());
    vi.useFakeTimers();
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS * 2);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(presenceCalls).toHaveLength(1);
  });
});

describe("RealtimeProvider: iscrizione push dopo un logout", () => {
  test("una nuova sessione dopo il logout si riallinea: un solo salvataggio sul server", async () => {
    await removePushSubscriptionForLogout();
    const sub = { toJSON: () => ({ endpoint: "https://push.test.invalid/1", keys: { p256dh: "p", auth: "a" } }) };
    const reg = { pushManager: { getSubscription: async () => sub, subscribe: vi.fn() } };
    vi.stubGlobal("Notification", { permission: "granted" });
    Object.defineProperty(navigator, "serviceWorker", {
      value: { ready: Promise.resolve(reg), addEventListener: () => undefined, removeEventListener: () => undefined },
      configurable: true,
    });
    vi.stubGlobal("PushManager", class {});
    mount("gestore", "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U");
    await waitFor(() => expect(pushCalls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(pushCalls).toHaveLength(1);
  });
});

const CHECK = "11111111-1111-4111-8111-111111111111";
const MOVE = "22222222-2222-4222-8222-222222222222";

describe("RealtimeProvider: conferma della ricezione (#113)", () => {
  test("gestore con la pagina visibile: la richiesta di spostamento è confermata con tipo e id giusti; la verifica no (la conferma la dà il dialog)", async () => {
    mount("gestore");
    await waitFor(() => expect(sources).toHaveLength(1));
    act(() => {
      sources[0]!.emit("check.created", { structureId: "s", checkId: CHECK });
      sources[0]!.emit("move.requested", { structureId: "s", requestId: MOVE });
    });
    await waitFor(() => expect(ackCalls).toHaveLength(1));
    expect(ackCalls[0]).toMatch(new RegExp(`^POST .*kind=move.*id=${MOVE}`));
  });

  test("pagina nascosta: nessuna conferma", async () => {
    setVisibility("hidden");
    mount("gestore");
    await waitFor(() => expect(sources).toHaveLength(1));
    act(() => sources[0]!.emit("move.requested", { requestId: MOVE }));
    await new Promise((r) => setTimeout(r, 20));
    expect(ackCalls).toHaveLength(0);
  });

  test("giocatore (senza presenza): nessuna conferma", async () => {
    mount("player");
    await waitFor(() => expect(sources).toHaveLength(1));
    act(() => sources[0]!.emit("move.requested", { requestId: MOVE }));
    await new Promise((r) => setTimeout(r, 20));
    expect(ackCalls).toHaveLength(0);
  });

  test("evento senza id: nessuna conferma; conferma che risponde 500: errore ingoiato", async () => {
    ackStatus = 500;
    mount("gestore");
    await waitFor(() => expect(sources).toHaveLength(1));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    act(() => {
      sources[0]!.emit("move.requested", {});
      sources[0]!.emit("move.requested", { requestId: MOVE });
    });
    await waitFor(() => expect(ackCalls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
