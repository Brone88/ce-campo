import { type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { SearchDetail } from "../../pages/player/SearchDetail";
import { StructureCalendar } from "../../pages/player/StructureCalendar";
import { testConfig } from "../../test/helpers";
import { ChatView } from "./ChatView";
import { clearCalendarHandoff } from "./calendarPractice";
import { PinnedProvider, usePinnedOpen } from "./pinned";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const future = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

const me = { user: { id: uuid(1), name: "Luca Rossi", email: "l@example.it", role: "player", phone: null }, verification: { email: true, phone: true, identity: true, identityMethod: null }, missing: [], canBook: true, primaryChannel: "pwa", authMethods: [], tutorialHidden: true, structures: [] };
const option = (over: object = {}) => ({ optionId: uuid(30), fieldId: uuid(21), fieldName: "Campo 5", fieldCount: 2, fieldIds: [uuid(21), uuid(22)], structureId: uuid(40), structureName: "Sporting Club", footballType: 7, startAt: future(24), endAt: future(25), rank: 1, state: "available", priceCents: 10000, priceMinCents: 8000, priceMaxCents: 10000, photoUrl: null, progress: null, outcome: null, closedReason: null, alternativeTo: null, ...over });
const search = (over: object = {}) => ({ id: uuid(10), status: "OPTIONS_AVAILABLE", mode: "manual", startAt: future(24), endAt: future(25), createdAt: "2026-12-10T10:00:00.000Z", effectiveFirstChoiceStructureId: uuid(40), snapshot: {}, exhausted: false, bookingId: null, options: [option()], ...over });
const booking = (over: object = {}) => ({
  id: uuid(50), code: "CC-1", status: "BOOKED", origin: "cecampo", startAt: future(48), endAt: future(49), priceCents: 10000, structureId: uuid(41), structureName: "Olimpia",
  structureAddress: { street: "Via Roma", streetNumber: "1", postalCode: "00100", city: "Roma", province: "RM", entranceNotes: null }, fieldId: uuid(21), fieldName: "Campo 1", searchId: uuid(11), cancellationFreeWindowMinutes: null, conflict: null, cancelledAfterConflict: false,
  cancellation: null, notes: [], createdAt: "2026-12-09T09:00:00.000Z", ...over,
});
const bookingMessage = () => ({
  id: uuid(90), role: "assistant", text: null, createdAt: "2026-12-11T10:00:00.000Z",
  widgets: [{ type: "result_card", state: "booked", title: "Olimpia · Campo 1", subtitle: "x", refs: { bookingId: uuid(50), structureId: uuid(41) }, endsAt: "2099-01-01T10:00:00.000Z" }],
});

interface World {
  messages: unknown[];
  active: unknown;
  searches: Record<string, unknown>;
  bookings: unknown[];
  accept?: (init: RequestInit) => Response | object;
}
let world: World;
let fetchFn: ReturnType<typeof vi.fn>;
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const calls = (match: string) => fetchFn.mock.calls.filter(([u]) => String(u).includes(match));

beforeEach(() => {
  world = { messages: [], active: null, searches: {}, bookings: [] };
  fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input), "http://x");
    const method = init?.method ?? "GET";
    const p = u.pathname;
    if (p === "/api/me") return json(200, me);
    if (p === "/api/me/prefs") return json(500, { error: "x" });
    if (p === "/api/chat/history") return json(200, { messages: world.messages, nextBefore: null });
    if (p === "/api/searches/active") return json(200, { search: world.active });
    if (p === "/api/bookings") return json(200, { bookings: world.bookings });
    if (p === "/api/notices") return json(200, { notices: {} });
    if (p === "/api/player/structures") return json(200, { structures: [] });
    if (method === "POST" && p.endsWith("/accept")) {
      const out = world.accept?.(init!) ?? { status: "booked", bookingId: uuid(50), code: "CC-1", duplicate: false };
      return out instanceof Response ? out : json(200, out);
    }
    if (method === "POST" && (p.endsWith("/decline") || p.endsWith("/cancel"))) return json(200, { ok: true });
    const m = /^\/api\/searches\/([^/]+)$/.exec(p);
    if (m && world.searches[m[1]!]) return json(200, { search: world.searches[m[1]!] });
    return json(404, { error: "not_found" });
  });
  vi.stubGlobal("fetch", fetchFn);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function Where() {
  const l = useLocation();
  const { openGroup } = usePinnedOpen();
  return <output data-testid="where" data-open={openGroup ?? ""}>{l.pathname}</output>;
}

function Tabs() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate("/prenota/calendario")}>vai al calendario</button>
      <button type="button" onClick={() => navigate("/prenota")}>vai alla chat</button>
      <Outlet />
    </>
  );
}

