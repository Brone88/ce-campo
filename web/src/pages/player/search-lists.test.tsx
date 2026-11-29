import type { ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { loadDraft, saveDraft } from "../../core/draft";
import { testConfig } from "../../test/helpers";
import { SearchForm } from "./SearchForm";
import { SearchRecap } from "./SearchRecap";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const item = (n: number, photoUrl: string | null) => ({
  structureId: uuid(40 + n),
  structureName: `Struttura ${n}`,
  rank: n,
  fieldIds: [uuid(20 + n)],
  fieldNames: ["Campo"],
  minPriceCents: 8000,
  maxPriceCents: 8000,
  environments: ["outdoor"],
  distanceKm: 1,
  photoUrl,
  availability: null,
  closedReason: null,
});
const candidate = (n: number, photoUrl: string | null, included = true) => {
  const { rank: _rank, ...rest } = item(n, photoUrl);
  return { ...rest, included };
};
const preview = (footballType: number | null) => ({
  startAt: "2026-10-30T19:00:00.000Z",
  endAt: "2026-10-30T20:30:00.000Z",
  mode: "auto",
  criteria: { footballType, radiusKm: 10 },
  profile: null,
  effectiveFirstChoiceStructureId: uuid(41),
  orderedStructureIds: [uuid(41), uuid(42)],
  excludedStructureIds: [],
  list: [item(1, "/api/fields/a/photo?v=1"), item(2, null)],
  candidates: [candidate(1, "/api/fields/a/photo?v=1"), candidate(2, null)],
  fullOrder: [uuid(41), uuid(42)],
  verification: { ok: true, missing: [] },
});

function renderApp(ui: ReactElement, routerState?: unknown, client?: QueryClient) {
  const qc = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const config = testConfig();
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={config}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: "/prenota/modulo", state: routerState }]}>{ui}</MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

function stubPreview(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/searches/preview")) return new Response(JSON.stringify(body), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("liste di ricerca del giocatore: visual al posto del numero", () => {
  beforeEach(() => saveDraft({ request: { startAt: "2026-10-30T19:00:00.000Z", footballType: 7 } }));

  test("SearchForm: foto o segnaposto del formato scelto, con il numero d'ordine", async () => {
    stubPreview(preview(5));
    const { container } = renderApp(<SearchForm />);
    expect(await screen.findByText("Struttura 1")).toBeInTheDocument();
    const visuals = container.querySelectorAll("[data-football-type]");
    expect(visuals).toHaveLength(2);
    expect(visuals[0]!.querySelector("img")!.getAttribute("src")).toContain("/api/fields/a/photo?v=1");
    expect(visuals[1]!.querySelector("img")).toBeNull();
    expect(visuals[1]).toHaveTextContent("5 vs 5");
    expect(visuals[0]).toHaveTextContent("01");
    expect(visuals[1]).toHaveTextContent("02");
  });

  test("SearchRecap: visual del formato della ricerca; senza formato resta il numero", async () => {
    stubPreview(preview(7));
    const first = renderApp(<SearchRecap />);
    expect(await screen.findByText("Struttura 2")).toBeInTheDocument();
    expect(first.container.querySelectorAll("[data-football-type='7']")).toHaveLength(2);
    expect(screen.getAllByText("7 vs 7")).toHaveLength(1);
    first.unmount();

    stubPreview(preview(null));
    const second = renderApp(<SearchRecap />);
    expect(await screen.findByText("Struttura 2")).toBeInTheDocument();
    expect(second.container.querySelector("[data-football-type]")).toBeNull();
    expect(screen.getByText("01")).toBeInTheDocument();
    expect(screen.getByText("02")).toBeInTheDocument();
  });
});

