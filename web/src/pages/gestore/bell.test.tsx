import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { SHELL_QUERY } from "../../lib/useMediaQuery";
import { testConfig } from "../../test/helpers";
import { stubPopover } from "../../test/infoTip";
import { stubQueries } from "../../test/media";
import { Bell } from "./Bell";
import { GestoreNotifications } from "./Notifications";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const check = { id: uuid(5), status: "CHECKING", structureId: uuid(2), structureName: "Circolo", fieldId: uuid(3), fieldName: "Campo 1", footballType: 5, candidates: [], yesAt: null, startAt: "2026-11-12T19:00:00.000Z", endAt: "2026-11-12T20:30:00.000Z", requestedAt: "2026-11-01T10:00:00.000Z", answer: null };
const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-12T17:00:00.000Z", endAt: "2026-11-12T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [], timeline: [] };

const moves: { items: unknown[] } = { items: [] };
const fetchCalls = vi.fn();
function stubFetch() {
  fetchCalls.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchCalls(url);
      if (url.includes("/api/gestore/checks")) return new Response(JSON.stringify({ checks: [check], total: 1 }), { status: 200 });
      if (url.includes("/api/gestore/move-requests")) return new Response(JSON.stringify({ moveRequests: moves.items, total: moves.items.length }), { status: 200 });
      if (url.includes("/api/gestore/bookings")) return new Response(JSON.stringify({ bookings: [booking] }), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
}
const fetched = (path: string) => fetchCalls.mock.calls.filter(([u]) => String(u).includes(path)).length;

const Where = () => {
  const l = useLocation();
  return <output data-testid="where">{`${l.pathname}${l.search}`}</output>;
};
const Go = () => {
  const navigate = useNavigate();
  return <button onClick={() => navigate("/gestore/altrove")}>vai</button>;
};

let setQuery: (q: string, value: boolean) => void = () => {};
let restorePopover: (() => void) | null = null;

function renderBell(opts: { popover?: boolean; desktop?: boolean } = {}) {
  setQuery = stubQueries({ [SHELL_QUERY]: opts.desktop ?? true });
  if (opts.popover !== false) restorePopover = stubPopover();
  stubFetch();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={["/gestore/calendario"]}>
            <Where />
            <Go />
            <Routes>
              <Route path="*" element={<Bell />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-11T12:00:00.000Z") }));
afterEach(() => {
  cleanup();
  restorePopover?.();
  restorePopover = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const panel = () => document.querySelector<HTMLElement>("[popover]")!;
const isOpen = () => panel().matches(":popover-open");
/** jsdom nasconde `[popover]` finché non lo riconosce aperto: nel pannello i ruoli si cercano con `hidden: true`. */
const bell = () => screen.findByRole("button", { name: /^Notifiche/ });

describe("campanella del gestore: menu da 1024px", () => {
  test("pulsante con aria-expanded e aria-controls; si apre e si chiude con il pulsante", async () => {
    renderBell();
    const button = await bell();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveAttribute("aria-controls", panel().id);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(button);
    expect(isOpen()).toBe(true);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(within(panel()).getByRole("heading", { level: 2, name: "Notifiche", hidden: true })).toBeInTheDocument();
    expect(await within(panel()).findByRole("heading", { level: 3, name: "Verifiche disponibilità", hidden: true })).toBeInTheDocument();
    expect(within(panel()).getByRole("link", { name: /Circolo · Campo 1/, hidden: true })).toHaveAttribute("href", `/gestore/calendario?verifica=${check.id}`);
    expect(await within(panel()).findByRole("link", { name: /Circolo · Campo 2/, hidden: true })).toHaveAttribute("href", `/gestore/calendario?prenotazione=${booking.id}`);
    fireEvent.click(button);
    expect(isOpen()).toBe(false);
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  test("le query dell'elenco non partono finché il menu è chiuso", async () => {
    renderBell();
    await bell();
    await waitFor(() => expect(fetched("/api/gestore/checks")).toBe(1));
    expect(fetched("/api/gestore/bookings")).toBe(0);
    fireEvent.click(await bell());
    await waitFor(() => expect(fetched("/api/gestore/bookings")).toBe(1));
  });

  test("Esc chiude e il focus torna al campanella", async () => {
    renderBell();
    const button = await bell();
    fireEvent.click(button);
    const link = await within(panel()).findByRole("link", { name: /Circolo · Campo 1/, hidden: true });
    link.focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(isOpen()).toBe(false);
    expect(button).toHaveFocus();
  });

  test("un clic sul campanella già aperto da un clic fuori non lo riapre", async () => {
    renderBell();
    const button = await bell();
    fireEvent.click(button);
    // il browser chiude il popover al pointerdown fuori, prima del click
    fireEvent.pointerDown(button);
    act(() => panel().hidePopover());
    fireEvent.click(button, { detail: 1 });
    expect(isOpen()).toBe(false);
  });

  test("un pointerdown rimasto senza clic non pesa su un clic da tastiera", async () => {
    renderBell();
    const button = await bell();
    // pointerdown con il menu aperto, poi il puntatore se ne va: nessun click
    fireEvent.click(button);
    fireEvent.pointerDown(button);
    act(() => panel().hidePopover());
    // più tardi Invio sul pulsante (detail 0): conta lo stato attuale, cioè chiuso, quindi apre
    fireEvent.click(button, { detail: 0 });
    expect(isOpen()).toBe(true);
  });

  test("un clic su una riga chiude il menu", async () => {
    renderBell();
    fireEvent.click(await bell());
    // la riga porta all'indirizzo in cui già siamo: il cambio di pagina non può aver chiuso il menu
    const link = await within(panel()).findByRole("link", { name: /Circolo · Campo 1/, hidden: true });
    fireEvent.click(link);
    fireEvent.click(await bell());
    fireEvent.click(await within(panel()).findByRole("link", { name: /Circolo · Campo 1/, hidden: true }));
    expect(isOpen()).toBe(false);
    expect(screen.getByTestId("where")).toHaveTextContent(`/gestore/calendario?verifica=${check.id}`);
  });

  test("il cambio di pagina, il resize e un dialog che si apre chiudono il menu", async () => {
    renderBell();
    fireEvent.click(await bell());
    expect(isOpen()).toBe(true);
    fireEvent.click(screen.getByText("vai"));
    await waitFor(() => expect(isOpen()).toBe(false));
    fireEvent.click(await bell());
    expect(isOpen()).toBe(true);
    fireEvent(window, new Event("resize"));
    expect(isOpen()).toBe(false);
    fireEvent.click(await bell());
    expect(isOpen()).toBe(true);
    const dialog = document.createElement("dialog");
    act(() => {
      document.body.appendChild(dialog);
      dialog.setAttribute("open", "");
    });
    try {
      await waitFor(() => expect(isOpen()).toBe(false));
    } finally {
      dialog.remove();
    }
  });

  test("il numero somma verifiche e richieste di spostamento; il pannello elenca la sezione «Richieste di spostamento»", async () => {
    moves.items = [{ id: uuid(40), bookingId: uuid(41), code: "CC-4", playerName: "Marco Rossi", structureId: uuid(2), structureName: "Circolo", fieldId: uuid(3), fieldName: "Campo 3", toFieldId: uuid(3), toFieldName: "Campo 3", fromStartAt: "2026-11-12T17:00:00.000Z", fromEndAt: "2026-11-12T18:30:00.000Z", toStartAt: "2026-11-12T19:00:00.000Z", toEndAt: "2026-11-12T20:30:00.000Z", priceCents: 6000, toPriceCents: 6000, note: null, expiresAt: "2026-11-14T12:00:00.000Z" }];
    try {
      renderBell();
      const button = await screen.findByRole("button", { name: "Notifiche, 1 verifica e 1 richiesta di spostamento in attesa" });
      expect(screen.getByTestId("bell-count")).toHaveTextContent("2");
      fireEvent.click(button);
      expect(await within(panel()).findByRole("link", { name: /Circolo · Campo 3/, hidden: true })).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(41)}`);
    } finally {
      moves.items = [];
    }
  });

  test("sotto 1024px è un link alla pagina, senza pannello", async () => {
    renderBell();
    fireEvent.click(await bell());
    act(() => setQuery(SHELL_QUERY, false));
    const link = await screen.findByRole("link", { name: "Notifiche, 1 verifica in attesa" });
    expect(link).toHaveAttribute("href", "/gestore/notifiche");
    expect(document.querySelector("[popover]")).toBeNull();
  });

  test("senza Popover API è un link a ogni larghezza", async () => {
    renderBell({ popover: false });
    expect(await screen.findByRole("link", { name: "Notifiche, 1 verifica in attesa" })).toHaveAttribute("href", "/gestore/notifiche");
    expect(document.querySelector("[popover]")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Notifiche/ })).toBeNull();
  });

  test("allo smontaggio non restano ascoltatori", async () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const addWin = vi.spyOn(window, "addEventListener");
    const removeWin = vi.spyOn(window, "removeEventListener");
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const view = renderBell();
    fireEvent.click(await bell());
    const keydowns = add.mock.calls.filter(([t]) => t === "keydown").length;
    const resizes = addWin.mock.calls.filter(([t]) => t === "resize").length;
    expect(keydowns).toBeGreaterThan(0);
    expect(resizes).toBeGreaterThan(0);
    const before = disconnect.mock.calls.length;
    view.unmount();
    expect(remove.mock.calls.filter(([t]) => t === "keydown").length).toBe(keydowns);
    expect(removeWin.mock.calls.filter(([t]) => t === "resize").length).toBe(resizes);
    expect(disconnect.mock.calls.length).toBeGreaterThan(before);
  });
});

describe("pagina Notifiche e menu", () => {
  test("gli id dei titoli sono unici quando elenco della pagina e del menu coesistono", async () => {
    const { NotificationsList } = await import("./NotificationsList");
    renderBell();
    // l'elenco della pagina si monta prima di aprire il menu
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaticConfigProvider config={testConfig()}>
          <MemoryRouter>
            <NotificationsList />
          </MemoryRouter>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { level: 2, name: "Verifiche disponibilità" });
    fireEvent.click(await bell());
    const sections = () => [...document.querySelectorAll("section[aria-labelledby]")].map((x) => x.getAttribute("aria-labelledby")!);
    await waitFor(() => expect(sections()).toHaveLength(4));
    const ids = sections();
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(document.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
  });

  function renderPage(opts: { popover: boolean }) {
    setQuery = stubQueries({ [SHELL_QUERY]: true });
    if (opts.popover) restorePopover = stubPopover();
    stubFetch();
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter initialEntries={["/gestore/notifiche"]}>
              <Where />
              <Routes>
                <Route path="/gestore/notifiche" element={<GestoreNotifications />} />
                <Route path="/gestore/calendario" element={<p>PAGINA CALENDARIO</p>} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
  }

  test("con il menu disponibile porta al Calendario", async () => {
    renderPage({ popover: true });
    expect(await screen.findByText("PAGINA CALENDARIO")).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/gestore/calendario");
  });

  test("senza Popover API resta la pagina, con h1 e i due titoli h2", async () => {
    renderPage({ popover: false });
    expect(await screen.findByRole("heading", { level: 1, name: "Notifiche" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Verifiche disponibilità" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/gestore/notifiche");
  });

  test("sotto 1024px resta la pagina anche con la Popover API", async () => {
    setQuery = stubQueries({ [SHELL_QUERY]: false });
    restorePopover = stubPopover();
    stubFetch();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter initialEntries={["/gestore/notifiche"]}>
              <Routes>
                <Route path="/gestore/notifiche" element={<GestoreNotifications />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Notifiche" })).toBeInTheDocument();
  });
});
