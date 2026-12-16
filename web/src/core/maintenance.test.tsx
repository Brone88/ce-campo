import { cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StaticConfigProvider } from "../config/ConfigProvider";
import { testConfig } from "../test/helpers";
import { api } from "./api";
import { createAppQueryClient, UnlessMaintenance } from "./maintenance";
import { RequireAccess } from "./session";

const me = (role: "player" | "gestore") => ({
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Luca Rossi", email: "l@e.it", role, phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: "SPID" },
  missing: [],
  canBook: true,
  primaryChannel: "pwa",
  authMethods: [], tutorialHidden: true,
  structures: [],
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let status = { player: false, gestore: false };
let catalogStatus = 200;
function stubFetch(role: "player" | "gestore") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/status")) return json(status);
      if (url.includes("/api/me")) return json(me(role));
      if (url.includes("/api/catalog")) {
        if (catalogStatus !== 503) return json({});
        status = { player: true, gestore: false };
        return json({ error: "maintenance" }, 503);
      }
      return json({}, 404);
    }),
  );
}

function Probe() {
  useQuery({ queryKey: ["probe"], queryFn: () => api.player.catalog(), retry: false });
  return <p>pagina protetta</p>;
}

function renderGuard(access: "player" | "gestore") {
  const qc = createAppQueryClient();
  render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <MemoryRouter initialEntries={["/qui"]}>
          <Routes>
            <Route element={<RequireAccess access={access} />}>
              <Route path="/qui" element={<Probe />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  status = { player: false, gestore: false };
  catalogStatus = 200;
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Manutenzione (Trello #130)", () => {
  test("senza manutenzione l'app si vede", async () => {
    stubFetch("player");
    renderGuard("player");
    expect(await screen.findByText("pagina protetta")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("il giocatore in manutenzione vede la pagina del giocatore al posto dell'app", async () => {
    status = { player: true, gestore: false };
    stubFetch("player");
    renderGuard("player");
    expect(await screen.findByRole("heading", { name: "Torniamo in campo tra poco." })).toBeInTheDocument();
    expect(screen.queryByText("pagina protetta")).not.toBeInTheDocument();
  });

  test("la manutenzione dell'altro ruolo non ferma il giocatore", async () => {
    status = { player: false, gestore: true };
    stubFetch("player");
    renderGuard("player");
    expect(await screen.findByText("pagina protetta")).toBeInTheDocument();
  });

  test("il gestore in manutenzione vede la pagina del gestore", async () => {
    status = { player: false, gestore: true };
    stubFetch("gestore");
    renderGuard("gestore");
    expect(await screen.findByRole("heading", { name: "Portale in manutenzione." })).toBeInTheDocument();
    expect(screen.getByText(/Stiamo sistemando il portale/)).toBeInTheDocument();
  });

  test("resolver: con /api/status in ritardo l'app non si vede mai prima della pagina", async () => {
    status = { player: true, gestore: false };
    let releaseStatus!: () => void;
    const statusGate = new Promise<void>((r) => (releaseStatus = r));
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/status")) {
        await statusGate;
        return json(status);
      }
      if (url.includes("/api/me")) return json(me("player"));
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderGuard("player");
    // /me e' arrivato, lo stato no: si aspetta, senza disegnare l'app ne' chiamarne le API
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/me"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("pagina protetta")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/catalog"))).toBe(false);
    releaseStatus();
    expect(await screen.findByRole("heading", { name: "Torniamo in campo tra poco." })).toBeInTheDocument();
    expect(screen.queryByText("pagina protetta")).not.toBeInTheDocument();
  });

  test("uno stato che non si legge vale come nessuna manutenzione", async () => {
    stubFetch("player");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (String(input).includes("/api/me") ? json(me("player")) : json({ error: "boom" }, 500))));
    renderGuard("player");
    expect(await screen.findByText("pagina protetta")).toBeInTheDocument();
  });

  test("un 503 maintenance rilegge subito lo stato e la pagina compare", async () => {
    stubFetch("player");
    catalogStatus = 503;
    renderGuard("player");
    // lo stato (letto per primo) dice «nessuna manutenzione»; il server la attiva e il probe riceve il 503
    expect(await screen.findByRole("heading", { name: "Torniamo in campo tra poco." })).toBeInTheDocument();
    expect(screen.queryByText("pagina protetta")).not.toBeInTheDocument();
  });

  test("la registrazione mostra la pagina di manutenzione del suo ruolo", async () => {
    status = { player: true, gestore: false };
    stubFetch("player");
    const qc = createAppQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <MemoryRouter>
            <UnlessMaintenance role="player">
              <p>modulo di registrazione</p>
            </UnlessMaintenance>
          </MemoryRouter>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Torniamo in campo tra poco." })).toBeInTheDocument();
    expect(screen.queryByText("modulo di registrazione")).not.toBeInTheDocument();
  });
});