describe("SearchForm: «Prenotazione automatica»", () => {
  const prefs = (automaticBookingDefault: boolean) => ({
    orderedStructureIds: [],
    excludedStructureIds: [],
    automaticBookingDefault,
    footballType: 5,
    radiusKm: 10,
    environment: null,
    maxPriceCents: null,
    home: null,
  });
  function stubFormApi(automaticBookingDefault: boolean) {
    const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      void init;
      if (url.includes("/searches/preview")) return new Response(JSON.stringify(preview(5)), { status: 200 });
      if (url.includes("/api/me/prefs")) return new Response(JSON.stringify(prefs(automaticBookingDefault)), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  test("parte dal predefinito delle preferenze e sostituisce il selettore di modalità", async () => {
    stubFormApi(true);
    renderApp(<SearchForm />);
    const box = await screen.findByLabelText("Prenotazione automatica");
    await waitFor(() => expect(box).toBeChecked());
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });

  test("senza predefinito la casella è spenta; il valore scelto arriva all'anteprima e alla bozza del riepilogo", async () => {
    const fetchFn = stubFormApi(false);
    renderApp(<SearchForm />);
    const box = await screen.findByLabelText("Prenotazione automatica");
    await waitFor(() => expect(fetchFn.mock.calls.some(([u]) => String(u).includes("/searches/preview"))).toBe(true));
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(box).toBeChecked();
    await waitFor(() => {
      const modes = fetchFn.mock.calls.filter(([u]) => String(u).includes("/searches/preview")).map(([, init]) => JSON.parse(String(init!.body)).overrides?.mode);
      expect(modes).toContain("auto");
    });
    fireEvent.click(screen.getByText("Rivedi la richiesta"));
    expect(loadDraft()!.request.overrides).toEqual({ mode: "auto" });
  });

  test("«Modifica» dal riepilogo: il modulo riparte dalla bozza, casella compresa, non dal predefinito", async () => {
    stubFormApi(true);
    saveDraft({ request: { startAt: "2030-10-30T19:00:00.000Z", footballType: 7, radiusKm: 22, environment: null, maxPriceCents: null, overrides: { mode: "manual" } } });
    renderApp(<SearchForm />, { fromRecap: true });
    const box = await screen.findByLabelText("Prenotazione automatica");
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    expect(screen.getByText("22 km · intervallo 0–48 km")).toBeTruthy();
  });

  test("senza preferenze ancora arrivate la casella e «Rivedi la richiesta» sono disattivati", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    renderApp(<SearchForm />);
    expect(await screen.findByLabelText("Prenotazione automatica")).toBeDisabled();
  });
});

describe("SearchForm: precompilato dalla bozza della chat", () => {
  const prefs = {
    orderedStructureIds: [],
    excludedStructureIds: [],
    automaticBookingDefault: false,
    footballType: 5,
    radiusKm: 10,
    environment: null,
    maxPriceCents: null,
    home: null,
  };
  function stubChat(draft: unknown | null, prefsFail = false, canBook?: boolean) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/searches/preview")) return new Response(JSON.stringify(preview(5)), { status: 200 });
        if (url.includes("/api/me/prefs")) return prefsFail ? new Response("{}", { status: 500 }) : new Response(JSON.stringify(prefs), { status: 200 });
        if (url.endsWith("/api/me") && canBook !== undefined) return new Response(JSON.stringify({ user: { id: uuid(1), name: "Luca", email: "l@example.it", role: "player", phone: null }, verification: { email: true, phone: canBook, identity: canBook, identityMethod: null }, missing: [], canBook, primaryChannel: "pwa", authMethods: [], structures: [] }), { status: 200 });
        if (url.includes("/api/chat/draft")) return draft === null ? new Response("{}", { status: 500 }) : new Response(JSON.stringify(draft), { status: 200 });
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }),
    );
  }
  const future = () => {
    const d = new Date(Date.now() + 10 * 24 * 3600_000);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  test("la bozza vince sulle preferenze, campo per campo; data e ora diventano l'inizio", async () => {
    const date = future();
    stubChat({ date, time: "19:00", footballType: 7, radiusKm: 22, environment: "indoor", maxPriceCents: 1500, mode: "auto" });
    renderApp(<SearchForm />);
    const box = await screen.findByLabelText("Prenotazione automatica");
    await waitFor(() => expect(box).toBeChecked());
    expect(screen.getByDisplayValue(`${date}T19:00`)).toBeInTheDocument();
    expect(screen.getByDisplayValue("15")).toBeInTheDocument();
    expect(screen.getByText("22 km · intervallo 0–48 km")).toBeTruthy();
    expect((screen.getByDisplayValue("Calcetto 7") as HTMLSelectElement).value).toBe("7");
  });

  test("data senza ora: resta l'ora del predefinito (21:00); ora senza data: ignorata", async () => {
    const date = future();
    stubChat({ date });
    const first = renderApp(<SearchForm />);
    expect(await screen.findByDisplayValue(`${date}T21:00`)).toBeInTheDocument();
    first.unmount();

    stubChat({ time: "10:00" });
    renderApp(<SearchForm />);
    await screen.findByLabelText("Prenotazione automatica");
    await waitFor(() => expect(screen.getByLabelText("Prenotazione automatica")).toBeEnabled());
    expect(screen.queryByDisplayValue(/T10:00$/)).toBeNull();
  });

  test("data passata: resta il predefinito", async () => {
    stubChat({ date: "2020-01-01", time: "19:00" });
    renderApp(<SearchForm />);
    await waitFor(() => expect(screen.getByLabelText("Prenotazione automatica")).toBeEnabled());
    expect(screen.queryByDisplayValue("2020-01-01T19:00")).toBeNull();
  });

  test("bozza non leggibile o vuota: valgono le preferenze", async () => {
    stubChat(null);
    renderApp(<SearchForm />);
    const box = await screen.findByLabelText("Prenotazione automatica");
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).not.toBeChecked();
    expect(screen.getByText("10 km · intervallo 0–48 km")).toBeTruthy();
  });

  test("preferenze non leggibili: la bozza della chat precompila lo stesso il modulo", async () => {
    stubChat({ footballType: 7, radiusKm: 22, mode: "auto" }, true);
    renderApp(<SearchForm />);
    const box = await screen.findByLabelText("Prenotazione automatica");
    await waitFor(() => expect(box).toBeChecked());
    expect(screen.getByText("22 km · intervallo 0–48 km")).toBeTruthy();
    expect((screen.getByDisplayValue("Calcetto 7") as HTMLSelectElement).value).toBe("7");
  });

  test("rientro con lo stesso QueryClient: vale la bozza nuova del server, non quella in cache", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stubChat({ radiusKm: 22 });
    const first = renderApp(<SearchForm />, undefined, qc);
    expect(await screen.findByText("22 km · intervallo 0–48 km")).toBeTruthy();
    first.unmount();

    stubChat({ radiusKm: 30 });
    renderApp(<SearchForm />, undefined, qc);
    expect(await screen.findByText("30 km · intervallo 0–48 km")).toBeTruthy();
    expect(screen.queryByText("22 km · intervallo 0–48 km")).toBeNull();
  });

  test("il menu «Chat / Modulo» c'è con canBook e manca senza", async () => {
    stubChat({}, false, true);
    const first = renderApp(<SearchForm />);
    expect(await screen.findByRole("navigation", { name: "Modalità di prenotazione" })).toBeInTheDocument();
    first.unmount();

    stubChat({}, false, false);
    renderApp(<SearchForm />);
    await waitFor(() => expect(screen.getByLabelText("Prenotazione automatica")).toBeEnabled());
    expect(screen.queryByRole("navigation", { name: "Modalità di prenotazione" })).toBeNull();
  });

  test("«Modifica» dal riepilogo: vince la bozza del riepilogo e la chat non viene letta", async () => {
    stubChat({ footballType: 7, radiusKm: 30, mode: "auto" });
    saveDraft({ request: { startAt: "2030-10-30T19:00:00.000Z", footballType: 5, radiusKm: 22, environment: null, maxPriceCents: null, overrides: { mode: "manual" } } });
    renderApp(<SearchForm />, { fromRecap: true });
    const box = await screen.findByLabelText("Prenotazione automatica");
    expect(box).not.toBeChecked();
    expect(screen.getByText("22 km · intervallo 0–48 km")).toBeTruthy();
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.some(([u]) => String(u).includes("/api/chat/draft"))).toBe(false);
  });
});

