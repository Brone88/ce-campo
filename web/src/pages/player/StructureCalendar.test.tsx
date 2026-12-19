import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { clearDraft, hasResume, loadDraft, saveDraft } from "../../core/draft";
import { routes } from "../../routes";
import { testConfig } from "../../test/helpers";
import { StructureCalendar } from "./StructureCalendar";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S1 = uuid(40);
const S2 = uuid(41);
const S3 = uuid(42);

/** Mercoledì 9 gennaio 2030, 11:00 a Roma: la settimana corrente parte lunedì 7. */
const NOW = "2030-01-09T10:00:00.000Z";

const me = {
  user: { id: uuid(1), name: "Luca Rossi", email: "l@example.it", role: "player", phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "pwa",
  authMethods: [], tutorialHidden: true,
  structures: [],
};

const WED_BUSY = "2030-01-09T17:00:00.000Z"; // 18:00
const WED_OPEN = "2030-01-09T19:00:00.000Z"; // 20:00
const WED_ASK = "2030-01-09T19:30:00.000Z"; // 20:30
const FRI_OPEN = "2030-01-11T19:00:00.000Z";

const calendar = (week: string, starts: Array<{ startAt: string; state: string }>) => ({ visible: true, timezone: "Europe/Rome", week, openingTime: "09:00", closingTime: "23:00", starts });
const weekOne = calendar("2030-01-07", [
  { startAt: WED_BUSY, state: "unavailable" },
  { startAt: WED_OPEN, state: "available" },
  { startAt: WED_ASK, state: "unavailable" },
  { startAt: FRI_OPEN, state: "available" },
]);

const searchView = {
  id: uuid(10),
  status: "SEARCHING",
  mode: "auto",
  startAt: WED_OPEN,
  endAt: "2030-01-09T20:30:00.000Z",
  createdAt: NOW,
  effectiveFirstChoiceStructureId: S1,
  snapshot: {},
  exhausted: false,
  bookingId: null,
  options: [],
};

type Handler = (url: string, init?: RequestInit) => Response | object | undefined;
let handler: Handler;
let fetchFn: ReturnType<typeof vi.fn>;

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const structuresFor = (ft: string | null) => (ft === "7" ? { structures: [{ id: S3, name: "Arena", calendarVisible: true }] } : { structures: [{ id: S1, name: "Sporting Club", calendarVisible: true }, { id: S2, name: "Olimpia", calendarVisible: true }] });

function calls(match: string) {
  return fetchFn.mock.calls.filter(([u]) => String(u).includes(match));
}

function Where() {
  const l = useLocation();
  return <p data-testid="where" data-state={JSON.stringify(l.state ?? null)}>{l.pathname}</p>;
}

function renderPage(opts: { state?: unknown; client?: QueryClient; vapid?: string } = {}) {
  const qc = opts.client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig(opts.vapid ? { vapidPublicKey: opts.vapid } : {})}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: "/prenota/calendario", state: opts.state }]}>
            <Routes>
              <Route path="/prenota/calendario" element={<StructureCalendar />} />
              <Route path="*" element={<Where />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

const day = (c: HTMLElement, ymd: string) => c.querySelector<HTMLButtonElement>(`[data-day="${ymd}"]`)!;
const chip = (name: RegExp) => screen.findByRole("button", { name });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  handler = (url) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/api/me") return me;
    if (u.pathname === "/api/me/prefs") return json(500, { error: "x" });
    if (u.pathname === "/api/player/structures") return structuresFor(u.searchParams.get("footballType"));
    if (u.pathname.endsWith("/calendar")) return u.searchParams.get("week") ? calendar(u.searchParams.get("week")!, []) : weekOne;
    if (u.pathname === "/api/searches") return json(201, { search: searchView });
    if (u.pathname.includes("/searches/active")) return { search: null };
  };
  fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const out = handler(String(input), init);
    if (out instanceof Response) return out;
    if (out === undefined) return json(404, { error: "not_found" });
    return json(200, out);
  });
  vi.stubGlobal("fetch", fetchFn);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  clearDraft();
});

