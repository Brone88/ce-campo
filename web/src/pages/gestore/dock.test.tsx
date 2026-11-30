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
  authMethods: [],
  structures: [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "active" }],
});
const msg = (n: number, role: "user" | "assistant", text: string, widgets: unknown[] = []) => ({ id: uuid(100 + n), role, text, widgets, createdAt: `2026-11-01T10:00:0${n}.000Z` });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

interface Post {
  body: { text?: string };
  resolve: (messages: ReturnType<typeof msg>[]) => void;
  fail: () => void;
}

/** API finta: cronologia modificabile, POST dei messaggi sotto controllo del test. */
function stubApi(opts: { phone?: boolean; history?: ReturnType<typeof msg>[] } = {}) {
  const state = { history: opts.history ?? [], posts: [] as Post[], historyCalls: 0, resets: 0 };
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/me")) return json(me(opts.phone ?? true));
    if (url.includes("/api/chat/history")) {
      state.historyCalls++;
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
    if (url.includes("/api/gestore/service-state")) return json({ structureId: uuid(2), serviceState: "active", changedAt: null, trialStartedAt: null, trialDays: 30, daysRemaining: null });
    if (url.includes("/api/gestore/checks")) return json({ checks: [] });
    if (url.includes("/api/gestore/bookings")) return json({ bookings: [] });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return { state, fn };
}

/** L'albero vero delle route (App.buildRoutes), con il layout della chat fissa. */
function mount(route: string, strict = false) {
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

  test.each(["/gestore", "/gestore/", "/gestore/verifiche", "/Gestore", "/Gestore/Verifiche"])("su %s non c'è, anche con il telefono verificato", async (route) => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    mount(route);
    await screen.findAllByRole("heading", { level: 1 });
    await flush();
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  test("/gestore ha la chat grande: un solo campo per scrivere, con il segnaposto del gestore", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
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

  test("«Vedi evento» apre il Calendario sul campo e sul giorno giusti e la chat resta montata", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    // 23:30 a Roma dell'11 novembre = 22:30 UTC
    const action = { id: "a1", label: "Vedi evento", variant: "secondary", action: { type: "navigate", target: `calendar:${FIELD}:2026-11-11T22:30:00.000Z` } };
    stubApi({ history: [msg(1, "assistant", "Fatto", [{ type: "actions", actions: [action] }])] });
    const { router } = mount("/gestore/notifiche");
    const first = await screen.findByRole("complementary");
    fireEvent.click(await within(first).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/gestore/calendario"));
    expect(router.state.location.search).toBe(`?campo=${FIELD}&giorno=2026-11-11`);
    await screen.findByRole("heading", { level: 1, name: "Calendario" });
    expect(screen.getByRole("complementary")).toBe(first);
  });

  test("«Vedi evento» con il Calendario già aperto su un altro campo e giorno lo sposta sui nuovi", async () => {
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const action = { id: "a1", label: "Vedi evento", variant: "secondary", action: { type: "navigate", target: `calendar:${FIELD}:2026-11-11T22:30:00.000Z` } };
    stubApi({ history: [msg(1, "assistant", "Fatto", [{ type: "actions", actions: [action] }])] });
    const { router } = mount(`/gestore/calendario?campo=${uuid(9)}&giorno=2026-10-01`);
    const first = await screen.findByRole("complementary");
    fireEvent.click(await within(first).findByRole("button", { name: "Vedi evento" }));
    await waitFor(() => expect(router.state.location.search).toBe(`?campo=${FIELD}&giorno=2026-11-11`));
    expect(screen.getByRole("complementary")).toBe(first);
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
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    const { state } = stubApi();
    const { go } = mount("/gestore/calendario");
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("una bozza");

    await go("/gestore/notifiche");
    await screen.findByRole("complementary");
    expect(box().value).toBe("una bozza");

    await go("/gestore");
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(box().value).toBe("una bozza");

    await go("/gestore/calendario");
    expect((await screen.findByRole("complementary")) && box().value).toBe("una bozza");

    send();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(box().value).toBe("");
    await go("/gestore");
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(box().value).toBe("");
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
    stubQueries({ [SHELL_QUERY]: true, [DOCK_QUERY]: true });
    stubApi();
    const { go } = mount("/gestore/calendario", true);
    await within(await screen.findByRole("complementary")).findByRole("heading", { level: 3 });
    type("una bozza");
    await go("/gestore");
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(box().value).toBe("una bozza");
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

    // /gestore: la chat grande si monta con l'invio ancora in corso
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
      <DockContext.Provider value={{ docked: false, draft, busyManaged: false }}>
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
      <DockContext.Provider value={{ docked: false, draft, busyManaged: false }}>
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
