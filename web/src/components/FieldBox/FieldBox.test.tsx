import { screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { FieldBox, FieldInput } from "./FieldBox";
import { renderWithApp } from "../../test/helpers";

describe("FieldBox", () => {
  test("info: il suggerimento è accanto all'etichetta, non dentro, e il campo lo descrive", () => {
    renderWithApp(<FieldBox label="Motivo" info="Spiegazione">{(id) => <FieldInput id={id} aria-describedby={`${id}-info`} />}</FieldBox>);
    const label = screen.getByText("Motivo");
    expect(label.tagName).toBe("LABEL");
    expect(label.querySelector("button")).toBeNull();
    expect(label.parentElement?.tagName).toBe("P");
    expect(label.parentElement?.querySelector("button")).not.toBeNull();
    expect(screen.getByRole("tooltip", { hidden: true })).toHaveTextContent("Spiegazione");
    expect(screen.getByLabelText("Motivo")).toHaveAttribute("aria-describedby", expect.stringMatching(/-info$/));
  });

  test("senza info: la sola label, nessun tooltip", () => {
    renderWithApp(<FieldBox label="Motivo">{(id) => <FieldInput id={id} />}</FieldBox>);
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
    expect(screen.getByLabelText("Motivo")).toBeInTheDocument();
  });

  test("plain: il contenitore porta la classe plain", () => {
    const { container } = renderWithApp(<FieldBox plain label="Nota">{(id) => <FieldInput id={id} />}</FieldBox>);
    expect(container.firstElementChild?.className).toMatch(/plain/);
  });
});
