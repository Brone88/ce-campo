import type { ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { saveDraft } from "../../core/draft";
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
});
const preview = (footballType: number | null) => ({
  startAt: "2026-10-30T19:00:00.000Z",
  endAt: "2026-10-30T20:30:00.000Z",
  mode: "auto",
  recapEditable: true,
  criteria: { footballType, radiusKm: 10 },
  effectiveFirstChoiceStructureId: uuid(41),
  orderedStructureIds: [uuid(41), uuid(42)],
  excludedStructureIds: [],
  list: [item(1, "/api/fields/a/photo?v=1"), item(2, null)],
  verification: { ok: true, missing: [] },
});

function renderApp(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>{ui}</MemoryRouter>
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
  beforeEach(() => saveDraft({ request: { startAt: "2026-10-30T19:00:00.000Z", footballType: 7 }, mode: "auto" }));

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
