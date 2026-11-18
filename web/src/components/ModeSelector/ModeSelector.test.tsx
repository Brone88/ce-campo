import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderWithApp } from "../../test/helpers";
import { stubMedia, stubPopover } from "../../test/infoTip";
import { ModeSelector } from "./ModeSelector";

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.unstubAllGlobals();
});

describe("ModeSelector con info", () => {
  test("il titolo contiene il bottone info e il testo non è visibile", () => {
    stubMedia(false);
    renderWithApp(<ModeSelector value="auto" onChange={vi.fn()} info="Solo per questa ricerca" />);
    const heading = screen.getByRole("heading", { level: 3 });
    expect(within(heading).getByRole("button", { name: "Informazioni" })).toBeInTheDocument();
    expect(screen.getByText("Solo per questa ricerca")).not.toBeVisible();
  });

  test("con puntatore fine il testo è la descrizione del bottone", () => {
    stubMedia(true);
    restore = stubPopover();
    renderWithApp(<ModeSelector value="auto" onChange={vi.fn()} info="Solo per questa ricerca" />);
    expect(screen.getByRole("button", { name: "Informazioni" })).toHaveAccessibleDescription("Solo per questa ricerca");
  });

  test("senza info non c'è il bottone", () => {
    renderWithApp(<ModeSelector value="auto" onChange={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Informazioni" })).toBeNull();
  });
});
