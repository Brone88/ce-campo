import "@testing-library/jest-dom/vitest";
import { StrictMode, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildRoutes } from "../../App";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { CHAT_KEY, ChatView } from "../../core/chat/ChatView";
import { DELETION_CANCELLED_STATE } from "../../components/AccountDeletion/AccountDeletion";
import { DockContext } from "../../core/chat/dockContext";
import { ME_KEY } from "../../core/session";
import { DOCK_QUERY, SHELL_QUERY } from "../../lib/useMediaQuery";
import { t } from "../../copy/it";
import { testConfig } from "../../test/helpers";
import { stubQueries } from "../../test/media";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FIELD = uuid(3);
const AGENT = testConfig().brand.agentName;
const PLACEHOLDER = "Comunica una variazione…";

const me = (phone = true) => ({
  user: { id: uuid(1), name: "Nome", email: "n@example.com", role: "gestore", phone: null },
  verification: { email: true, phone, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "active" }],
});
const msg = (n: number, role: "user" | "assistant", text: string, widgets: unknown[] = []) => ({ id: uuid(100 + n), role, text, widgets, createdAt: `2026-11-01T10:00:0${n}.000Z` });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const STRUCTURE = { id: uuid(2), name: "Circolo", status: "active", serviceState: "active", timezone: "Europe/Rome", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: false };
const FIELD_ROW = { id: FIELD, structureId: uuid(2), name: "Campo 1", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 6000, status: "active", photoUrl: null, preferred: false };
const event = (n: number, over: Record<string, unknown> = {}) => ({ id: uuid(n), fieldId: FIELD, startAt: "2026-11-11T22:00:00.000Z", endAt: "2026-11-11T23:00:00.000Z", kind: "busy", note: "Amici", source: "gestore", structureWide: false, wholeDay: false, ...over });
/** Calendario finto: `held` lascia le risposte in sospeso finché il test non le risolve (con `resolve("fail")` falliscono). */
interface CalendarStub {
  events: ReturnType<typeof event>[];
  held?: boolean;
}
interface CalendarCall {
  url: string;
  resolve: (r?: "ok" | "fail") => void;
}

interface Post {
  body: { text?: string };
  resolve: (messages: ReturnType<typeof msg>[]) => void;
  fail: () => void;
}

/** API finta: cronologia modificabile, POST dei messaggi sotto controllo del test. */
function stubApi(opts: { phone?: boolean; history?: ReturnType<typeof msg>[]; service?: { state: string; days: number | null; subscription?: { status: string; currentPeriodEnd: string; cancelAtPeriodEnd: boolean } }; calendar?: CalendarStub; holdHistory?: boolean } = {}) {
  const state = { history: opts.history ?? [], posts: [] as Post[], historyCalls: 0, serviceCalls: 0, resets: 0, calendars: [] as CalendarCall[] };
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/me")) return json(me(opts.phone ?? true));
    if (url.includes("/api/chat/history")) {
      state.historyCalls++;
      // cronologia che non arriva mai: la chat non è pronta
      if (opts.holdHistory) return new Promise<Response>(() => {});
      return json({ messages: state.history, nextBefore: null });
    }
    if (url.endsWith("/api/chat/messages") && init?.method === "POST") {
      return new Promise<Response>((resolve) => {
        state.posts.push({
          body: JSON.parse(String(init.body)),
          resolve: (messages) => {
            state.history = [...state.history, ...messages];
            resolve(json({ messages }));
          },
          fail: () => resolve(new Response(JSON.stringify({ error: "boom" }), { status: 500 })),
        });
      });
    }
    if (url.endsWith("/api/chat/reset") && init?.method === "POST") {
      state.resets++;
      state.history = [];
      return new Response(null, { status: 204 });
    }
    // struttura e calendario veri solo se il test li chiede: gli altri test li hanno sempre avuti in 404
    if (opts.calendar && url.includes("/api/gestore/structure")) return json({ structure: STRUCTURE, fields: [FIELD_ROW], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } });
    if (opts.calendar && url.includes("/api/gestore/calendar")) {
      const reply = (r: "ok" | "fail") => (r === "ok" ? json({ fieldId: FIELD, structureId: uuid(2), timezone: "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots: [], externalEvents: opts.calendar!.events }) : new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
      if (!opts.calendar.held) return reply("ok");
      return new Promise<Response>((resolve) => state.calendars.push({ url, resolve: (r = "ok") => resolve(reply(r)) }));
    }
    if (url.includes("/api/gestore/service-state")) {
      state.serviceCalls++;
      return json({ structureId: uuid(2), serviceState: opts.service?.state ?? "active", changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: "2027-01-12T10:00:00.000Z", endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: opts.service?.subscription ?? null }, daysRemaining: opts.service?.days ?? null });
    }
    if (url.includes("/api/gestore/channels")) {
      return json({ channels: [{ provider: "telegram", linked: true, isPrimary: false, linkedAt: "2026-11-01T10:00:00.000Z", available: true }], primary: "phone", phone: { verified: true, isPrimary: true }, contactPhone: null, callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } });
    }
    if (url.includes("/api/gestore/checks")) return json({ checks: [] });
    if (url.includes("/api/gestore/bookings")) return json({ bookings: [] });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return { state, fn };
}

