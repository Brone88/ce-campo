import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { Prefs } from "./Prefs";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const field = (n: number, structure: number, name: string) => ({
  fieldId: uuid(n),
  fieldName: `Campo ${n}`,
  structureId: uuid(structure),
  structureName: name,
  footballType: 5,
  environment: "outdoor",
  priceCents: 8000,
  lat: null,
  lng: null,
  city: null,
  address: null,
});
const prefs = { orderedStructureIds: [uuid(41), uuid(42), uuid(43)], excludedStructureIds: [uuid(42), uuid(99)], automaticBookingDefault: false, footballType: 5, radiusKm: 10, environment: null, maxPriceCents: null, home: null };

function stub() {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void init;
    const url = String(input);
    if (url.includes("/api/catalog")) return new Response(JSON.stringify({ fields: [field(1, 41, "Alfa"), field(2, 42, "Beta"), field(3, 43, "Gamma")] }), { status: 200 });
    if (url.includes("/api/me/prefs")) return new Response(JSON.stringify(prefs), { status: 200 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => vi.stubGlobal("EventSource", class { addEventListener() {} close() {} }));
afterEach(() => vi.unstubAllGlobals());

describe("Preferenze: lista delle strutture", () => {
  test("ogni riga ha il suo numero, la casella al posto di Escludi/Riattiva e il salvataggio manda ordine ed esclusioni", async () => {
    const fn = stub();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter>
              <Prefs />
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
    expect(box("Alfa").checked).toBe(true);
    expect(box("Beta").checked).toBe(false); // esclusa dal profilo: spenta ma numerata
    expect(screen.getAllByText(/^0\d$/).map((e) => e.textContent)).toEqual(["01", "02", "03"]);
    expect(screen.queryByText("Riattiva")).toBeNull();

    fireEvent.click(box("Beta")); // riattivata
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" }));
    fireEvent.click(screen.getByText("Salva preferenze"));
    await waitFor(() => expect(fn.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const put = fn.mock.calls.find(([, init]) => init?.method === "PUT")!;
    const body = JSON.parse(String(put[1]!.body));
    expect(body.orderedStructureIds).toEqual([uuid(42), uuid(41), uuid(43)]);
    expect(body.excludedStructureIds).toEqual([uuid(99)]); // quella di una struttura fuori dal catalogo resta
  });

  test("niente select dell'ambiente: «Prezzo massimo» e «Tipologia di campi», e si salva environment null", async () => {
    const fn = stub();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter>
              <Prefs />
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    expect(screen.getByLabelText("Tipologia di campi")).toBeInTheDocument();
    expect(screen.getByLabelText("Prezzo massimo")).toBeInTheDocument();
    expect(screen.queryByText("Ambiente e budget")).toBeNull();
    expect(screen.queryByRole("option", { name: "Indoor" })).toBeNull();
    fireEvent.click(screen.getByText("Salva preferenze"));
    await waitFor(() => expect(fn.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const body = JSON.parse(String(fn.mock.calls.find(([, init]) => init?.method === "PUT")![1]!.body));
    expect(body.environment).toBeNull();
  });
});
