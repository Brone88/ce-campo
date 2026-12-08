import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { t } from "../../copy/it";
import { GestoreChannels } from "./Channels";
import { DevicePush } from "./DevicePush";

const KEY = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const sub = { toJSON: () => ({ endpoint: "https://push.test.invalid/1", keys: { p256dh: "p", auth: "a" } }) };

interface Browser {
  permission: NotificationPermission;
  withPushManager?: boolean;
  existing?: unknown;
  subscribe?: () => Promise<unknown>;
  serverStatus?: number;
  ua?: string;
  platform?: string;
  touch?: number;
  standalone?: boolean;
}

let requestPermission: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
let state: { permission: NotificationPermission };
let existingNow: unknown;

function stub(b: Browser) {
  state = { permission: b.permission };
  requestPermission = vi.fn(async () => {
    state.permission = "granted";
    return "granted";
  });
  vi.stubGlobal("Notification", {
    get permission() {
      return state.permission;
    },
    requestPermission,
  });
  if (b.withPushManager !== false) vi.stubGlobal("PushManager", class {});
  else Reflect.deleteProperty(window, "PushManager");
  existingNow = b.existing ?? null;
  const subscribe = b.subscribe ?? (async () => sub);
  const registration = { pushManager: { getSubscription: async () => existingNow, subscribe: async () => ((existingNow = await subscribe()), existingNow) } };
  Object.defineProperty(navigator, "serviceWorker", { value: { ready: Promise.resolve(registration) }, configurable: true });
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: b.serverStatus ?? 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  if (b.ua) Object.defineProperty(navigator, "userAgent", { value: b.ua, configurable: true });
  if (b.platform) Object.defineProperty(navigator, "platform", { value: b.platform, configurable: true });
  if (b.touch !== undefined) Object.defineProperty(navigator, "maxTouchPoints", { value: b.touch, configurable: true });
  Object.defineProperty(navigator, "standalone", { value: b.standalone, configurable: true });
  window.matchMedia = ((q: string) => ({ matches: Boolean(b.standalone) && q.includes("standalone"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
}

const ORIGINAL = { ua: navigator.userAgent, platform: navigator.platform, touch: navigator.maxTouchPoints, matchMedia: window.matchMedia };

function restore() {
  Object.defineProperty(navigator, "userAgent", { value: ORIGINAL.ua, configurable: true });
  Object.defineProperty(navigator, "platform", { value: ORIGINAL.platform, configurable: true });
  Object.defineProperty(navigator, "maxTouchPoints", { value: ORIGINAL.touch, configurable: true });
  Reflect.deleteProperty(navigator, "standalone");
  Reflect.deleteProperty(navigator, "serviceWorker");
  window.matchMedia = ORIGINAL.matchMedia;
}

beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => undefined));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  restore();
});

const saved = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/me/push-subscriptions") && !String(c[0]).endsWith("/status"));

function renderDevice(key: string | null = KEY) {
  return render(
    <StaticConfigProvider config={testConfig({ vapidPublicKey: key })}>
      <DevicePush />
    </StaticConfigProvider>,
  );
}
const button = () => screen.getByRole("button", { name: t("gestore.device.enable") });

