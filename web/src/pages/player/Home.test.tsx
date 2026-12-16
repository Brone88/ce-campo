import { act, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { PlayerHome } from "./Home";

const me = (canBook: boolean) => ({
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Luca Rossi", email: "l@example.it", role: "player", phone: null },
  verification: { email: true, phone: canBook, identity: canBook, identityMethod: null },
  missing: [],
  canBook,
  primaryChannel: "pwa",
  authMethods: [], tutorialHidden: true,
  structures: [],
});

function renderHome(canBook: boolean, extra?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const custom = extra?.(url, init);
      if (custom) return custom;
      if (url.endsWith("/api/me")) return new Response(JSON.stringify(me(canBook)), { status: 200 });
      if (url.includes("/api/chat/history")) return new Response(JSON.stringify({ messages: [], nextBefore: null }), { status: 200 });
      if (url.includes("/searches/active")) return new Response(JSON.stringify({ search: null }), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={["/prenota"]}>
            <PlayerHome />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("PlayerHome: menu «Chat / Calendario»", () => {
  test("con canBook il menu c'è e non restano «Usa il modulo» né «Scegli i campi»", async () => {
    renderHome(true);
    expect(await screen.findByRole("navigation", { name: "Modalità di prenotazione" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Chat" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByText("Usa il modulo")).toBeNull();
    expect(screen.queryByText("Scegli i campi")).toBeNull();
    expect(screen.queryByText(/^CON /)).toBeNull();
  });

  test("senza canBook il menu è assente", async () => {
    renderHome(false);
    expect(await screen.findByText("Completa il tuo accesso")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Modalità di prenotazione" })).toBeNull();
  });
});

describe("PlayerHome: stato vuoto", () => {
  const title = "Che partita organizziamo?";

  test("chat vuota con canBook: eyebrow, titolo e sottotitolo, niente saluto né suggerimenti", async () => {
    renderHome(true);
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getByText("TU PENSA A GIOCARE")).toBeInTheDocument();
    expect(screen.getByText("Dimmi quando e dove. Ordiniamo i tuoi campi preferiti e li verifichiamo tutti insieme.")).toBeInTheDocument();
    expect(screen.queryByText(/Ciao/)).toBeNull();
    expect(screen.queryByText("Venerdì alle 21")).toBeNull();
    expect(screen.queryByText(/Ripeti l/)).toBeNull();
  });

  test("sparisce appena il giocatore invia un messaggio", async () => {
    const user = userEvent.setup();
    renderHome(true, (url, init) => {
      if (url.includes("/api/chat/messages") && init?.method === "POST") return new Promise<Response>(() => {});
      return undefined;
    });
    await screen.findByRole("heading", { name: title });
    await user.type(screen.getByRole("textbox"), "Venerdì sera{Enter}");
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
    const h1 = screen.getAllByRole("heading", { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0]).toHaveTextContent(`Chat con ${testConfig().brand.agentName}`);
  });

  test("con messaggi in cronologia non c'è, e torna dopo «Nuova chat»", async () => {
    const user = userEvent.setup();
    let reset = false;
    const message = { id: "00000000-0000-4000-8000-0000000000aa", role: "user", text: "Ciao a tutti", widgets: [], createdAt: "2026-01-01T10:00:00.000Z" };
    renderHome(true, (url, init) => {
      if (url.includes("/api/chat/reset") && init?.method === "POST") {
        reset = true;
        return new Response(null, { status: 204 });
      }
      if (url.includes("/api/chat/history") && !reset) return new Response(JSON.stringify({ messages: [message], nextBefore: null }), { status: 200 });
      return undefined;
    });
    expect(await screen.findByText("Ciao a tutti")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Nuova chat" }));
    await user.click(await screen.findByRole("button", { name: "Conferma" }));
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  });

  test("con messaggi in cronologia c'è l'h1 nascosto; a chat vuota un solo h1", async () => {
    const message = { id: "00000000-0000-4000-8000-0000000000bb", role: "user", text: "Ciao a tutti", widgets: [], createdAt: "2026-01-01T10:00:00.000Z" };
    const first = renderHome(true, (url) => (url.includes("/api/chat/history") ? new Response(JSON.stringify({ messages: [message], nextBefore: null }), { status: 200 }) : undefined));
    expect(await screen.findByText("Ciao a tutti")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([`Chat con ${testConfig().brand.agentName}`]);
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
    first.unmount();
    renderHome(true);
    await screen.findByRole("heading", { name: title });
    const h1 = screen.getAllByRole("heading", { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0]).toHaveTextContent(title);
  });

  test("senza canBook c'è solo la scheda «Completa il tuo accesso»", async () => {
    renderHome(false);
    expect(await screen.findByText("Completa il tuo accesso")).toBeInTheDocument();
    // canBook vale false anche prima di /api/me: si aspetta che profilo e cronologia siano arrivati.
    const calls = () => vi.mocked(fetch).mock.calls.map(([u]) => String(u));
    await waitFor(() => expect(calls().some((u) => u.endsWith("/api/me")) && calls().some((u) => u.includes("/api/chat/history"))).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.getByText("Completa il tuo accesso")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
  });

  test("mentre la cronologia si carica lo stato vuoto non compare", async () => {
    renderHome(true, (url) => (url.includes("/api/chat/history") ? new Promise<Response>(() => {}) : undefined));
    expect(await screen.findByRole("navigation", { name: "Modalità di prenotazione" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
  });

  test("mentre la cronologia si carica non compaiono nemmeno le schede sotto lo stato vuoto (niente salti)", async () => {
    let release: (r: Response) => void = () => {};
    renderHome(false, (url) => (url.includes("/api/chat/history") ? new Promise<Response>((r) => (release = r)) : undefined));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).endsWith("/api/me"))).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText("Completa il tuo accesso")).toBeNull();
    await act(async () => release(new Response(JSON.stringify({ messages: [], nextBefore: null }), { status: 200 })));
    expect(await screen.findByText("Completa il tuo accesso")).toBeInTheDocument();
  });

  test("con canBook lo stato vuoto aspetta anche la ricerca attiva; intanto c'è l'h1 nascosto", async () => {
    renderHome(true, (url) => (url.includes("/searches/active") ? new Promise<Response>(() => {}) : undefined));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("/searches/active"))).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([`Chat con ${testConfig().brand.agentName}`]);
  });

  test("chat piena: i messaggi aspettano la ricerca attiva, così la scheda fissata non li spinge giù", async () => {
    const message = { id: "00000000-0000-4000-8000-0000000000cc", role: "user", text: "Ciao a tutti", widgets: [], createdAt: "2026-01-01T10:00:00.000Z" };
    let release: (r: Response) => void = () => {};
    renderHome(true, (url) => {
      if (url.includes("/api/chat/history")) return new Response(JSON.stringify({ messages: [message], nextBefore: null }), { status: 200 });
      if (url.includes("/searches/active")) return new Promise<Response>((r) => (release = r));
      return undefined;
    });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("/searches/active"))).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText("Ciao a tutti")).toBeNull();
    await act(async () => release(new Response(JSON.stringify({ search: null }), { status: 200 })));
    await waitFor(() => expect(screen.getByText("Ciao a tutti")).toBeVisible());
  });

  test("l'illustrazione è decorativa (alt vuoto)", async () => {
    const { container } = renderHome(true);
    await screen.findByRole("heading", { name: title });
    expect(container.querySelector('img[alt=""]')).not.toBeNull();
  });

  test("il segnaposto del composer è «Scrivi a <agente>…»", async () => {
    renderHome(true);
    expect(await screen.findByPlaceholderText(`Scrivi a ${testConfig().brand.agentName}…`)).toBeInTheDocument();
  });
});

describe("PlayerHome: ricerca attiva (#125)", () => {
  const search = {
    id: "00000000-0000-4000-8000-00000000000a",
    status: "SEARCHING",
    mode: "manual",
    startAt: "2026-10-30T19:00:00.000Z",
    endAt: "2026-10-30T20:30:00.000Z",
    createdAt: "2026-10-29T10:00:00.000Z",
    effectiveFirstChoiceStructureId: null,
    snapshot: {},
    exhausted: false,
    bookingId: null,
    options: [],
  };

  test("al posto del pulsante «Ricerca in corso» c'è la scheda fissata, chiusa", async () => {
    renderHome(true, (url) => (url.includes("/searches/active") ? new Response(JSON.stringify({ search }), { status: 200 }) : undefined));
    const region = await screen.findByRole("region", { name: "Stato della prenotazione" });
    expect(within(region).getByRole("button", { expanded: false })).toBeInTheDocument();
    expect(within(region).getByText("Verifica in corso")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Ricerca in corso" })).toBeNull();
    expect(screen.queryByText("Ricerca in corso")).toBeNull();
  });

  test("senza ricerca attiva non c'è nulla in cima", async () => {
    renderHome(true);
    await screen.findByRole("heading", { name: "Che partita organizziamo?" });
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
  });
});

describe("PlayerHome: scheda «Completa il tuo accesso» in chat", () => {
  const accessMessage = {
    id: "00000000-0000-4000-8000-0000000000a1",
    role: "assistant",
    text: "Prima completa le verifiche.",
    createdAt: "2026-11-24T10:00:00.000Z",
    widgets: [
      { type: "result_card", state: "pending", title: "Completa il tuo accesso", subtitle: "Da verificare: email", refs: { access: true } },
      { type: "actions", access: true, actions: [{ id: "00000000-0000-4000-8000-0000000000b1", label: "Completa le verifiche", variant: "primary", action: { type: "navigate", target: "/account/verifiche" } }] },
    ],
  };
  const withHistory = (url: string) => (url.includes("/api/chat/history") ? new Response(JSON.stringify({ messages: [accessMessage], nextBefore: null }), { status: 200 }) : undefined);

  test("senza canBook e con la scheda già in chat, l'intro non la ripete", async () => {
    renderHome(false, withHistory);
    expect(await screen.findByText("Prima completa le verifiche.")).toBeInTheDocument();
    expect(screen.getAllByText("Completa il tuo accesso")).toHaveLength(1);
  });

  test("con canBook la scheda in chat sparisce (e il suo pulsante), il testo del messaggio resta", async () => {
    renderHome(true, withHistory);
    expect(await screen.findByText("Prima completa le verifiche.")).toBeInTheDocument();
    expect(screen.queryByText("Completa il tuo accesso")).toBeNull();
    expect(screen.queryByText("Completa le verifiche")).toBeNull();
  });

  test("senza canBook e senza scheda in chat, l'intro la mostra anche con messaggi presenti", async () => {
    renderHome(false, (url) => (url.includes("/api/chat/history") ? new Response(JSON.stringify({ messages: [{ id: "00000000-0000-4000-8000-0000000000a2", role: "assistant", text: "Ciao", createdAt: "2026-11-24T10:00:00.000Z", widgets: [] }], nextBefore: null }), { status: 200 }) : undefined));
    expect(await screen.findByText("Ciao")).toBeInTheDocument();
    expect(screen.getAllByText("Completa il tuo accesso")).toHaveLength(1);
  });
});
