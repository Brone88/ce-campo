import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { GestoreSecurity } from "./Security";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function stub(emailVerified: boolean) {
  const me = {
    user: { id: uuid(1), name: "Nome", email: "g@example.com", role: "gestore", phone: "+393331112233" },
    verification: { email: emailVerified, phone: true, identity: false, identityMethod: null },
    missing: [],
    canBook: false,
    primaryChannel: "whatsapp",
    authMethods: [{ id: uuid(9), type: "password", label: null, createdAt: "2026-11-01T10:00:00.000Z", lastUsedAt: null }],
    tutorialHidden: true,
    structures: [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "trial" }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/me")) return new Response(JSON.stringify(me), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
}

function renderSecurity() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>
            <GestoreSecurity />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Dati e sicurezza del gestore", () => {
  test("con email e telefono verificati mostra i valori e i due «Cambia»", async () => {
    stub(true);
    renderSecurity();
    expect(await screen.findByText("Dati e sicurezza")).toBeInTheDocument();
    expect(screen.getByText("g@example.com")).toBeInTheDocument();
    expect(screen.getByText("+393331112233")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cambia email" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cambia telefono" })).toBeInTheDocument();
  });

  test("con l'email non verificata chiede il codice e offre «Cambia email»", async () => {
    stub(false);
    renderSecurity();
    expect(await screen.findByText("Ti inviamo un codice a g@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia il codice" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cambia email" })).toBeInTheDocument();
  });
});
