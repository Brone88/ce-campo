import { useState } from "react";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { OPTION_STATES } from "@cecampo/shared";
import { renderWithApp, testConfig } from "../test/helpers";
import { ActionButton } from "./ActionButton/ActionButton";
import { AppHeader } from "./AppHeader/AppHeader";
import { CalendarGrid, cellKey, type CellState } from "./CalendarGrid/CalendarGrid";
import { Composer } from "./Composer/Composer";
import { ModeSelector } from "./ModeSelector/ModeSelector";
import { ResultCard } from "./ResultCard/ResultCard";

describe("AppHeader", () => {
  test("wordmark e agente vengono dal brand a runtime", () => {
    renderWithApp(<AppHeader />);
    expect(screen.getByText("ServizioProva")).toBeInTheDocument();
    expect(screen.getByText("CON AgenteProva")).toBeInTheDocument();
  });

  test("nessun badge demo nell'header", () => {
    renderWithApp(<AppHeader />);
    expect(screen.queryByText(/DATI DEMO/)).toBeNull();
  });

  test("variante gestore: nessun contatore consumi o crediti (D19)", () => {
    renderWithApp(<AppHeader variant="gestore" />);
    expect(screen.getByText("GESTORE")).toBeInTheDocument();
    expect(screen.queryByText(/CONSUMI/)).toBeNull();
    expect(screen.queryByText(/crediti/)).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});

describe("ResultCard", () => {
  test.each(OPTION_STATES)("stato %s", (state) => {
    renderWithApp(<ResultCard state={state} title="Titolo" />);
    expect(screen.getByRole("article")).toHaveAttribute("data-state", state);
  });
});

describe("ActionButton", () => {
  test("disabilitato non scatta", () => {
    const fn = vi.fn();
    renderWithApp(
      <ActionButton disabled onClick={fn}>
        x
      </ActionButton>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("ModeSelector", () => {
  test("radio: seleziona la modalità", () => {
    const fn = vi.fn();
    renderWithApp(<ModeSelector value="auto" onChange={fn} />);
    expect(screen.getByRole("radio", { name: "Automatica" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Scelta manuale" }));
    expect(fn).toHaveBeenCalledWith("manual");
  });

  test("radio: il pallino è un cerchio Lucide, pieno sulla voce scelta e vuoto sulle altre", () => {
    renderWithApp(<ModeSelector value="auto" onChange={vi.fn()} />);
    const dot = (name: string) => screen.getByRole("radio", { name }).querySelector("svg");
    expect(dot("Automatica")).toHaveAttribute("fill", "currentColor");
    expect(dot("Scelta manuale")).toHaveAttribute("fill", "none");
    expect(dot("Automatica")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("Composer", () => {
  test("invia il testo e svuota il campo", () => {
    const fn = vi.fn();
    renderWithApp(<Composer onSubmit={fn} />);
    const input = screen.getByPlaceholderText("Scrivi a AgenteProva…");
    fireEvent.change(input, { target: { value: " ciao " } });
    fireEvent.submit(input.closest("form")!);
    expect(fn).toHaveBeenCalledWith("ciao");
    expect(input).toHaveValue("");
    expect(screen.queryByText(/dettatura/i)).not.toBeInTheDocument();
  });
});

describe("CalendarGrid", () => {
  const columns = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ];
  const rows = [
    { id: "1", label: "10:00" },
    { id: "2", label: "11:00" },
  ];
  const states: Record<string, CellState> = { [cellKey("b", "1")]: "external" };

  function Harness() {
    const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
    return <CalendarGrid columns={columns} rows={rows} states={states} selected={sel} onSelectionChange={setSel} />;
  }

  test("un solo tab stop; le frecce spostano il focus", () => {
    renderWithApp(<Harness />);
    const cells = screen.getAllByRole("button");
    expect(cells.filter((c) => c.tabIndex === 0)).toHaveLength(1);
    cells[0]!.focus();
    fireEvent.keyDown(cells[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(cells[1]);
    fireEvent.keyDown(cells[1]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(cells[3]);
  });

  test("selezione multipla; gli slot esterni non si selezionano", () => {
    renderWithApp(<Harness />);
    const cells = screen.getAllByRole("button");
    fireEvent.click(cells[0]!);
    fireEvent.click(cells[2]!);
    fireEvent.click(cells[1]!);
    expect(cells[0]).toHaveAttribute("aria-pressed", "true");
    expect(cells[2]).toHaveAttribute("aria-pressed", "true");
    expect(cells[1]).toHaveAttribute("aria-pressed", "false");
  });

  test("readOnly: celle non interattive (né pulsanti né tab stop), legenda condivisa", () => {
    const onSelectionChange = vi.fn();
    renderWithApp(<CalendarGrid columns={columns} rows={rows} states={states} readOnly onSelectionChange={onSelectionChange} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("grid")).not.toHaveAttribute("aria-multiselectable");
    const cells = screen.getAllByRole("gridcell");
    expect(cells).toHaveLength(4);
    for (const c of cells) {
      expect(c).not.toHaveAttribute("aria-selected");
      expect(c.querySelector("[tabindex]")).toBeNull();
    }
    fireEvent.click(cells[0]!);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.getByText("↗ Esterno")).toBeInTheDocument();
  });

  test("onOpen: prenotazione, esterno e conflitto aprono il dettaglio invece di selezionare", () => {
    const onOpen = vi.fn();
    renderWithApp(<CalendarGrid columns={columns} rows={rows} states={states} selected={new Set()} onSelectionChange={vi.fn()} onOpen={onOpen} />);
    fireEvent.click(screen.getAllByRole("button")[1]!);
    expect(onOpen).toHaveBeenCalledWith(cellKey("b", "1"), "external");
  });
});