describe("Calendario del giocatore: selettori", () => {
  test("formato di partenza 5, prima struttura preselezionata, calendario della prima", async () => {
    renderPage();
    expect(await screen.findByLabelText("Struttura")).toHaveValue(S1);
    expect(screen.getByLabelText("Tipologia di campi")).toHaveValue("5");
    await chip(/20:00: disponibile/);
    // all'apertura si chiede la settimana del primo orario disponibile (D67)
    expect(calls("/calendar")[0]![0]).toContain(`/api/player/structures/${S1}/calendar?footballType=5&firstAvailable=true`);
  });

  test("il formato delle preferenze vale come partenza", async () => {
    const base = handler;
    handler = (url, init) => (url.includes("/api/me/prefs") ? { orderedStructureIds: [], excludedStructureIds: [], automaticBookingDefault: false, footballType: 7, radiusKm: 10, environment: null, maxPriceCents: null } : base(url, init));
    renderPage();
    expect(await screen.findByLabelText("Struttura")).toHaveValue(S3);
    expect(screen.getByLabelText("Tipologia di campi")).toHaveValue("7");
  });

  test("cambiare formato rilegge le strutture e riporta la prima", async () => {
    renderPage();
    const structure = await screen.findByLabelText("Struttura");
    fireEvent.change(structure, { target: { value: S2 } });
    await waitFor(() => expect(screen.getByLabelText("Struttura")).toHaveValue(S2));
    fireEvent.change(screen.getByLabelText("Tipologia di campi"), { target: { value: "7" } });
    await waitFor(() => expect(screen.getByLabelText("Struttura")).toHaveValue(S3));
    expect(calls("/api/player/structures?").some(([u]) => String(u).includes("footballType=7"))).toBe(true);
  });

  test("senza strutture del formato: solo l'avviso", async () => {
    handler = (url) => (url.includes("/api/player/structures") ? { structures: [] } : url.endsWith("/api/me") ? me : undefined);
    renderPage();
    expect(await screen.findByText("Nessuna struttura con campi di questa tipologia.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Struttura")).toBeNull();
  });

  test("calendario nascosto: solo il messaggio", async () => {
    handler = (url) => {
      if (url.endsWith("/api/me")) return me;
      if (url.includes("/api/player/structures") && !url.includes("/calendar")) return { structures: [{ id: S1, name: "Sporting Club", calendarVisible: false }] };
      return undefined;
    };
    const { container } = renderPage();
    expect(await screen.findByText("Sporting Club non ha reso pubblico il calendario.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Settimana successiva" })).toBeNull();
    expect(container.querySelector("[data-day]")).toBeNull();
  });

  test("da una struttura visibile a una nascosta: niente orari della prima, solo il messaggio", async () => {
    const base = handler;
    handler = (url, init) => {
      const u = new URL(url, "http://x");
      if (u.pathname === "/api/player/structures") return { structures: [{ id: S1, name: "Sporting Club", calendarVisible: true }, { id: S2, name: "Olimpia", calendarVisible: false }] };
      return base(url, init);
    };
    const { container } = renderPage();
    await chip(/20:00: disponibile/);
    fireEvent.change(screen.getByLabelText("Struttura"), { target: { value: S2 } });
    expect(await screen.findByText("Olimpia non ha reso pubblico il calendario.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /disponibile/ })).toBeNull();
    expect(container.querySelector("[data-day]")).toBeNull();
  });

  test("da una struttura all'altra non restano gli orari della prima", async () => {
    let release: (() => void) | undefined;
    const base = handler;
    handler = (url, init) => {
      if (url.includes(`/structures/${S2}/calendar`)) return undefined;
      return base(url, init);
    };
    fetchFn.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes(`/structures/${S2}/calendar`)) {
        await new Promise<void>((r) => (release = r));
        return json(200, calendar("2030-01-07", []));
      }
      const out = handler(String(input), init);
      if (out instanceof Response) return out;
      if (out === undefined) return json(404, { error: "not_found" });
      return json(200, out);
    });
    renderPage();
    await chip(/20:00: disponibile/);
    fireEvent.change(screen.getByLabelText("Struttura"), { target: { value: S2 } });
    await waitFor(() => expect(screen.queryByRole("button", { name: /20:00: disponibile/ })).toBeNull());
    release?.();
    expect(await screen.findByText("Nessun orario prenotabile in questa settimana.")).toBeInTheDocument();
  });

  test("il menu «Chat / Calendario» c'è con canBook", async () => {
    renderPage();
    expect(await screen.findByRole("link", { name: "Calendario" })).toHaveAttribute("href", "/prenota/calendario");
  });
});

