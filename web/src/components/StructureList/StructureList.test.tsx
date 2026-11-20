import { useState, type ComponentProps } from "react";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { renderWithApp } from "../../test/helpers";
import { StructureList, type StructureListItem } from "./StructureList";

const labels = { first: "Prima", other: "Alt", excluded: "Esclusa" };
const base: StructureListItem[] = [
  { id: "a", title: "Alfa", meta: "1 campo", checked: true },
  { id: "b", title: "Beta", meta: "2 campi", checked: true },
  { id: "c", title: "Gamma", meta: "3 campi", checked: false },
];

/** Lista controllata, come nelle schermate. */
function Harness({ onChange, items: initial, ...props }: Partial<ComponentProps<typeof StructureList>>) {
  const [items, setItems] = useState(initial ?? base);
  return (
    <StructureList
      {...props}
      items={items}
      onChange={(next) => {
        setItems(next);
        onChange?.(next);
      }}
    />
  );
}
const order = () => screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-label"));

describe("StructureList", () => {
  test("le frecce spostano di una posizione e il sottotitolo si ricalcola dalla posizione tra le spuntate", () => {
    renderWithApp(<Harness labels={labels} />);
    expect(screen.getByText("Prima · 1 campo")).toBeInTheDocument();
    expect(screen.getByText("Alt · 2 campi")).toBeInTheDocument();
    expect(screen.getByText("Esclusa · 3 campi")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" }));
    expect(order()).toEqual(["Beta", "Alfa", "Gamma"]);
    expect(screen.getByText("Prima · 2 campi")).toBeInTheDocument();
    expect(screen.getByText("Alt · 1 campo")).toBeInTheDocument();
    // la prima non sale, l'ultima non scende
    expect(screen.getByRole("button", { name: "Sposta su Beta" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sposta giù Gamma" })).toBeDisabled();
    // una riga non spuntata si sposta come le altre
    fireEvent.click(screen.getByRole("button", { name: "Sposta su Gamma" }));
    expect(order()).toEqual(["Beta", "Gamma", "Alfa"]);
  });

  test("la casella cambia la spunta senza spostare la riga; la prima spuntata diventa la prima preferenza", () => {
    const onChange = vi.fn();
    renderWithApp(<Harness labels={labels} onChange={onChange} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Alfa" }));
    expect(order()).toEqual(["Alfa", "Beta", "Gamma"]);
    expect(onChange).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ id: "a", checked: false })]));
    expect(screen.getByText("Esclusa · 1 campo")).toBeInTheDocument();
    expect(screen.getByText("Prima · 2 campi")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Gamma" }));
    expect(screen.getByText("Alt · 3 campi")).toBeInTheDocument();
  });

  test("trascinando una riga sopra un'altra l'ordine cambia", () => {
    const { container } = renderWithApp(<Harness labels={labels} />);
    const rows = container.querySelectorAll("li");
    expect(rows[0]).toHaveAttribute("draggable", "true");
    fireEvent.dragStart(rows[0]!);
    fireEvent.dragOver(rows[2]!);
    fireEvent.drop(rows[2]!);
    expect(order()).toEqual(["Beta", "Gamma", "Alfa"]);
  });

  test("numerazione checked: contano solo le spuntate; all: ogni riga ha il suo numero", () => {
    const first = renderWithApp(<Harness numbering="checked" />);
    expect(screen.getAllByText(/^0\d$/).map((e) => e.textContent)).toEqual(["01", "02"]);
    first.unmount();
    renderWithApp(<Harness numbering="all" />);
    expect(screen.getAllByText(/^0\d$/).map((e) => e.textContent)).toEqual(["01", "02", "03"]);
  });

  test("con il formato il numero sta sul visual e la riga non spuntata non ha numero", () => {
    const items = base.map((it) => ({ ...it, visual: { footballType: 5 } }));
    const { container } = renderWithApp(<Harness items={items} />);
    const visuals = container.querySelectorAll("[data-football-type]");
    expect(visuals[0]).toHaveTextContent("01");
    expect(visuals[1]).toHaveTextContent("02");
    expect(visuals[2]).not.toHaveTextContent(/0\d$/);
  });

  test("sola lettura: niente frecce né caselle; disabilitata: controlli visibili e spenti", () => {
    const first = renderWithApp(<StructureList items={base} labels={labels} readOnly />);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("list")).toBeInTheDocument();
    first.unmount();
    renderWithApp(<StructureList items={base} onChange={vi.fn()} disabled />);
    expect(screen.getByRole("checkbox", { name: "Alfa" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sposta giù Alfa" })).toBeDisabled();
  });

  test("una riga bloccata non si sposta né si toglie; annuncio dello spostamento", () => {
    const items = [{ ...base[0]!, locked: true }, base[1]!, base[2]!];
    renderWithApp(<Harness items={items} />);
    expect(screen.getByRole("checkbox", { name: "Alfa" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sposta su Beta" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Beta" }));
    expect(screen.getByRole("status")).toHaveTextContent("Beta: posizione 3 di 3");
  });
});