/** L'albero vero delle route (App.buildRoutes), con il layout della chat fissa. */
function mount(route: string | { pathname: string; state: unknown }, strict = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [route] });
  const tree = (
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <RouterProvider router={router} />
      </StaticConfigProvider>
    </QueryClientProvider>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  const go = (to: string) => act(async () => void (await router.navigate(to)));
  return { qc, router, go };
}

const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const send = () => fireEvent.submit(box().closest("form")!);
const dock = () => screen.getByRole("complementary");
const flush = () => act(() => new Promise((r) => setTimeout(r, 30)));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.body.dataset.chatBusy;
});

describe("chat fissa: dove c'è", () => {
  test("sul Calendario un solo complementary, un solo campo per scrivere (dentro), un solo h1", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao dal passato")] });
    mount("/gestore/calendario");
    const aside = await screen.findByRole("complementary", { name: `Chat con ${AGENT}` });
    expect(await within(aside).findByText("Ciao dal passato")).toBeInTheDocument();
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    const boxes = screen.getAllByRole("textbox");
    expect(boxes).toHaveLength(1);
    expect(aside).toContainElement(boxes[0]!);
    expect(boxes[0]).toHaveAttribute("placeholder", PLACEHOLDER);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Calendario"]);
  });

  test("a chat vuota lo stato vuoto è un h3 nella chat fissa e la pagina ha ancora un solo h1", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    mount("/gestore/calendario");
    const aside = await screen.findByRole("complementary");
    expect(await within(aside).findByRole("heading", { level: 3, name: "Che variazione segniamo?" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Calendario"]);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  test("a chat piena l'h1 nascosto della chat non c'è nella chat fissa", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")] });
    mount("/gestore/notifiche");
    const aside = await screen.findByRole("complementary");
    await within(aside).findByText("Ciao");
    expect(within(aside).queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  test.each(["/gestore/verifiche", "/Gestore/Verifiche"])("su %s non c'è, anche con il telefono verificato", async (route) => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    mount(route);
    await screen.findAllByRole("heading", { level: 1 });
    await flush();
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  test("/gestore sotto 1280px ha la chat grande: un solo campo per scrivere, con il segnaposto del gestore", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: false });
    stubApi();
    mount("/gestore");
    expect(await screen.findByPlaceholderText(PLACEHOLDER)).toBeInTheDocument();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  test("con il telefono non verificato non c'è", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ phone: false });
    mount("/gestore/calendario");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    await flush();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(state.historyCalls).toBe(0);
  });

  test("sotto 1280px non c'è e il Calendario non chiede la cronologia", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: false });
    const { state } = stubApi();
    mount("/gestore/calendario");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    await flush();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(state.historyCalls).toBe(0);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  test("senza matchMedia non c'è", async () => {
    vi.stubGlobal("matchMedia", undefined);
    const { state } = stubApi();
    mount("/gestore/calendario");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    await flush();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(state.historyCalls).toBe(0);
  });
});

