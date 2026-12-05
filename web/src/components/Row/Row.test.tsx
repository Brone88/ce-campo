import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test } from "vitest";
import { Row } from "./Row";

afterEach(cleanup);

describe("Row: etichetta", () => {
  test("con `to` l'etichetta è dentro il link e ne entra nel nome accessibile", () => {
    render(
      <MemoryRouter>
        <Row title="Circolo · Campo 1" subtitle="12 nov" to="/x" tag="Nuova" />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: /Nuova/ });
    expect(link).toHaveAttribute("href", "/x");
    expect(link).toHaveTextContent("Nuova");
  });

  test("senza `tag` non c'è nessuna etichetta", () => {
    render(
      <MemoryRouter>
        <Row title="Circolo · Campo 1" to="/x" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link")).toHaveTextContent("Circolo · Campo 1");
    expect(screen.queryByText("Nuova")).toBeNull();
  });
});