function renderAt(path: string, routes: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return Object.assign(
    render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter initialEntries={[path]}>
              <PinnedProvider>
                <Where />
                <Routes>{routes}</Routes>
              </PinnedProvider>
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    ),
    { qc },
  );
}

const tabRoutes = (
  <Route element={<Tabs />}>
    <Route path="/prenota" element={<ChatView />} />
    <Route path="/prenota/calendario" element={<StructureCalendar />} />
  </Route>
);
const bars = () => screen.findAllByRole("region", { name: "Stato della prenotazione" });
const barButton = (region: HTMLElement) => within(region).getAllByRole("button")[0]!;

describe("Barre fissate sopra i tab (#129)", () => {
  test("due pratiche: la ricerca viva sopra, la prenotazione sotto; fisarmonica; Esc chiude", async () => {
    world.messages = [bookingMessage()];
    world.active = search();
    world.searches[uuid(10)] = search();
    world.bookings = [booking()];
    renderAt("/prenota", tabRoutes);
    await waitFor(async () => expect(await bars()).toHaveLength(2));
    const [first, second] = await bars();
    expect(within(first!).getByText("Disponibile, non riservato")).toBeInTheDocument();
    expect(within(second!).getByText("Prenotato")).toBeInTheDocument();
    expect(first!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "false");
    expect(second!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(barButton(first!));
    expect(first!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(barButton(second!));
    expect(first!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "false");
    expect(second!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "true");
    // la prenotazione resta un collegamento al suo dettaglio
    expect(within(second!).getByRole("link", { name: /Visualizza prenotazione/ })).toHaveAttribute("href", `/storico/${uuid(50)}`);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(second!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "false"));
  });

  test("l'avviso del piano sta sopra le barre fissate, fuori da main, con il riempimento d'avviso sul contenitore", async () => {
    world.messages = [bookingMessage()];
    world.bookings = [booking()];
    renderAt("/prenota", <Route path="/prenota" element={<ChatView notice={<p>Pagamento non riuscito</p>} noticeState="alert" />} />);
    const [bar] = await bars();
    const notice = screen.getByText("Pagamento non riuscito");
    expect(screen.getByRole("main")).not.toContainElement(notice);
    expect(notice.parentElement).toHaveAttribute("data-state", "alert");
    expect(notice.compareDocumentPosition(bar!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("la barra aperta resta aperta passando da Chat a Calendario e ritorno", async () => {
    world.messages = [bookingMessage()];
    world.active = search();
    world.searches[uuid(10)] = search();
    world.bookings = [booking()];
    renderAt("/prenota", tabRoutes);
    const [first] = await bars();
    fireEvent.click(barButton(first!));
    fireEvent.click(screen.getByRole("button", { name: "vai al calendario" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/prenota/calendario"));
    const onCalendar = await bars();
    expect(onCalendar).toHaveLength(2);
    expect(onCalendar[0]!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "true");
    expect(onCalendar[1]!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "vai alla chat" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/prenota"));
    expect((await bars())[0]!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "true");
  });

  test("dal Calendario: la ricerca ricordata è fissata finché è viva", async () => {
    localStorage.setItem(`cecampo.calendarPractice.${uuid(1)}`, JSON.stringify({ searchId: uuid(10), createdAt: "2026-12-10T10:00:00.000Z" }));
    world.searches[uuid(10)] = search({ status: "SEARCHING", options: [option({ state: "pending", optionId: null })] });
    renderAt("/prenota/calendario", tabRoutes);
    const [bar] = await bars();
    expect(within(bar!).getByText("Verifica in corso")).toBeInTheDocument();
    expect(bar!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "false");
  });

  test("dal Calendario: la ricerca finita in una prenotazione non resta fissata dal Calendario (la fissa la chat) e il ricordo si toglie", async () => {
    localStorage.setItem(`cecampo.calendarPractice.${uuid(1)}`, JSON.stringify({ searchId: uuid(10), createdAt: "2026-12-10T10:00:00.000Z" }));
    world.searches[uuid(10)] = search({ status: "COMPLETED", bookingId: uuid(50), options: [option({ state: "booked" })] });
    world.bookings = [booking({ searchId: uuid(10), structureName: "Sporting Club" })];
    renderAt("/prenota/calendario", tabRoutes);
    await waitFor(() => expect(localStorage.getItem(`cecampo.calendarPractice.${uuid(1)}`)).toBeNull());
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
  });

  test("dal Calendario: la ricerca vista viva che diventa prenotazione aggiorna la stessa barra, aperta resta aperta; «Nuova chat» la toglie", async () => {
    localStorage.setItem(`cecampo.calendarPractice.${uuid(1)}`, JSON.stringify({ searchId: uuid(10), createdAt: "2026-12-10T10:00:00.000Z" }));
    world.searches[uuid(10)] = search({ status: "SEARCHING", options: [option({ state: "pending", optionId: null })] });
    const { qc } = renderAt("/prenota/calendario", tabRoutes);
    const [bar] = await bars();
    expect(within(bar!).getByText("Verifica in corso")).toBeInTheDocument();
    fireEvent.click(barButton(bar!));
    world.searches[uuid(10)] = search({ status: "COMPLETED", bookingId: uuid(50), options: [option({ state: "booked" })] });
    world.bookings = [booking({ searchId: uuid(10), structureName: "Sporting Club" })];
    await qc.invalidateQueries({ queryKey: ["search"] });
    await qc.invalidateQueries({ queryKey: ["bookings"] });
    // la stessa barra (stesso nodo), aggiornata alla prenotazione e ancora aperta
    await waitFor(() => expect(within(bar!).getAllByText(/Sporting Club · Campo 1/).length).toBeGreaterThan(0));
    expect(bar!.isConnected).toBe(true);
    expect(bar!.querySelector("button[aria-expanded]")).toHaveAttribute("data-state", "booked");
    expect(bar!.querySelector("button[aria-expanded]")).toHaveAttribute("aria-expanded", "true");
    // «Nuova chat» (o una pagina ricaricata): la prenotazione la fissa solo la chat, qui vuota
    act(() => clearCalendarHandoff());
    await waitFor(() => expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull());
    expect(localStorage.getItem(`cecampo.calendarPractice.${uuid(1)}`)).toBeNull();
  });

  test("dal Calendario: ricerca chiusa senza prenotazione, o prenotazione annullata: nessuna barra e il ricordo si toglie", async () => {
    localStorage.setItem(`cecampo.calendarPractice.${uuid(1)}`, JSON.stringify({ searchId: uuid(10), createdAt: "2026-12-10T10:00:00.000Z" }));
    world.searches[uuid(10)] = search({ status: "NO_AVAILABILITY", options: [option({ state: "unavailable", optionId: null })] });
    renderAt("/prenota/calendario", tabRoutes);
    await waitFor(() => expect(localStorage.getItem(`cecampo.calendarPractice.${uuid(1)}`)).toBeNull());
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
  });
});

describe("Pannello della ricerca (#129)", () => {
  const open = async () => {
    world.active = search();
    world.searches[uuid(10)] = search();
    const r = renderAt("/prenota", tabRoutes);
    const [bar] = await bars();
    fireEvent.click(barButton(bar!));
    return { ...r, bar: bar! };
  };

  test("«Sì, prenota» manda una Idempotency-Key e la riusa se il tentativo si ripete; a buon fine dice «Ci vediamo in campo!»", async () => {
    const keys: string[] = [];
    let fail = true;
    world.accept = (init) => {
      keys.push((init.headers as Record<string, string>)["Idempotency-Key"]!);
      if (fail) {
        fail = false;
        return json(500, { error: "x" });
      }
      return { status: "booked", bookingId: uuid(50), code: "CC-1", duplicate: false };
    };
    const { bar } = await open();
    fireEvent.click(within(bar).getByRole("button", { name: "Sì, prenota" }));
    await waitFor(() => expect(keys).toHaveLength(1));
    fireEvent.click(await within(bar).findByRole("button", { name: "Sì, prenota" }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(await screen.findByText("Ci vediamo in campo!")).toBeInTheDocument();
  });

  test("campo non più disponibile: toast e nessun'altra scelta", async () => {
    world.accept = () => json(409, { error: "not_available" });
    const { bar } = await open();
    fireEvent.click(within(bar).getByRole("button", { name: "Sì, prenota" }));
    expect(await screen.findByText("Il campo non è più disponibile.")).toBeInTheDocument();
  });

  test("«No, continua» rifiuta l'opzione", async () => {
    const { bar } = await open();
    fireEvent.click(within(bar).getByRole("button", { name: "No, continua" }));
    await waitFor(() => expect(calls(`/options/${uuid(30)}/decline`)).toHaveLength(1));
  });

  test("«Interrompi la ricerca»: dialog, conferma, cancella e resta dov'è con il toast", async () => {
    const { bar } = await open();
    fireEvent.click(within(bar).getByRole("button", { name: "Interrompi la ricerca" }));
    const dialog = await screen.findByRole("dialog", { name: "Vuoi interrompere la ricerca?" });
    expect(within(dialog).getByText("Smetto di chiedere alla struttura. Questa ricerca non potrà più generare prenotazioni.")).toBeInTheDocument();
    // «Mantieni» chiude solo il dialog
    fireEvent.click(within(dialog).getByRole("button", { name: "Mantieni la ricerca attuale" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("/cancel")).toHaveLength(0);
    fireEvent.click(within(bar).getByRole("button", { name: "Interrompi la ricerca" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Interrompi la ricerca" }));
    await waitFor(() => expect(calls(`/api/searches/${uuid(10)}/cancel`)).toHaveLength(1));
    expect(await screen.findByText("Ricerca interrotta")).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/prenota");
  });

  test("la ricerca vista viva che si chiude senza disponibilità: la barra se ne va e un toast lo dice", async () => {
    const { qc } = await open();
    // la ricerca è già osservata (viva) quando cambia
    await waitFor(() => expect(qc.getQueryData(["search", uuid(10)])).toBeTruthy());
    world.active = null;
    world.searches[uuid(10)] = search({ status: "NO_AVAILABILITY", options: [option({ state: "unavailable", optionId: null })] });
    await qc.invalidateQueries({ queryKey: ["search"] });
    expect(await screen.findByText("Nessuna disponibilità")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull());
  });
});

describe("Dettaglio della ricerca /prenota/ricerca/:id (#129)", () => {
  const routes = (
    <>
      <Route path="/prenota/ricerca/:id" element={<SearchDetail />} />
      <Route path="*" element={<p>altrove</p>} />
    </>
  );

  test("ricerca in verifica: titolo, scheda, ritorno alle partite e «Interrompi la ricerca» che la chiude restando sulla pagina", async () => {
    world.searches[uuid(10)] = search({ status: "SEARCHING", options: [option({ state: "pending", optionId: null })] });
    renderAt(`/prenota/ricerca/${uuid(10)}`, routes);
    expect(await screen.findByRole("heading", { name: "Sto verificando…" })).toBeInTheDocument();
    expect(screen.getByText("Sporting Club")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torna alle tue partite" })).toHaveAttribute("href", "/storico");
    fireEvent.click(screen.getByRole("button", { name: "Interrompi la ricerca" }));
    const dialog = await screen.findByRole("dialog", { name: "Vuoi interrompere la ricerca?" });
    world.searches[uuid(10)] = search({ status: "CANCELLED", options: [option({ state: "unavailable", optionId: null })] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Interrompi la ricerca" }));
    await waitFor(() => expect(calls(`/api/searches/${uuid(10)}/cancel`)).toHaveLength(1));
    expect(await screen.findByRole("heading", { name: "Ricerca interrotta" })).toBeInTheDocument();
    expect(screen.getByText("Questa ricerca non può più generare prenotazioni.")).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent(`/prenota/ricerca/${uuid(10)}`);
  });

  test("opzione disponibile: «Sì, prenota» e «No, continua» sulla pagina", async () => {
    world.searches[uuid(10)] = search();
    renderAt(`/prenota/ricerca/${uuid(10)}`, routes);
    expect(await screen.findByRole("heading", { name: "Un’alternativa è libera" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "No, continua" }));
    await waitFor(() => expect(calls(`/options/${uuid(30)}/decline`)).toHaveLength(1));
  });

  test("ricerca finita in una prenotazione: il dettaglio della prenotazione", async () => {
    world.searches[uuid(10)] = search({ status: "COMPLETED", bookingId: uuid(50), options: [option({ state: "booked" })] });
    renderAt(`/prenota/ricerca/${uuid(10)}`, routes);
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(`/storico/${uuid(50)}`));
  });

  test("ricerca chiusa senza disponibilità: lo stato, nessuna azione", async () => {
    world.searches[uuid(10)] = search({ status: "NO_AVAILABILITY", options: [option({ state: "unavailable", optionId: null })] });
    renderAt(`/prenota/ricerca/${uuid(10)}`, routes);
    expect(await screen.findByRole("heading", { name: "Nessuna disponibilità" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Interrompi la ricerca" })).toBeNull();
  });

  test("nella barra aperta la scheda in verifica porta al dettaglio della ricerca", async () => {
    world.active = search({ status: "SEARCHING", options: [option({ state: "pending", optionId: null })] });
    world.searches[uuid(10)] = world.active;
    renderAt("/prenota", tabRoutes);
    const [bar] = await bars();
    fireEvent.click(barButton(bar!));
    expect(await within(bar!).findByRole("link", { name: /Apri il dettaglio della richiesta/ })).toHaveAttribute("href", `/prenota/ricerca/${uuid(10)}`);
  });
});
