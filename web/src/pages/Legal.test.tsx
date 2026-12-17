import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, test } from "vitest";
import { StaticConfigProvider } from "../config/ConfigProvider";
import { routes } from "../routes";
import { testConfig } from "../test/helpers";

function renderAt(path: string) {
  const pages = routes.filter((r) => !r.access);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StaticConfigProvider config={testConfig()}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            {pages.map((r) => (
              <Route key={r.path} path={r.path} element={r.element} />
            ))}
          </Routes>
        </MemoryRouter>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

describe("pagine legali pubbliche", () => {
  test.each([
    ["/termini", "Termini di servizio"],
    ["/privacy", "Informativa privacy"],
  ])("%s si apre senza sessione", (path, title) => {
    renderAt(path);
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("revisione legale");
    expect(screen.getAllByRole("heading", { level: 2 }).length).toBeGreaterThan(2);
  });

  test("l’informativa privacy ha la sezione Cookie dopo i destinatari", () => {
    renderAt("/privacy");
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf("Cookie")).toBe(headings.indexOf("Destinatari dei dati") + 1);
  });

  test("l’informativa privacy ha la sezione sulle richieste di adesione, con ancora", () => {
    const { container } = renderAt("/privacy#adesione-strutture");
    const section = container.querySelector("section#adesione-strutture");
    expect(section).not.toBeNull();
    expect(section?.querySelector("h2")).toHaveTextContent("Richieste di adesione delle strutture");
  });

  test("il marchio è quello della configurazione", () => {
    renderAt("/termini");
    expect(screen.getByText(/ServizioProva mette in contatto/)).toBeInTheDocument();
  });
});