describe("chat fissa: invio e navigazione", () => {
  test("inviare dalla chat fissa non cambia pagina; messaggio e risposta compaiono", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi();
    const { router } = mount("/gestore/calendario?campo=" + FIELD);
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("Il campo 2 è occupato");
    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(state.posts[0]!.body).toEqual({ text: "Il campo 2 è occupato" });
    expect(within(dock()).getByText("Il campo 2 è occupato")).toBeInTheDocument();
    await act(async () => state.posts[0]!.resolve([msg(2, "user", "Il campo 2 è occupato"), msg(3, "assistant", "Segnato")]));
    expect(await within(dock()).findByText("Segnato")).toBeInTheDocument();
    expect(within(dock()).getAllByText("Il campo 2 è occupato")).toHaveLength(1);
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    expect(router.state.location.search).toBe("?campo=" + FIELD);
    expect(box().value).toBe("");
  });

  test("la chat fissa non si rimonta cambiando pagina", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")] });
    const { go, router } = mount("/gestore/calendario");
    const first = await screen.findByRole("complementary");
    await within(first).findByText("Ciao");
    for (const to of ["/gestore/notifiche", "/gestore/account", "/gestore/calendario"]) {
      await go(to);
      expect(router.state.location.pathname).toBe(to);
      await screen.findAllByRole("heading", { level: 1 });
      expect(screen.getByRole("complementary")).toBe(first);
    }
  });

  // 23:30 a Roma dell'11 novembre = 22:30 UTC
  const seeEvent = (target = `calendar:${FIELD}:2026-11-11T22:30:00.000Z`) => ({ id: "a1", label: "Vedi evento", variant: "secondary", action: { type: "navigate", target } });
  const eventCard = (n: number, withEvent = true) => msg(n, "assistant", "Fatto", [{ type: "result_card", state: "external", title: "Occupazione", ...(withEvent ? { refs: { eventId: uuid(40) } } : {}), actions: [seeEvent()] }]);

  test("«Vedi evento» di una scheda con eventId apre il dettaglio e la chat resta montata", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [eventCard(1)], calendar: { events: [event(40)] } });
    const { router } = mount("/gestore/notifiche");
    const first = await screen.findByRole("complementary");
    fireEvent.click(await within(first).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/gestore/eventi/${uuid(40)}`));
    expect(router.state.location.search).toBe(`?campo=${FIELD}&giorno=2026-11-11`);
    await screen.findByRole("heading", { level: 1, name: "Evento esterno" });
    expect(screen.getByRole("complementary")).toBe(first);
  });

  test("«Vedi evento» di una scheda di chiusura (senza eventId) apre il dettaglio della chiusura", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [eventCard(1, false)], calendar: { events: [event(41, { kind: "closed", structureWide: true, note: "Ferie" })] } });
    const { router } = mount("/gestore/notifiche");
    const first = await screen.findByRole("complementary");
    fireEvent.click(await within(first).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/gestore/eventi/${uuid(41)}`));
    await screen.findByRole("heading", { level: 1, name: "Struttura chiusa" });
    expect(screen.getByRole("complementary")).toBe(first);
  });

  test("«Vedi evento» con l'evento sparito, con il Calendario già aperto su un altro campo e giorno, lo sposta sui nuovi", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [eventCard(1)], calendar: { events: [] } });
    const { router } = mount(`/gestore/calendario?campo=${uuid(9)}&giorno=2026-10-01`);
    const first = await screen.findByRole("complementary");
    fireEvent.click(await within(first).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.search).toBe(`?campo=${FIELD}&giorno=2026-11-11`));
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    expect(screen.getByRole("complementary")).toBe(first);
  });

  test("«Vedi evento» prima che le strutture siano arrivate: il Calendario sul campo e sul giorno, subito", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [eventCard(1)] }); // struttura in 404: i campi non arrivano mai
    const { router } = mount("/gestore/notifiche");
    fireEvent.click(await within(await screen.findByRole("complementary")).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/gestore/calendario"));
    expect(router.state.location.search).toBe(`?campo=${FIELD}&giorno=2026-11-11`);
  });

  test("mobile, chat grande (senza matchMedia): la scheda con eventId apre il dettaglio", async () => {
    stubApi({ history: [eventCard(1)], calendar: { events: [event(40)] } });
    const { router } = mount("/gestore");
    fireEvent.click(await screen.findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/gestore/eventi/${uuid(40)}`));
  });

  test("mobile, chat grande (senza matchMedia): la scheda di chiusura apre il dettaglio", async () => {
    stubApi({ history: [eventCard(1, false)], calendar: { events: [event(41, { kind: "closed", structureWide: true, note: "Ferie" })] } });
    const { router } = mount("/gestore");
    fireEvent.click(await screen.findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/gestore/eventi/${uuid(41)}`));
  });

  test("doppio clic durante la ricerca: una sola ricerca e una sola navigazione", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: [eventCard(1)], calendar: { events: [event(40)], held: true } });
    const { router } = mount("/gestore/notifiche");
    const button = await within(await screen.findByRole("complementary")).findByRole("button", { name: "Vedi evento" });
    const visited: string[] = [];
    router.subscribe((s) => visited.push(s.location.pathname));
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(state.calendars).toHaveLength(1));
    await flush();
    expect(state.calendars).toHaveLength(1);
    await act(async () => state.calendars[0]!.resolve());
    await waitFor(() => expect(router.state.location.pathname).toBe(`/gestore/eventi/${uuid(40)}`));
    await flush();
    expect(visited.filter((p) => p.startsWith("/gestore/eventi/"))).toHaveLength(1);
  });

  test("cambiando pagina prima della risposta non si cambia pagina dopo", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: [eventCard(1)], calendar: { events: [event(40)], held: true } });
    const { router, go } = mount("/gestore/notifiche");
    fireEvent.click(await within(await screen.findByRole("complementary")).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(state.calendars).toHaveLength(1));
    await go("/gestore/account");
    await act(async () => state.calendars[0]!.resolve());
    await flush();
    expect(router.state.location.pathname).toBe("/gestore/account");
  });

  test("smontando la chat prima della risposta non si cambia pagina dopo", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: [eventCard(1)], calendar: { events: [event(40)], held: true } });
    const { router } = mount("/gestore/notifiche");
    fireEvent.click(await within(await screen.findByRole("complementary")).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(state.calendars).toHaveLength(1));
    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    await act(async () => state.calendars[0]!.resolve());
    await flush();
    expect(router.state.location.pathname).toBe("/gestore/notifiche");
  });

  test("dopo un errore il Calendario si apre comunque e si può cliccare di nuovo", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: [eventCard(1)], calendar: { events: [event(40)], held: true } });
    const { router, go } = mount("/gestore/notifiche");
    const first = await screen.findByRole("complementary");
    fireEvent.click(await within(first).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(state.calendars).toHaveLength(1));
    await act(async () => state.calendars[0]!.resolve("fail"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/gestore/calendario"));
    expect(router.state.location.search).toBe(`?campo=${FIELD}&giorno=2026-11-11`);
    // il Calendario ha fatto la sua richiesta (le risposte in sospeso si chiudono): si torna indietro e si riprova
    await act(async () => state.calendars.forEach((c) => c.resolve()));
    await go("/gestore/notifiche");
    const again = await within(screen.getByRole("complementary")).findByRole("button", { name: "Vedi evento" });
    const before = state.calendars.length;
    fireEvent.click(again);
    await waitFor(() => expect(state.calendars.length).toBeGreaterThan(before));
    await act(async () => state.calendars.at(-1)!.resolve());
    await waitFor(() => expect(router.state.location.pathname).toBe(`/gestore/eventi/${uuid(40)}`));
  });

  test("giocatore: la navigazione resta sincrona, senza strutture né calendario", async () => {
    const { state } = stubApi({ history: [msg(1, "assistant", "Fatto", [{ type: "actions", actions: [seeEvent()] }])], calendar: { events: [], held: true } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter([{ path: "*", element: <ChatView variant="player" /> }], { initialEntries: ["/prenota"] });
    render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Vedi evento" }));
    // nessuna attesa: la navigazione è già avvenuta e porta al Calendario (Europe/Rome)
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    expect(router.state.location.search).toBe(`?campo=${FIELD}&giorno=2026-11-11`);
    expect(state.calendars).toHaveLength(0);
  });

  test("«Nuova chat» nella chat fissa apre il dialog e azzera la conversazione", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: [msg(1, "assistant", "Ciao dal passato")] });
    mount("/gestore/calendario");
    const aside = await screen.findByRole("complementary");
    await within(aside).findByText("Ciao dal passato");
    fireEvent.click(within(aside).getByRole("button", { name: "Nuova chat" }));
    expect(screen.getByText("Cancellare la conversazione e ricominciare?")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Conferma"));
    await waitFor(() => expect(state.resets).toBe(1));
    await waitFor(() => expect(within(aside).queryByText("Ciao dal passato")).toBeNull());
    expect(await within(aside).findByRole("heading", { level: 3, name: "Che variazione segniamo?" })).toBeInTheDocument();
  });
});

