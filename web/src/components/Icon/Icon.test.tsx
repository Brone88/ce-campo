import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, test } from "vitest";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { Bell } from "../Bell/Bell";
import { Row } from "../Row/Row";
import { Icon } from "./Icon";

describe("Icon", () => {
  test("rende un svg Lucide decorativo, a tratto 1,5 e colore ereditato", () => {
    const { container } = render(<Icon name="plus" />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveClass("lucide");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(svg).toHaveAttribute("stroke", "currentColor");
    expect(svg).toHaveAttribute("stroke-width", "1.5");
    expect(svg).toHaveAttribute("viewBox", "0 0 24 24");
  });

  test("invio e matita hanno tratto 1,7", () => {
    const { container } = render(
      <>
        <Icon name="send" />
        <Icon name="edit" />
      </>,
    );
    const widths = [...container.querySelectorAll("svg")].map((s) => s.getAttribute("stroke-width"));
    expect(widths).toEqual(["1.7", "1.7"]);
  });

  test("il CSS riporta l'attributo height a automatico: la dimensione segue il contenitore", () => {
    // Lucide scrive width/height="24": la classe .icon (width 100%, height auto, aspect-ratio 1) li scavalca.
    const { container } = render(<Icon name="bell" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("class")).toMatch(/icon/);
    expect(svg).toHaveAttribute("height", "24");
  });
});

describe("Row con icone", () => {
  test("icona di testa e freccia sono decorative; il testo resta il solo nome", () => {
    const { container } = render(
      <MemoryRouter>
        <Row icon="map-pin" arrow title="La tua posizione" to="/x" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link")).toHaveAccessibleName("La tua posizione");
    const svgs = container.querySelectorAll("svg");
    expect(svgs).toHaveLength(2);
    svgs.forEach((s) => expect(s).toHaveAttribute("aria-hidden", "true"));
    expect(container.querySelector(".lucide-map-pin")).not.toBeNull();
    expect(container.querySelector(".lucide-arrow-right")).not.toBeNull();
  });

  test("senza icon usa il testo dell'indicatore e senza arrow non c'è la freccia", () => {
    const { container } = render(<Row indicator="01" title="Campo" />);
    expect(screen.getByText("01")).toBeInTheDocument();
    expect(container.querySelector("svg")).toBeNull();
  });
});

describe("Bell", () => {
  test("è un link con nome accessibile; il pallino c'è solo se acceso", () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <Bell to="/notifiche" label="Notifiche" on={false} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Notifiche" })).toHaveAttribute("href", "/notifiche");
    expect(container.querySelector(".lucide-bell")).not.toBeNull();
    expect(screen.queryByTestId("bell-dot")).toBeNull();
    rerender(
      <MemoryRouter>
        <Bell to="/notifiche" label="Notifiche" on />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("bell-dot")).toBeInTheDocument();
  });
});
