import { screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { renderWithApp } from "../../test/helpers";
import { ChatFormTabs } from "./ChatFormTabs";

describe("ChatFormTabs", () => {
  test("in /prenota è attiva «Chat»", () => {
    renderWithApp(<ChatFormTabs />, { route: "/prenota" });
    expect(screen.getByRole("navigation", { name: "Modalità di prenotazione" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Chat" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Modulo" })).not.toHaveAttribute("aria-current");
  });

  test("in /prenota/modulo è attiva «Modulo»", () => {
    renderWithApp(<ChatFormTabs />, { route: "/prenota/modulo" });
    expect(screen.getByRole("link", { name: "Modulo" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Chat" })).not.toHaveAttribute("aria-current");
  });
});