describe("chat fissa: la bozza", () => {
  test("resta cambiando pagina, aprendo /gestore e tornando, e dopo l'invio è vuota ovunque", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi();
    const { go } = mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("una bozza");

    await go("/gestore/notifiche");
    await screen.findByRole("complementary");
    expect(box().value).toBe("una bozza");

    // la chat grande c'è solo sotto 1280px
    act(() => set(DOCK_QUERY, false));
    await go("/gestore");
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(box().value).toBe("una bozza");

    await go("/gestore/calendario");
    act(() => set(DOCK_QUERY, true));
    expect((await screen.findByRole("complementary")) && box().value).toBe("una bozza");

    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(box().value).toBe("");
    act(() => set(DOCK_QUERY, false));
    await go("/gestore");
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(box().value).toBe("");
    act(() => set(DOCK_QUERY, true));
    await go("/gestore/account");
    await screen.findByRole("complementary");
    expect(box().value).toBe("");
  });

  test("resta scendendo sotto 1280px e riallargando; il composer del Calendario non la usa", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("una bozza");

    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    // il composer della pagina parte vuoto e quello che vi si scrive non tocca la bozza
    expect(box().value).toBe("");
    type("altro testo");

    act(() => set(DOCK_QUERY, true));
    expect((await screen.findByRole("complementary")) && box().value).toBe("una bozza");
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  test("scendendo a 900px e risalendo a 1280px una bozza non inviata resta", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("una bozza");
    act(() => {
      set(DOCK_QUERY, false);
      set(SHELL_QUERY, false);
    });
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    act(() => {
      set(SHELL_QUERY, true);
      set(DOCK_QUERY, true);
    });
    expect((await screen.findByRole("complementary")) && box().value).toBe("una bozza");
  });

  test("una bozza inviata sotto 1024px non torna riallargando la finestra", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: false });
    const { state } = stubApi();
    const { go } = mount("/gestore");
    await screen.findByPlaceholderText(PLACEHOLDER);
    type("già inviata");
    act(() => set(SHELL_QUERY, false));
    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    await go("/gestore/calendario");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    act(() => {
      set(SHELL_QUERY, true);
      set(DOCK_QUERY, true);
    });
    expect((await screen.findByRole("complementary")) && box().value).toBe("");
  });

  test("anche in StrictMode lo scambio dei composer non azzera la bozza", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { go } = mount("/gestore/calendario", true);
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("una bozza");
    act(() => set(DOCK_QUERY, false));
    await go("/gestore");
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(box().value).toBe("una bozza");
    act(() => set(DOCK_QUERY, true));
    await go("/gestore/notifiche");
    await screen.findByRole("complementary");
    expect(box().value).toBe("una bozza");
  });

  test("tra una sessione e l'altra non resta niente", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { qc, go } = mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("una bozza");
    // logout: la guardia manda via dall'area del gestore e il layout si smonta
    await act(async () => qc.setQueryData(ME_KEY, null));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    await act(async () => qc.setQueryData(ME_KEY, me()));
    await go("/gestore/calendario");
    await screen.findByRole("complementary");
    expect(box().value).toBe("");
  });
});

