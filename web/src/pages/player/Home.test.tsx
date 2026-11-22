import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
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
  authMethods: [],
  structures: [],
});

function renderHome(canBook: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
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

describe("PlayerHome: menu «Chat / Modulo»", () => {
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