/** Tre strutture nel catalogo: la terza è esclusa dal profilo (compare, non spuntata). */
const withExcluded = () => ({
  ...preview(5),
  excludedStructureIds: [uuid(43)],
  fullOrder: [uuid(41), uuid(42), uuid(43)],
  list: [item(1, null), item(2, null)],
  candidates: [candidate(1, null), candidate(2, null), candidate(3, null, false)],
});

function stubWith(body: unknown) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void init;
    const url = String(input);
    if (url.includes("/searches/preview")) return new Response(JSON.stringify(body), { status: 200 });
    if (url.endsWith("/api/searches")) return new Response(JSON.stringify({ search: { id: uuid(9), status: "SEARCHING", options: [] } }), { status: 201 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const bodies = (fn: ReturnType<typeof stubWith>, match: (u: string) => boolean) =>
  fn.mock.calls.filter(([u]) => match(String(u))).map(([, init]) => JSON.parse(String(init!.body)));

describe("strutture per singola ricerca (Trello #77)", () => {
  beforeEach(() => saveDraft({ request: { startAt: "2030-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "manual" } } }));

  test("modulo: la struttura esclusa dal profilo compare spenta; riattivata finisce nella bozza; l'anteprima non rifà la richiesta", async () => {
    const fn = stubWith(withExcluded());
    renderApp(<SearchForm />, { fromRecap: true });
    expect(await screen.findByText("Esclusa · 1 campo · € 80")).toBeInTheDocument();
    expect(screen.getByText("Prima preferenza effettiva · 1 campo · € 80")).toBeInTheDocument();
    const calls = bodies(fn, (u) => u.includes("/searches/preview")).length;
    fireEvent.click(screen.getByRole("checkbox", { name: "Struttura 3" }));
    fireEvent.click(screen.getByRole("button", { name: "Sposta su Struttura 3" }));
    expect(screen.getAllByText(/Alternativa ammessa/)).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 50));
    expect(bodies(fn, (u) => u.includes("/searches/preview"))).toHaveLength(calls); // nessuna nuova anteprima
    for (const b of bodies(fn, (u) => u.includes("/searches/preview"))) expect(b.overrides).toEqual({ mode: "manual" });
    fireEvent.click(screen.getByText("Rivedi la richiesta"));
    expect(loadDraft()!.request.overrides).toEqual({ mode: "manual", orderedStructureIds: [uuid(41), uuid(43), uuid(42)], excludedStructureIds: [] });
  });

  test("modulo: senza nessuna spunta «Rivedi la richiesta» è spento e compare l'avviso", async () => {
    stubWith(withExcluded());
    renderApp(<SearchForm />, { fromRecap: true });
    await screen.findByText("Esclusa · 1 campo · € 80");
    fireEvent.click(screen.getByRole("checkbox", { name: "Struttura 1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Struttura 2" }));
    expect(screen.getByText("Seleziona almeno una struttura per avviare la ricerca.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rivedi la richiesta" })).toBeDisabled();
  });

  test("«Modifica» dal riepilogo: ordine e spunte della bozza tornano nel modulo", async () => {
    stubWith(withExcluded());
    const overrides = { mode: "manual" as const, orderedStructureIds: [uuid(43), uuid(42), uuid(41)], excludedStructureIds: [uuid(42)] };
    saveDraft({ request: { startAt: "2030-10-30T19:00:00.000Z", footballType: 5, overrides } });
    renderApp(<SearchForm />, { fromRecap: true });
    await screen.findByText("Struttura 3");
    const boxes = screen.getAllByRole("checkbox").filter((c) => c.getAttribute("aria-label")?.startsWith("Struttura"));
    expect(boxes.map((c) => [c.getAttribute("aria-label"), (c as HTMLInputElement).checked])).toEqual([
      ["Struttura 3", true],
      ["Struttura 2", false],
      ["Struttura 1", true],
    ]);
    fireEvent.click(screen.getByText("Rivedi la richiesta"));
    expect(loadDraft()!.request.overrides).toEqual(overrides);
  });

  test("«Prima di partire» è modificabile: la scelta va nella bozza e nella creazione della ricerca", async () => {
    const fn = stubWith(withExcluded());
    renderApp(<SearchRecap />);
    await screen.findByText("Struttura 3");
    fireEvent.click(screen.getByRole("checkbox", { name: "Struttura 3" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Struttura 1" }));
    const expected = { mode: "manual", orderedStructureIds: [uuid(41), uuid(42), uuid(43)], excludedStructureIds: [uuid(41)] };
    expect(loadDraft()!.request.overrides).toEqual(expected);
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    await waitFor(() => expect(bodies(fn, (u) => u.endsWith("/api/searches"))).toHaveLength(1));
    expect(bodies(fn, (u) => u.endsWith("/api/searches"))[0].overrides).toEqual(expected);
  });

  test("«Prima di partire»: senza nessuna spunta «Avvia ricerca disponibilità» è spento", async () => {
    stubWith(withExcluded());
    renderApp(<SearchRecap />);
    await screen.findByText("Struttura 3");
    for (const n of [1, 2]) fireEvent.click(screen.getByRole("checkbox", { name: `Struttura ${n}` }));
    expect(screen.getByText("Seleziona almeno una struttura per avviare la ricerca.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Avvia ricerca disponibilità" })).toBeDisabled();
  });
});

describe("«Prima di partire»: strutture chiuse o non disponibili nell'orario", () => {
  beforeEach(() => saveDraft({ request: { startAt: "2030-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "manual" } } }));
  type Av = "closed" | "unavailable" | null;
  /** Tre strutture: la prima, in cima alle preferenze, ha la disponibilità data; la seconda anche, se richiesto; la terza è aperta. */
  const withAvailability = (first: Av, reason: string | null = null, second: Av = null) => ({
    ...preview(5),
    fullOrder: [uuid(41), uuid(42), uuid(43)],
    candidates: [
      { ...candidate(1, null), availability: first, closedReason: reason },
      { ...candidate(2, null), availability: second, closedReason: null },
      { ...candidate(3, null), availability: null, closedReason: null },
    ],
  });
  const boxNames = () => screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-label")).filter((n) => n?.startsWith("Struttura"));

  test("la chiusa va in fondo, spenta e ferma, con «Chiuso · Ferie» al posto di etichetta e meta; le aperte numerate senza di lei", async () => {
    stubWith(withAvailability("closed", "Ferie"));
    renderApp(<SearchRecap />);
    await screen.findByText("Chiuso · Ferie");
    expect(boxNames()).toEqual(["Struttura 2", "Struttura 3", "Struttura 1"]);
    expect(screen.getByText("Prima preferenza effettiva · 1 campo · € 80")).toBeInTheDocument();
    expect(screen.queryByText(/Esclusa/)).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Struttura 1" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Struttura 1" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Sposta su Struttura 1" })).toBeDisabled();
    // l'ultima aperta non può scendere sotto la chiusa
    expect(screen.getByRole("button", { name: "Sposta giù Struttura 3" })).toBeDisabled();
  });

  test("«Chiuso» senza motivo e «Non disponibile»; l'etichetta di stato vince su «Esclusa»", async () => {
    stubWith({ ...withAvailability("closed", null, "unavailable"), excludedStructureIds: [uuid(41)] });
    renderApp(<SearchRecap />);
    expect(await screen.findByText("Chiuso")).toBeInTheDocument();
    expect(screen.getByText("Non disponibile")).toBeInTheDocument();
    expect(screen.queryByText(/Esclusa/)).toBeNull();
    expect(boxNames()).toEqual(["Struttura 3", "Struttura 1", "Struttura 2"]);
  });

  test("avvio: le non disponibili vanno in excludedStructureIds anche senza scelta fatta; nella bozza non entrano", async () => {
    const fn = stubWith(withAvailability("closed", "Ferie", "unavailable"));
    renderApp(<SearchRecap />);
    await screen.findByText("Chiuso · Ferie");
    expect(loadDraft()!.request.overrides).toEqual({ mode: "manual" });
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    await waitFor(() => expect(bodies(fn, (u) => u.endsWith("/api/searches"))).toHaveLength(1));
    expect(bodies(fn, (u) => u.endsWith("/api/searches"))[0].overrides).toEqual({ mode: "manual", orderedStructureIds: [uuid(41), uuid(42), uuid(43)], excludedStructureIds: [uuid(41), uuid(42)] });
  });

  test("avvio dopo una scelta: esclusioni dell'utente più le non disponibili; la bozza ha solo la scelta dell'utente", async () => {
    const fn = stubWith({ ...withAvailability("closed"), fullOrder: [uuid(41), uuid(42), uuid(43)] });
    renderApp(<SearchRecap />);
    await screen.findByText("Chiuso");
    fireEvent.click(screen.getByRole("checkbox", { name: "Struttura 3" }));
    expect(loadDraft()!.request.overrides).toEqual({ mode: "manual", orderedStructureIds: [uuid(41), uuid(42), uuid(43)], excludedStructureIds: [uuid(43)] });
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    await waitFor(() => expect(bodies(fn, (u) => u.endsWith("/api/searches"))).toHaveLength(1));
    expect([...bodies(fn, (u) => u.endsWith("/api/searches"))[0].overrides.excludedStructureIds].sort()).toEqual([uuid(41), uuid(43)].sort());
  });

  test("senza nessuna aperta spuntata compare l'avviso consueto e l'avvio è spento", async () => {
    stubWith(withAvailability("closed"));
    renderApp(<SearchRecap />);
    await screen.findByText("Chiuso");
    for (const n of [2, 3]) fireEvent.click(screen.getByRole("checkbox", { name: `Struttura ${n}` }));
    expect(screen.getByText("Seleziona almeno una struttura per avviare la ricerca.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Avvia ricerca disponibilità" })).toBeDisabled();
  });

  test("tutte non disponibili: avviso con «Modifica» al posto di «Seleziona almeno…», avvio spento", async () => {
    stubWith({
      ...withAvailability("closed", "Ferie", "unavailable"),
      candidates: [
        { ...candidate(1, null), availability: "closed", closedReason: "Ferie" },
        { ...candidate(2, null), availability: "unavailable", closedReason: null },
      ],
      fullOrder: [uuid(41), uuid(42)],
    });
    renderApp(<SearchRecap />);
    expect(await screen.findByText("Nessuna struttura è disponibile in questo orario. Con «Modifica» scegli un altro giorno o un'altra ora.")).toBeInTheDocument();
    expect(screen.queryByText("Seleziona almeno una struttura per avviare la ricerca.")).toBeNull();
    expect(screen.getByRole("button", { name: "Avvia ricerca disponibilità" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Modifica" })).toBeEnabled();
  });
});