describe("chat fissa: invio in corso", () => {
  const action = { id: "a1", label: "Azione uno", variant: "secondary", action: { type: "command", command: "authorize_search" } };
  const history = () => [msg(1, "assistant", "Scegli", [{ type: "actions", actions: [action] }])];

  test("passando a /gestore o attraversando i 1280px il lavoro resta segnalato e la risposta arriva", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: history() });
    const { go } = mount("/gestore/calendario");
    const aside = await screen.findByRole("complementary");
    await within(aside).findByText("Scegli");
    type("Ciao campo");
    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(document.body.dataset.chatBusy).toBe("1");
    expect(within(aside).getByRole("status")).toHaveTextContent(`${AGENT} sta scrivendo`);
    expect(within(aside).getByRole("button", { name: "Azione uno" })).toBeDisabled();
    expect(within(aside).getByRole("button", { name: "Nuova chat" })).toBeDisabled();

    // si scende sotto 1280px: nessuna chat visibile, ma il segnale per l'aggiornamento resta
    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(document.body.dataset.chatBusy).toBe("1");
    act(() => set(DOCK_QUERY, true));
    const again = await screen.findByRole("complementary");
    expect(within(again).getByRole("status")).toBeInTheDocument();
    expect(within(again).getByRole("button", { name: "Azione uno" })).toBeDisabled();

    // /gestore sotto 1280px: la chat grande si monta con l'invio ancora in corso
    act(() => set(DOCK_QUERY, false));
    await go("/gestore");
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(await screen.findByText(`${AGENT} sta scrivendo`, { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Azione uno" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Nuova chat" })).toBeDisabled();
    expect(document.body.dataset.chatBusy).toBe("1");

    await act(async () => state.posts[0]!.resolve([msg(2, "user", "Ciao campo"), msg(3, "assistant", "Risposta")]));
    expect(await screen.findByText("Risposta")).toBeInTheDocument();
    await waitFor(() => expect(document.body.dataset.chatBusy).toBeUndefined());
    expect(screen.queryByText("sta scrivendo", { exact: false })).toBeNull();
    expect(screen.getByRole("button", { name: "Azione uno" })).toBeEnabled();
  });

  test("se la risposta arriva mentre la chat fissa non c'è, alla riapertura è già in cronologia", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi();
    const { qc } = mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("Ciao campo");
    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    await act(async () => state.posts[0]!.resolve([msg(2, "user", "Ciao campo"), msg(3, "assistant", "Risposta")]));
    await waitFor(() => expect(document.body.dataset.chatBusy).toBeUndefined());
    // la risposta è già nella cache, prima che una chat si rimonti
    expect(qc.getQueryData<{ messages: Array<{ text: string }> }>(CHAT_KEY)?.messages.map((m) => m.text)).toContain("Risposta");
    act(() => set(DOCK_QUERY, true));
    expect(await within(await screen.findByRole("complementary")).findByText("Risposta")).toBeInTheDocument();
  });

  test("primo messaggio di una chat vuota, dopo un rimontaggio: niente stato vuoto accanto a «sta scrivendo»", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi();
    const { go } = mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("Ciao campo");
    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    act(() => set(DOCK_QUERY, true));
    const again = await screen.findByRole("complementary");
    await within(again).findByText("sta scrivendo", { exact: false });
    expect(within(again).queryByRole("heading", { level: 3 })).toBeNull();
    act(() => set(DOCK_QUERY, false));
    await go("/gestore");
    await screen.findByText("sta scrivendo", { exact: false });
    await flush();
    expect(screen.queryByRole("heading", { name: "Che variazione segniamo?" })).toBeNull();
  });

  test("un invio che fallisce dopo un rimontaggio: toast di errore e segnale di lavoro tolto", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi();
    mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("Ciao campo");
    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    act(() => set(DOCK_QUERY, true));
    await screen.findByRole("complementary");
    await act(async () => state.posts[0]!.fail());
    expect(await screen.findByText(t("chat.sendError"))).toBeInTheDocument();
    await waitFor(() => expect(document.body.dataset.chatBusy).toBeUndefined());
    expect(screen.queryByText("sta scrivendo", { exact: false })).toBeNull();
  });
});

