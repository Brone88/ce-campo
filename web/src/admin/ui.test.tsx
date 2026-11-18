import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderWithApp } from "../test/helpers";
import { stubMedia, stubPopover } from "../test/infoTip";
import { Card } from "./ui";

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.unstubAllGlobals();
});

describe("Card con info", () => {
  test("il titolo contiene il bottone info e il testo non è visibile", () => {
    stubMedia(false);
    renderWithApp(
      <Card title="Titolo" info="Nota">
        corpo
      </Card>,
    );
    const heading = screen.getByRole("heading", { level: 2 });
    expect(within(heading).getByRole("button", { name: "Informazioni" })).toBeInTheDocument();
    expect(screen.getByText("Nota")).not.toBeVisible();
  });

  test("con puntatore fine il testo è la descrizione del bottone", () => {
    stubMedia(true);
    restore = stubPopover();
    renderWithApp(
      <Card title="Titolo" info="Nota">
        corpo
      </Card>,
    );
    expect(screen.getByRole("button", { name: "Informazioni" })).toHaveAccessibleDescription("Nota");
  });

  test("senza info non c'è il bottone", () => {
    renderWithApp(<Card title="Titolo">corpo</Card>);
    expect(screen.queryByRole("button", { name: "Informazioni" })).toBeNull();
  });
});