describe("Calendario del giocatore: settimana e giorni", () => {
  test("«Settimana precedente» spenta nella settimana corrente; «successiva» chiede la settimana dopo", async () => {
    renderPage();
    const prev = await screen.findByRole("button", { name: "Settimana precedente" });
    await chip(/20:00: disponibile/);
    expect(prev).toBeDisabled();
    expect(screen.getByText("7 gennaio – 13 gennaio")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Settimana successiva" }));
    expect(await screen.findByText("14 gennaio – 20 gennaio")).toBeInTheDocument();
    expect(calls("/calendar").some(([u]) => String(u).includes("week=2030-01-14") && !String(u).includes("firstAvailable"))).toBe(true);
    expect(await screen.findByText("Nessun orario prenotabile in questa settimana.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settimana precedente" })).toBeEnabled();
  });

  test("giorno di oggi selezionato, passati spenti, punto sui giorni con un disponibile", async () => {
    const { container } = renderPage();
    await chip(/20:00: disponibile/);
    expect(day(container, "2030-01-09")).toHaveAttribute("aria-pressed", "true");
    expect(day(container, "2030-01-07")).toBeDisabled();
    expect(day(container, "2030-01-08")).toBeDisabled();
    expect(day(container, "2030-01-10")).toBeEnabled();
    expect(within(day(container, "2030-01-09")).getByTestId("day-dot")).toBeInTheDocument();
    expect(within(day(container, "2030-01-11")).getByTestId("day-dot")).toBeInTheDocument();
    expect(within(day(container, "2030-01-10")).queryByTestId("day-dot")).toBeNull();
  });

  test("un giorno senza orari dice che non c'è nulla; un altro giorno mostra i suoi", async () => {
    const { container } = renderPage();
    await chip(/20:00: disponibile/);
    fireEvent.click(day(container, "2030-01-10"));
    expect(screen.getByText("Nessun orario prenotabile in questo giorno.")).toBeInTheDocument();
    fireEvent.click(day(container, "2030-01-11"));
    expect(await chip(/20:00: disponibile/)).toBeInTheDocument();
  });
});