describe("senza voce «Chat» con la chat fissa", () => {
  const nav = () => within(document.querySelector("nav") as HTMLElement);

  test.each([
    ["/gestore", false],
    ["/gestore/", false],
    ["/Gestore", false],
    ["/gestore", true],
  ])("con la chat fissa %s porta al Calendario (StrictMode %s): una chat, un campo, un h1, nessuno stato", async (route, strict) => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { router } = mount(route, strict);
    await screen.findByRole("complementary");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    expect(router.state.location.state).toBeNull();
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  test("il menu non ha «Chat» con la chat fissa, ma ha Calendario e Account", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    mount("/gestore/calendario");
    await screen.findByRole("complementary");
    expect(nav().queryByRole("link", { name: "Chat" })).toBeNull();
    expect(nav().getByRole("link", { name: "Calendario" })).toBeInTheDocument();
    expect(nav().getByRole("link", { name: "Account" })).toBeInTheDocument();
  });

  test("«Chat» c'è sotto 1280px e, a 1280px, con il telefono non verificato", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: false });
    stubApi();
    mount("/gestore/calendario");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    expect(nav().getByRole("link", { name: "Chat" })).toBeInTheDocument();
    cleanup();
    set(DOCK_QUERY, true);
    stubApi({ phone: false });
    mount("/gestore/calendario");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    await flush();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(nav().getByRole("link", { name: "Chat" })).toBeInTheDocument();
  });

  test("«Torna alla chat» e «Torna a …» mancano con la chat fissa e ci sono sotto 1280px", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { go } = mount("/gestore/notifiche");
    await screen.findByRole("complementary");
    await screen.findByRole("heading", { level: 1, name: "Notifiche" });
    expect(screen.queryByRole("link", { name: "Torna alla chat" })).toBeNull();
    await go("/gestore/account");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("link", { name: /^Torna a / })).toBeNull();
    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.getByRole("link", { name: /^Torna a / })).toHaveAttribute("href", "/gestore"));
    await go("/gestore/notifiche");
    expect(await screen.findByRole("link", { name: "Torna alla chat" })).toHaveAttribute("href", "/gestore");
  });

  test("la card del piano sta in fondo alla navigazione, non nell'aside; una sola richiesta per cronologia e stato", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: [msg(1, "assistant", "Ciao")], service: { state: "trial", days: 24 } });
    mount("/gestore/calendario");
    const aside = await screen.findByRole("complementary");
    await within(aside).findByText("Ciao");
    const nav = screen.getByRole("navigation");
    const card = await within(nav).findByRole("region", { name: "Il tuo abbonamento" });
    expect(card.closest("nav")).toBe(nav);
    expect(within(card).getByLabelText("Tempo di prova trascorso")).toBeInTheDocument();
    expect(within(card).getByText(/24 giorni rimanenti/)).toBeInTheDocument();
    expect(within(aside).queryByLabelText("Tempo di prova trascorso")).toBeNull();
    await flush();
    expect(state.historyCalls).toBe(1);
    expect(state.serviceCalls).toBe(1);
  });

  test("con stato «active» senza abbonamento la card non c'è", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi({ history: [msg(1, "assistant", "Ciao")] });
    mount("/gestore/calendario");
    const aside = await screen.findByRole("complementary");
    await within(aside).findByText("Ciao");
    await waitFor(() => expect(state.serviceCalls).toBe(1));
    await flush();
    expect(screen.queryByRole("region", { name: "Il tuo abbonamento" })).toBeNull();
  });

  test("con stato «active» e abbonamento la card mostra rinnovo e link", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")], service: { state: "active", days: null, subscription: { status: "active", currentPeriodEnd: "2027-02-12T10:00:00.000Z", cancelAtPeriodEnd: false } } });
    mount("/gestore/calendario");
    const card = await within(await screen.findByRole("navigation")).findByRole("region", { name: "Il tuo abbonamento" });
    expect(within(card).getByText("Abbonamento attivo")).toBeInTheDocument();
    expect(within(card).getByText(/Si rinnova il/)).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Gestisci abbonamento" })).toHaveAttribute("href", "/gestore/account/abbonamento");
  });

  test("con la disdetta a fine periodo la card propone di riattivare il rinnovo", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")], service: { state: "active", days: null, subscription: { status: "active", currentPeriodEnd: "2027-02-12T10:00:00.000Z", cancelAtPeriodEnd: true } } });
    mount("/gestore/calendario");
    const card = await within(await screen.findByRole("navigation")).findByRole("region", { name: "Il tuo abbonamento" });
    expect(within(card).getByText(/Attivo fino al/)).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Riattiva il rinnovo" })).toBeInTheDocument();
  });

  test.each([false, true])("richiesta di eliminazione annullata, con la chat fissa (StrictMode %s): l'avviso appare una volta, sul Calendario, e sparisce al cambio pagina", async (strict) => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { router, go } = mount({ pathname: "/gestore", state: DELETION_CANCELLED_STATE }, strict);
    const aside = await screen.findByRole("complementary");
    expect(await within(aside).findByText(t("account.delete.cancelled"))).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    expect(screen.getAllByText(t("account.delete.cancelled"))).toHaveLength(1);
    await go("/gestore/notifiche");
    await waitFor(() => expect(screen.queryByText(t("account.delete.cancelled"))).toBeNull());
    await go("/gestore/calendario");
    await flush();
    expect(screen.queryByText(t("account.delete.cancelled"))).toBeNull();
  });

  test("l'avviso di eliminazione annullata non aspetta la cronologia; la card della prova sì", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi({ holdHistory: true, service: { state: "trial", days: 24 } });
    mount({ pathname: "/gestore", state: DELETION_CANCELLED_STATE });
    const aside = await screen.findByRole("complementary");
    expect(await within(aside).findByText(t("account.delete.cancelled"))).toBeInTheDocument();
    await flush();
    expect(within(aside).queryByLabelText("Tempo di prova trascorso")).toBeNull();
  });

  test("sotto 1280px l'avviso è nella chat grande; passando al Calendario e allargando non compare nella chat fissa", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: false });
    stubApi();
    const { go } = mount({ pathname: "/gestore", state: DELETION_CANCELLED_STATE });
    expect(await screen.findByText(t("account.delete.cancelled"))).toBeInTheDocument();
    await go("/gestore/calendario");
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    act(() => set(DOCK_QUERY, true));
    const aside = await screen.findByRole("complementary");
    await within(aside).findByRole("heading", { level: 3 });
    await flush();
    expect(screen.queryByText(t("account.delete.cancelled"))).toBeNull();
  });

  test("allargando su /gestore con una bozza e un invio in corso: Calendario con la chat fissa, bozza e «sta scrivendo» al loro posto", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: false });
    const { state } = stubApi();
    const { router } = mount("/gestore");
    await screen.findByPlaceholderText(PLACEHOLDER);
    type("primo");
    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    type("seconda bozza");
    act(() => set(DOCK_QUERY, true));
    const aside = await screen.findByRole("complementary");
    await waitFor(() => expect(router.state.location.pathname).toBe("/gestore/calendario"));
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(box().value).toBe("seconda bozza");
    expect(await within(aside).findByText("sta scrivendo", { exact: false })).toBeInTheDocument();
    expect(document.body.dataset.chatBusy).toBe("1");
    expect(screen.queryByRole("heading", { name: "Che variazione segniamo?" })).toBeNull();
  });

  test("stringendo sul Calendario si resta sulla pagina: torna «Chat» e il composer della pagina", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { router } = mount("/gestore/calendario");
    await screen.findByRole("complementary");
    act(() => set(DOCK_QUERY, false));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    expect(nav().getByRole("link", { name: "Chat" })).toBeInTheDocument();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  test("«Continua» in /gestore/verifiche a 1280px, a telefono verificato, porta al Calendario", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { router } = mount("/gestore/verifiche");
    fireEvent.click(await screen.findByRole("button", { name: "Continua" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/gestore/calendario"));
    await screen.findByRole("complementary");
  });
});

/** Un invio della chat già in corso, avviato da altri (una chat che poi si è smontata). */
const pendingElsewhere = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const other = qc.getMutationCache().build(qc, { mutationKey: ["chat", "post"], mutationFn: () => new Promise<never>(() => {}) });
  void other.execute(undefined).catch(() => {});
  return qc;
};