describe("Questo dispositivo: stati", () => {
  test("senza chiave VAPID non compare", () => {
    stub({ permission: "default" });
    const { container } = renderDevice(null);
    expect(container).toBeEmptyDOMElement();
  });

  test("permesso non ancora chiesto: «Non attive» con il pulsante; nessuna richiesta di permesso al caricamento", async () => {
    stub({ permission: "default" });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.inactive"))).toBeInTheDocument();
    expect(screen.getByText(t("gestore.device.state.inactive"))).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: t("gestore.device.title") })).toBeInTheDocument();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("il permesso si chiede solo al clic; «Attive» solo dopo il salvataggio sul server, senza più il pulsante", async () => {
    stub({ permission: "default" });
    renderDevice();
    await screen.findByText(t("gestore.device.inactive"));
    fireEvent.click(button());
    expect(await screen.findByText(t("gestore.device.active"))).toBeInTheDocument();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(saved()).toHaveLength(1);
    expect(screen.getByText(t("gestore.device.state.active"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("gestore.device.enable") })).toBeNull();
  });

  test("permesso già concesso: l'iscrizione si riallinea senza chiedere nulla e solo allora è «Attive»", async () => {
    stub({ permission: "granted", existing: sub });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.active"))).toBeInTheDocument();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(saved()).toHaveLength(1);
  });

  test("permesso concesso ma salvataggio non riuscito: non è «Attive», resta il pulsante", async () => {
    stub({ permission: "granted", existing: sub, serverStatus: 500 });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.inactive"))).toBeInTheDocument();
    expect(screen.queryByText(t("gestore.device.active"))).toBeNull();
    expect(button()).toBeEnabled();
  });

  test("errore del server al clic: «Attivazione non riuscita», pulsante per riprovare, poi riesce", async () => {
    stub({ permission: "default", serverStatus: 500 });
    renderDevice();
    await screen.findByText(t("gestore.device.inactive"));
    fireEvent.click(button());
    expect(await screen.findByRole("alert")).toHaveTextContent(t("gestore.device.failed"));
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 201, headers: { "content-type": "application/json" } }));
    fireEvent.click(button());
    expect(await screen.findByText(t("gestore.device.active"))).toBeInTheDocument();
  });

  test("errore del service worker al clic: attivazione non riuscita, non «non supportate»", async () => {
    stub({
      permission: "default",
      subscribe: async () => {
        throw new Error("push service down");
      },
    });
    renderDevice();
    await screen.findByText(t("gestore.device.inactive"));
    fireEvent.click(button());
    expect(await screen.findByText(t("gestore.device.failed"))).toBeInTheDocument();
    expect(screen.queryByText(t("gestore.device.unsupported"))).toBeNull();
    expect(button()).toBeEnabled();
  });

  test("un focus durante la richiesta del permesso non scarta l'esito del clic: il salvataggio fallito mostra l'errore", async () => {
    stub({ permission: "default", serverStatus: 500 });
    requestPermission.mockImplementation(async () => {
      state.permission = "granted";
      window.dispatchEvent(new Event("focus"));
      await new Promise((r) => setTimeout(r, 20));
      return "granted";
    });
    renderDevice();
    await screen.findByText(t("gestore.device.inactive"));
    fireEvent.click(button());
    expect(await screen.findByRole("alert")).toHaveTextContent(t("gestore.device.failed"));
    // il messaggio d'errore usa il riquadro d'errore esistente
    expect(screen.getByRole("alert").className).toContain("error");
    // una rilettura al focus dopo l'errore lo lascia
    act(() => void window.dispatchEvent(new Event("focus")));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByRole("alert")).toHaveTextContent(t("gestore.device.failed"));
  });

  test("lo stesso focus con esito positivo: un solo salvataggio sul server e «Attive»", async () => {
    stub({ permission: "default" });
    requestPermission.mockImplementation(async () => {
      state.permission = "granted";
      window.dispatchEvent(new Event("focus"));
      await new Promise((r) => setTimeout(r, 20));
      return "granted";
    });
    renderDevice();
    await screen.findByText(t("gestore.device.inactive"));
    fireEvent.click(button());
    expect(await screen.findByText(t("gestore.device.active"))).toBeInTheDocument();
    expect(saved()).toHaveLength(1);
  });

  test("permesso negato: «Bloccate» senza pulsante; permesso rifiutato al clic: «Bloccate»", async () => {
    stub({ permission: "denied" });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.blocked"))).toBeInTheDocument();
    expect(screen.getByText(t("gestore.device.state.blocked"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("gestore.device.enable") })).toBeNull();
    cleanup();
    stub({ permission: "default" });
    requestPermission.mockImplementation(async () => {
      state.permission = "denied";
      return "denied";
    });
    renderDevice();
    await screen.findByText(t("gestore.device.inactive"));
    fireEvent.click(button());
    expect(await screen.findByText(t("gestore.device.blocked"))).toBeInTheDocument();
  });

  test("browser senza funzioni per le notifiche: «non supporta», nessun pulsante", async () => {
    stub({ permission: "default", withPushManager: false });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.unsupported"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("gestore.device.enable") })).toBeNull();
  });

  test("iPhone fuori dalla schermata Home (senza PushManager): il testo della schermata Home", async () => {
    stub({ permission: "default", withPushManager: false, ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.ios"))).toBeInTheDocument();
    expect(screen.queryByText(t("gestore.device.unsupported"))).toBeNull();
  });

  test("iPad che si presenta come Mac (MacIntel con il tocco) fuori dalla schermata Home: stesso testo", async () => {
    stub({ permission: "default", withPushManager: false, ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", touch: 5 });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.ios"))).toBeInTheDocument();
  });

  test("un Mac senza tocco non è iOS; iOS già installato (standalone) o con PushManager si tratta normalmente", async () => {
    stub({ permission: "default", withPushManager: false, ua: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", touch: 0 });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.unsupported"))).toBeInTheDocument();
    cleanup();
    stub({ permission: "default", withPushManager: false, ua: "iPhone", standalone: true });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.unsupported"))).toBeInTheDocument();
    cleanup();
    stub({ permission: "default", ua: "iPhone" });
    renderDevice();
    expect(await screen.findByText(t("gestore.device.inactive"))).toBeInTheDocument();
    expect(button()).toBeInTheDocument();
  });

  test("al ritorno alla pagina (visibilità, focus) lo stato si ricontrolla senza chiedere il permesso", async () => {
    stub({ permission: "denied" });
    renderDevice();
    await screen.findByText(t("gestore.device.blocked"));
    state.permission = "default"; // l'utente sblocca dalle impostazioni del browser
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(await screen.findByText(t("gestore.device.inactive"))).toBeInTheDocument();
    state.permission = "denied";
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText(t("gestore.device.blocked"))).toBeInTheDocument();
    expect(requestPermission).not.toHaveBeenCalled();
  });
});