describe("Calendario del giocatore: orari", () => {
  test("stati: disponibile (✓) toccabile, non disponibile spento e senza simboli; la legenda ha una sola voce", async () => {
    const { container } = renderPage();
    const open = await chip(/20:00: disponibile/);
    expect(open).toBeEnabled();
    expect(open.textContent).toContain("✓");
    for (const name of ["20:30: non disponibile", "18:00: non disponibile"]) {
      const b = screen.getByRole("button", { name });
      expect(b).toBeDisabled();
      expect(b.textContent).not.toMatch(/[✓?×]/);
      expect(b.querySelector("span[aria-hidden]")).toBeNull();
    }
    expect(screen.getByText("✓ Disponibile")).toBeInTheDocument();
    expect(container.querySelectorAll("ul > li")).toHaveLength(1);
  });

  test("senza giorno scelto parte dal primo giorno con un disponibile, non da oggi", async () => {
    const base = handler;
    handler = (url, init) => (new URL(url, "http://x").pathname.endsWith("/calendar") ? calendar("2030-01-07", [{ startAt: WED_OPEN, state: "unavailable" }, { startAt: FRI_OPEN, state: "available" }]) : base(url, init));
    const { container } = renderPage();
    await chip(/20:00: disponibile/);
    expect(day(container, "2030-01-11")).toHaveAttribute("aria-pressed", "true");
    expect(day(container, "2030-01-09")).toHaveAttribute("aria-pressed", "false");
  });

  test("settimana con orari ma nessun disponibile: avviso e chip grigi", async () => {
    const base = handler;
    handler = (url, init) => (new URL(url, "http://x").pathname.endsWith("/calendar") ? calendar("2030-01-07", [{ startAt: WED_OPEN, state: "unavailable" }]) : base(url, init));
    renderPage();
    expect(await screen.findByText("Nessun orario prenotabile in questa settimana.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "20:00: non disponibile" })).toBeDisabled();
  });

  test("not_available: avviso, dialog chiuso e calendario riletto", async () => {
    const base = handler;
    handler = (url, init) => (url.endsWith("/api/searches") && init?.method === "POST" ? json(409, { error: "not_available" }) : base(url, init));
    renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    const before = calls("/calendar").length;
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    expect(await screen.findByText("Quell'orario non è più disponibile.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(calls("/calendar").length).toBeGreaterThan(before));
  });

  test.each([
    [429, "too_many_searches", "Hai avviato molte ricerche in poco tempo. Aspetta un po' e riprova."],
    [422, "start_too_far", "Puoi prenotare fino a 90 giorni prima. Scegli una data più vicina."],
  ])("limiti alle ricerche (%i %s): toast «%s» (Trello #155)", async (status, error, message) => {
    const base = handler;
    handler = (url, init) => (url.endsWith("/api/searches") && init?.method === "POST" ? json(status, { error }) : base(url, init));
    renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  test("disponibile: dialog «Vuoi prenotare?» e la ricerca parte con orario, formato e struttura", async () => {
    renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    const dialog = await screen.findByRole("dialog", { name: "Vuoi prenotare?" });
    expect(within(dialog).getByText(/Sporting Club · Mercoledì 9 gennaio · 20:00–21:30\. Il campo è disponibile/)).toBeInTheDocument();
    const before = calls("/calendar").length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Prenota" }));
    // resta sul Calendario: la ricerca compare in cima come barra fissata chiusa, e il calendario si rilegge
    await waitFor(() => expect(calls("/calendar").length).toBeGreaterThan(before));
    const bar = await screen.findByRole("region", { name: "Stato della prenotazione" });
    expect(within(bar).getByRole("button", { expanded: false })).toBeInTheDocument();
    expect(within(bar).getByText("Verifica in corso")).toBeInTheDocument();
    expect(screen.queryByTestId("where")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem(`cecampo.calendarPractice.${uuid(1)}`)).toContain(uuid(10));
    const body = JSON.parse(String(calls("/api/searches").find(([, init]) => (init as RequestInit | undefined)?.method === "POST")![1]!.body));
    expect(body).toEqual({ startAt: WED_OPEN, footballType: 5, structureId: S1 });
  });

  test("ricerca attiva: «Hai già una ricerca in corso»; si sostituisce in una sola chiamata con replaceSearchId (Trello #149)", async () => {
    let first = true;
    const base = handler;
    handler = (url, init) => {
      if (url.endsWith("/api/searches") && init?.method === "POST" && first) {
        first = false;
        return json(409, { error: "active_search_exists", searchId: uuid(77) });
      }
      return base(url, init);
    };
    renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    const conflict = await screen.findByRole("dialog", { name: "Hai già una ricerca in corso" });
    fireEvent.click(within(conflict).getByRole("button", { name: "Interrompi e invia la nuova" }));
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    expect(screen.queryByTestId("where")).toBeNull();
    // niente annullamento separato: lo fa il server, solo se la nuova viene creata
    expect(calls("/cancel")).toHaveLength(0);
    const posts = calls("/api/searches").filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");
    expect(JSON.parse(String(posts.at(-1)![1]!.body))).toEqual({ startAt: WED_OPEN, footballType: 5, structureId: S1, replaceSearchId: uuid(77) });
  });

  test("sostituzione rifiutata (not_available): toast, nessun annullamento, si resta sul Calendario (Trello #149)", async () => {
    let first = true;
    const base = handler;
    handler = (url, init) => {
      if (url.endsWith("/api/searches") && init?.method === "POST") {
        if (first) {
          first = false;
          return json(409, { error: "active_search_exists", searchId: uuid(77) });
        }
        return json(409, { error: "not_available" });
      }
      return base(url, init);
    };
    renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Hai già una ricerca in corso" })).getByRole("button", { name: "Interrompi e invia la nuova" }));
    expect(await screen.findByText("Quell'orario non è più disponibile.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("/cancel")).toHaveLength(0);
  });

  test("«Mantieni la ricerca attuale» chiude il dialog e resta sul Calendario", async () => {
    const base = handler;
    handler = (url, init) => (url.endsWith("/api/searches") && init?.method === "POST" ? json(409, { error: "active_search_exists", searchId: uuid(77) }) : base(url, init));
    renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    const conflict = await screen.findByRole("dialog", { name: "Hai già una ricerca in corso" });
    fireEvent.click(within(conflict).getByRole("button", { name: "Mantieni la ricerca attuale" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByTestId("where")).toBeNull();
    expect(calls("/cancel")).toHaveLength(0);
  });

  test("verification_required: bozza e segno di ripresa, poi verifiche; al ritorno si riparte da formato, struttura e settimana", async () => {
    const base = handler;
    handler = (url, init) => (url.endsWith("/api/searches") && init?.method === "POST" ? json(403, { error: "verification_required", missing: ["identity"] }) : base(url, init));
    const first = renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/account/verifiche"));
    expect(loadDraft()).toEqual({ structureId: S1, footballType: 5, week: "2030-01-07" });
    expect(hasResume()).toBe(true);
    first.unmount();

    saveDraft({ structureId: S2, footballType: 7, week: "2030-01-14" });
    handler = (url, init) => {
      if (url.includes("/api/player/structures") && !url.includes("/calendar")) return { structures: [{ id: S3, name: "Arena", calendarVisible: true }, { id: S2, name: "Olimpia", calendarVisible: true }] };
      return base(url, init);
    };
    renderPage({ state: { fromDraft: true } });
    expect(await screen.findByLabelText("Struttura")).toHaveValue(S2);
    expect(screen.getByLabelText("Tipologia di campi")).toHaveValue("7");
    await screen.findByText("14 gennaio – 20 gennaio");
    expect(calls("/calendar").some(([u]) => String(u).includes(`${S2}/calendar?footballType=7&week=2030-01-14`))).toBe(true);
  });

  test("calendar_hidden: avviso e nuova lettura", async () => {
    const base = handler;
    handler = (url, init) => (url.endsWith("/api/searches") && init?.method === "POST" ? json(403, { error: "calendar_hidden" }) : base(url, init));
    renderPage();
    fireEvent.click(await chip(/20:00: disponibile/));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    expect(await screen.findByText("La struttura non mostra più il calendario.")).toBeInTheDocument();
    await waitFor(() => expect(calls("/calendar").length).toBeGreaterThan(1));
  });

  test("il permesso push si chiede alla conferma, non al caricamento", async () => {
    const requestPermission = vi.fn(async () => "denied");
    vi.stubGlobal("Notification", { permission: "default", requestPermission });
    Object.defineProperty(navigator, "serviceWorker", { value: {}, configurable: true });
    vi.stubGlobal("PushManager", class {});
    renderPage({ vapid: "BPublicKeyDiProvaPublicKeyDiProvaPublicKeyDiProvaPublicKeyDiProva" });
    fireEvent.click(await chip(/20:00: disponibile/));
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Vuoi prenotare?" })).getByRole("button", { name: "Prenota" }));
    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
  });
});

describe("Percorsi", () => {
  test("/prenota/modulo e /prenota/riepilogo portano a /prenota/calendario con lo stato", () => {
    for (const from of ["/prenota/modulo", "/prenota/riepilogo"]) {
      const route = routes.find((r) => r.path === from)!;
      const { unmount } = render(
        <MemoryRouter initialEntries={[{ pathname: from, state: { fromDraft: true } }]}>
          <Routes>
            <Route path={from} element={route.element} />
            <Route path="/prenota/calendario" element={<Where />} />
          </Routes>
        </MemoryRouter>,
      );
      expect(screen.getByTestId("where").textContent).toBe("/prenota/calendario");
      expect(JSON.parse(screen.getByTestId("where").getAttribute("data-state")!)).toEqual({ fromDraft: true });
      unmount();
    }
  });
});