describe("ChatView del giocatore", () => {
  function renderChat(ui: ReactElement, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter>{ui}</MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    return qc;
  }

  test("non riceve la bozza, neppure dentro il layout", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")] });
    const draft = { current: "bozza del gestore" };
    renderChat(
      <DockContext.Provider value={{ docked: false, draft, busyManaged: false, deletionCancelled: false }}>
        <ChatView />
      </DockContext.Provider>,
    );
    await screen.findByText("Ciao");
    expect(box().value).toBe("");
    type("testo del giocatore");
    expect(draft.current).toBe("bozza del gestore");
  });

  test("lo stato di lavoro non reagisce agli invii altrui", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")] });
    renderChat(<ChatView />, pendingElsewhere());
    await screen.findByText("Ciao");
    await flush();
    expect(screen.queryByText("sta scrivendo", { exact: false })).toBeNull();
    expect(document.body.dataset.chatBusy).toBeUndefined();
  });

  test("con un invio altrui in corso la chat vuota resta «vuota»", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubApi();
    renderChat(<ChatView intro={({ empty }) => <p>{empty ? "intro vuota" : "intro piena"}</p>} />, pendingElsewhere());
    expect(await screen.findByText("intro vuota")).toBeInTheDocument();
  });
});

describe("ChatView del gestore", () => {
  function renderChat(ui: ReactElement, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter>{ui}</MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    return qc;
  }

  test("la chat grande del gestore usa la bozza da 1024px, sotto no", async () => {
    const set = stubQueries({ [SHELL_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")] });
    const draft = { current: "bozza" };
    renderChat(
      <DockContext.Provider value={{ docked: false, draft, busyManaged: false, deletionCancelled: false }}>
        <ChatView variant="gestore" />
      </DockContext.Provider>,
    );
    await screen.findByText("Ciao");
    expect(box().value).toBe("bozza");
    type("bozza nuova");
    expect(draft.current).toBe("bozza nuova");
    act(() => set(SHELL_QUERY, false));
    type("sotto 1024");
    expect(draft.current).toBe("bozza nuova");
  });

  test("lo stato di lavoro segue gli invii di un'altra chat", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubApi({ history: [msg(1, "assistant", "Ciao")] });
    renderChat(<ChatView variant="gestore" />, pendingElsewhere());
    expect(await screen.findByText("sta scrivendo", { exact: false })).toBeInTheDocument();
    expect(document.body.dataset.chatBusy).toBe("1");
  });

  test("con un invio in corso la chat vuota non è «vuota»", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubApi();
    renderChat(<ChatView variant="gestore" intro={({ empty }) => <p>{empty ? "intro vuota" : "intro piena"}</p>} />, pendingElsewhere());
    expect(await screen.findByText("intro piena")).toBeInTheDocument();
    await flush();
    expect(screen.queryByText("intro vuota")).toBeNull();
  });
});