describe("Questo dispositivo in Canali e notifiche", () => {
  test("compare anche se la lettura dei canali fallisce", async () => {
    stub({ permission: "default" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 })));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig({ vapidPublicKey: KEY })}>
          <ToastProvider>
            <MemoryRouter>
              <GestoreChannels />
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: t("gestore.device.title") })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(t("gestore.device.inactive"))).toBeInTheDocument());
  });
});

describe("Questo dispositivo: notifica non confermata (#113)", () => {
  const staleBody = (stale: boolean) => ({ known: true, stale, lastAlertSentAt: null, lastAckAt: null });
  const route = (statuses: boolean[], calls: Array<{ method: string; url: string; body: string }>) =>
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ method: init?.method ?? "GET", url, body: String(init?.body ?? "") });
      const body = url.includes("/status") ? staleBody(statuses.length > 1 ? statuses.shift()! : statuses[0]!) : { ok: true };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
  const reenable = () => screen.getByRole("button", { name: t("gestore.device.reenable") });
  const old = (unsubscribe: () => Promise<boolean>) => ({ endpoint: "https://push.test.invalid/old", unsubscribe, toJSON: () => ({ endpoint: "https://push.test.invalid/old", keys: { p256dh: "p", auth: "a" } }) });
  const fresh = { toJSON: () => ({ endpoint: "https://push.test.invalid/new", keys: { p256dh: "p", auth: "a" } }) };

  test("stale: «Da controllare», avviso (status) e «Riattiva notifiche»; il clic ricrea l'iscrizione con il nuovo endpoint e torna «Attive»", async () => {
    const unsubscribe = vi.fn(async () => ((existingNow = null), true));
    const subscribe = vi.fn(async () => fresh);
    stub({ permission: "granted", existing: old(unsubscribe), subscribe });
    const calls: Array<{ method: string; url: string; body: string }> = [];
    route([true, false], calls);
    renderDevice();
    expect(await screen.findByText(t("gestore.device.unconfirmed"))).toBeInTheDocument();
    expect(screen.getByText(t("gestore.device.unconfirmed")).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(t("gestore.device.state.unconfirmed"))).toBeInTheDocument();
    expect(screen.queryByText(t("gestore.device.active"))).toBeNull();
    fireEvent.click(reenable());
    expect(await screen.findByText(t("gestore.device.active"))).toBeInTheDocument();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    const post = calls.filter((c) => c.method === "POST" && c.url.endsWith("/api/me/push-subscriptions")).at(-1);
    expect(post?.body).toContain("push.test.invalid/new");
    const del = calls.find((c) => c.method === "DELETE");
    expect(del?.body).toContain("push.test.invalid/old");
    expect(screen.queryByRole("button", { name: t("gestore.device.reenable") })).toBeNull();
  });

  test("non stale: «Attive» come prima", async () => {
    stub({ permission: "granted", existing: old(vi.fn(async () => true)) });
    route([false], []);
    renderDevice();
    expect(await screen.findByText(t("gestore.device.active"))).toBeInTheDocument();
    expect(screen.queryByText(t("gestore.device.state.unconfirmed"))).toBeNull();
  });

  test("riattivazione non riuscita: «Attivazione non riuscita»", async () => {
    stub({ permission: "granted", existing: old(vi.fn(async () => false)) });
    route([true], []);
    renderDevice();
    await screen.findByText(t("gestore.device.state.unconfirmed"));
    fireEvent.click(reenable());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(t("gestore.device.failed")));
  });

  test("permesso tolto nel frattempo: «Bloccate»", async () => {
    const unsubscribe = vi.fn(async () => {
      existingNow = null;
      state.permission = "denied";
      return true;
    });
    stub({ permission: "granted", existing: old(unsubscribe) });
    route([true], []);
    renderDevice();
    await screen.findByText(t("gestore.device.state.unconfirmed"));
    fireEvent.click(reenable());
    expect(await screen.findByText(t("gestore.device.blocked"))).toBeInTheDocument();
  });
});
