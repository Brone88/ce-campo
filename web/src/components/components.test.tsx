import { useState } from "react";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { VIEW_OPTION_STATES } from "@cecampo/shared";
import { renderWithApp, testConfig } from "../test/helpers";
import { ActionButton } from "./ActionButton/ActionButton";
import { AppHeader } from "./AppHeader/AppHeader";
import { CalendarCells, slotKey, type CellBlock } from "./CalendarCells/CalendarCells";
import { CalendarGrid, cellKey, type CellState } from "./CalendarGrid/CalendarGrid";
import { Composer } from "./Composer/Composer";
import { ModeSelector } from "./ModeSelector/ModeSelector";
import { CheckField } from "./CheckField/CheckField";
import { FieldVisual } from "./FieldVisual/FieldVisual";
import { NoticeList } from "./NoticeList/NoticeList";
import { ResultCard } from "./ResultCard/ResultCard";

describe("AppHeader", () => {
  test("wordmark dal brand a runtime; nessun «CON …» per il giocatore", () => {
    renderWithApp(<AppHeader />);
    expect(screen.getByText("ServizioProva")).toBeInTheDocument();
    expect(screen.queryByText(/CON /)).toBeNull();
  });

  test("lo slot tabs è reso sotto la riga", () => {
    renderWithApp(<AppHeader tabs={<nav aria-label="Menu prova">voci</nav>} />);
    expect(screen.getByRole("navigation", { name: "Menu prova" })).toBeInTheDocument();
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
  test.each(VIEW_OPTION_STATES)("stato %s", (state) => {
    renderWithApp(<ResultCard state={state} title="Titolo" />);
    expect(screen.getByRole("article")).toHaveAttribute("data-state", state);
  });

  test("contatto in corso: etichetta annunciata e barra nascosta alle tecnologie assistive, anche con il visual", () => {
    const { container, unmount } = renderWithApp(<ResultCard state="pending" title="Titolo" progress={{ label: "Messaggio inviato · in attesa di risposta" }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Messaggio inviato · in attesa di risposta");
    expect(container.querySelector("[aria-hidden='true']")).not.toBeNull();
    unmount();
    renderWithApp(<ResultCard state="pending" title="Titolo" visual={{ footballType: 5, photoUrl: null }} progress={{ label: "Tentativo di chiamata n. 1" }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Tentativo di chiamata n. 1");
  });

  test("senza contatto in corso nessuna etichetta di avanzamento", () => {
    renderWithApp(<ResultCard state="pending" title="Titolo" />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("righe, conseguenze e campo del piede (#118): una riga per voce, il blocco con titolo e chiusa, il campo prima dei pulsanti", () => {
    renderWithApp(
      <ResultCard
        state="external"
        look="proposal"
        title="Chiusura del campo"
        lines={["Sab 12 dic 2026 · tutto il giorno", "Vale solo per questo campo."]}
        impact={{ title: "In questi orari c'è una prenotazione:", rows: ["#CC-7K4M · Campo 1"], foot: "Se confermi la annullo e avviso il giocatore." }}
        form={<input aria-label="Motivo" />}
      >
        <button type="button">Chiudi il campo</button>
      </ResultCard>,
    );
    const article = screen.getByRole("article");
    expect(screen.getByText("Sab 12 dic 2026 · tutto il giorno").tagName).toBe("P");
    expect(screen.getByText("Vale solo per questo campo.").tagName).toBe("P");
    expect(screen.getByText("In questi orari c'è una prenotazione:")).toBeInTheDocument();
    expect(screen.getByText("#CC-7K4M · Campo 1")).toBeInTheDocument();
    expect(screen.getByText("Se confermi la annullo e avviso il giocatore.")).toBeInTheDocument();
    const field = screen.getByLabelText("Motivo");
    const button = screen.getByRole("button", { name: "Chiudi il campo" });
    expect(field.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(article.className).not.toMatch(/external/);
  });

  test("con look l'aspetto non viene dallo stato: «closed» ha la classe dell'esito, «proposal» nessuna", () => {
    const { unmount } = renderWithApp(<ResultCard state="external" look="closed" title="Campo chiuso" />);
    expect(screen.getByRole("article").className).toMatch(/closed/);
    unmount();
    renderWithApp(<ResultCard state="external" title="Occupato" />);
    expect(screen.getByRole("article").className).toMatch(/external/);
  });

  test("rifiutato dal giocatore: etichetta «Rifiutato»", () => {
    renderWithApp(<ResultCard state="declined" title="Titolo" />);
    expect(screen.getByText("Rifiutato")).toBeInTheDocument();
  });

  test("motivo e domanda stanno nel piede, prima dei pulsanti; la domanda resta senza pulsanti", () => {
    const { unmount } = renderWithApp(
      <ResultCard state="unavailable" title="Titolo" note="Motivo: Campo allagato" question="Vuoi che cerchi un altro campo alla stessa ora?">
        <button type="button">Cerca un altro campo</button>
      </ResultCard>,
    );
    const note = screen.getByText("Motivo: Campo allagato");
    const question = screen.getByText("Vuoi che cerchi un altro campo alla stessa ora?");
    expect(note.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(question.compareDocumentPosition(screen.getByRole("button", { name: "Cerca un altro campo" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    renderWithApp(<ResultCard state="unavailable" title="Titolo" note="Motivo: Campo allagato" question="Vuoi che cerchi un altro campo alla stessa ora?" />);
    expect(screen.getByText("Vuoi che cerchi un altro campo alla stessa ora?")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("una card vecchia, senza motivo né domanda, mostra ancora i pulsanti", () => {
    renderWithApp(
      <ResultCard state="available" title="Titolo">
        <button type="button">Sì</button>
      </ResultCard>,
    );
    expect(screen.getByRole("button", { name: "Sì" })).toBeInTheDocument();
    expect(screen.getByRole("article").querySelectorAll("p")).toHaveLength(1);
  });

  test("con il visual il piede porta anche motivo e domanda", () => {
    renderWithApp(<ResultCard state="unavailable" title="Circolo" note="Motivo: X" question="Domanda?" visual={{ footballType: 8, photoUrl: null }} />);
    expect(screen.getByText("Motivo: X")).toBeInTheDocument();
    expect(screen.getByText("Domanda?")).toBeInTheDocument();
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

  const has = (el: HTMLElement, name: string) => new RegExp(`(^|[\\s_])${name}([\\s_]|$)`).test(el.className);

  test("danger applica la classe con primary e con secondary", () => {
    renderWithApp(
      <>
        <ActionButton danger>uno</ActionButton>
        <ActionButton variant="secondary" danger>
          due
        </ActionButton>
      </>,
    );
    expect(has(screen.getByRole("button", { name: "uno" }), "danger")).toBe(true);
    expect(has(screen.getByRole("button", { name: "due" }), "danger")).toBe(true);
    expect(has(screen.getByRole("button", { name: "due" }), "secondary")).toBe(true);
  });

  test("md è a tutta larghezza di suo; sm solo con block", () => {
    renderWithApp(
      <>
        <ActionButton>md</ActionButton>
        <ActionButton size="sm">sm</ActionButton>
        <ActionButton size="sm" block>
          smblock
        </ActionButton>
        <ActionButton size="xs">xs</ActionButton>
      </>,
    );
    expect(has(screen.getByRole("button", { name: "md" }), "block")).toBe(true);
    expect(has(screen.getByRole("button", { name: "sm" }), "block")).toBe(false);
    expect(has(screen.getByRole("button", { name: "sm" }), "sm")).toBe(true);
    expect(has(screen.getByRole("button", { name: "smblock" }), "block")).toBe(true);
    expect(has(screen.getByRole("button", { name: "xs" }), "block")).toBe(false);
  });

  test("href con download rende un <a download>", () => {
    renderWithApp(
      <ActionButton href="/file.csv" download>
        scarica
      </ActionButton>,
    );
    const a = screen.getByRole("link", { name: "scarica" });
    expect(a).toHaveAttribute("href", "/file.csv");
    expect(a).toHaveAttribute("download");
  });

  test("radio espone role e aria-checked", () => {
    renderWithApp(
      <ActionButton variant="radio" selected>
        scelta
      </ActionButton>,
    );
    expect(screen.getByRole("radio", { name: "scelta" })).toHaveAttribute("aria-checked", "true");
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

  test("textarea a una riga: Invio invia e svuota, Maiusc+Invio va a capo", () => {
    const fn = vi.fn();
    renderWithApp(<Composer onSubmit={fn} />);
    const box = screen.getByRole("textbox", { name: "Scrivi a AgenteProva…" });
    expect(box.tagName).toBe("TEXTAREA");
    expect(box).toHaveAttribute("rows", "1");
    expect(box).toHaveAttribute("enterkeyhint", "send");
    fireEvent.change(box, { target: { value: "prima riga" } });
    expect(fireEvent.keyDown(box, { key: "Enter", shiftKey: true })).toBe(true);
    expect(fn).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "prima riga\nseconda" } });
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
    expect(fn).toHaveBeenCalledWith("prima riga\nseconda");
    expect(box).toHaveValue("");
  });

  test("Invio a testo vuoto o disabilitato non invia", () => {
    const fn = vi.fn();
    renderWithApp(
      <>
        <Composer onSubmit={fn} placeholder="Vuoto" />
        <Composer onSubmit={fn} placeholder="Spento" disabled />
      </>,
    );
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Vuoto" }), { key: "Enter" });
    const off = screen.getByRole("textbox", { name: "Spento" });
    fireEvent.change(off, { target: { value: "ciao" } });
    fireEvent.keyDown(off, { key: "Enter" });
    expect(fn).not.toHaveBeenCalled();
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

  test("selezione multipla, anche degli slot occupati (esterno compreso)", () => {
    renderWithApp(<Harness />);
    const cells = screen.getAllByRole("button");
    fireEvent.click(cells[0]!);
    fireEvent.click(cells[2]!);
    fireEvent.click(cells[1]!);
    expect(cells[0]).toHaveAttribute("aria-pressed", "true");
    expect(cells[2]).toHaveAttribute("aria-pressed", "true");
    expect(cells[1]).toHaveAttribute("aria-pressed", "true");
  });

  test("ogni stato occupato si seleziona con clic, Spazio e Invio e tiene il proprio simbolo", async () => {
    const user = userEvent.setup();
    const occupied: CellState[] = ["service", "external", "closed", "conflict"];
    const cols = occupied.map((s) => ({ id: s, label: s }));
    const one = [{ id: "1", label: "10:00" }];
    const st: Record<string, CellState> = { ...Object.fromEntries(occupied.map((s) => [cellKey(s, "1"), s])) };
    function H() {
      const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
      return <CalendarGrid columns={cols} rows={one} states={st} selected={sel} onSelectionChange={setSel} />;
    }
    renderWithApp(<H />);
    for (const s of occupied) {
      const cell = screen.getByRole("button", { name: new RegExp(`^${s} 10:00`) });
      const glyph = cell.textContent;
      expect(cell).toHaveAttribute("aria-disabled", "false");
      fireEvent.click(cell);
      expect(cell).toHaveAttribute("aria-pressed", "true");
      expect(cell.querySelector("svg")).toBeNull();
      expect(cell.textContent).toBe(glyph);
      fireEvent.click(cell);
      expect(cell).toHaveAttribute("aria-pressed", "false");
      cell.focus();
      await user.keyboard(" ");
      expect(cell).toHaveAttribute("aria-pressed", "true");
      await user.keyboard("{Enter}");
      expect(cell).toHaveAttribute("aria-pressed", "false");
    }
  });

  test("la legenda ha sette stati e «✓ Disponibile» al posto di verificato e affidato", () => {
    renderWithApp(<CalendarGrid columns={columns} rows={rows} states={{}} />);
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toHaveLength(7);
    expect(items).toContain("✓ Disponibile");
    expect(items.join(" ")).not.toMatch(/Verificato|Affidato/);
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

  describe("intestazione di colonna come pulsante (chiusura della struttura)", () => {
    function DayHarness({ endedKeys }: { endedKeys?: ReadonlySet<string> }) {
      const [days, setDays] = useState<ReadonlySet<string>>(new Set());
      const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
      const dayStates: Record<string, CellState> = { [cellKey("a", "1")]: "open", [cellKey("a", "2")]: "service", [cellKey("b", "1")]: "closed" };
      return (
        <CalendarGrid
          columns={columns}
          rows={rows}
          states={dayStates}
          selectedColumns={days}
          excludedKeys={excluded}
          endedKeys={endedKeys}
          onColumnToggle={(id) => {
            // come la pagina: un giorno parziale torna intero, poi si toglie
            if (days.has(id) && [...excluded].some((k) => k.startsWith(`${id}|`))) setExcluded(new Set([...excluded].filter((k) => !k.startsWith(`${id}|`))));
            else setDays((cur) => new Set(cur.has(id) ? [...cur].filter((x) => x !== id) : [...cur, id]));
          }}
          onColumnCellToggle={(key) => setExcluded((cur) => new Set(cur.has(key) ? [...cur].filter((x) => x !== key) : [...cur, key]))}
        />
      );
    }

    test("il pulsante porta aria-pressed e l'etichetta del giorno; il clic lo attiva e dà l'anello a ogni cella", () => {
      renderWithApp(<DayHarness />);
      const head = screen.getByRole("button", { name: "A: tutto il giorno" });
      expect(head).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(head);
      expect(head).toHaveAttribute("aria-pressed", "true");
      const cells = screen.getAllByRole("gridcell");
      // le celle vanno per riga: la colonna A è la prima e la terza
      expect(cells.map((c) => c.getAttribute("aria-selected"))).toEqual(["true", "false", "true", "false"]);
      // un solo tab stop in tutta la griglia, intestazioni comprese
      expect(screen.getAllByRole("button").filter((b) => b.tabIndex === 0)).toHaveLength(1);
    });

    test("tastiera: ArrowUp dalla prima riga raggiunge l'intestazione, ArrowDown torna, Spazio attiva", async () => {
      const user = userEvent.setup();
      renderWithApp(<DayHarness />);
      const first = screen.getByRole("button", { name: "A 10:00 Disponibile" });
      first.focus();
      fireEvent.keyDown(first, { key: "ArrowUp" });
      const head = screen.getByRole("button", { name: "A: tutto il giorno" });
      expect(document.activeElement).toBe(head);
      expect(head.tabIndex).toBe(0);
      fireEvent.keyDown(head, { key: "ArrowRight" });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "B: tutto il giorno" }));
      fireEvent.keyDown(document.activeElement!, { key: "Home" });
      expect(document.activeElement).toBe(head);
      await user.keyboard(" ");
      expect(head).toHaveAttribute("aria-pressed", "true");
      fireEvent.keyDown(head, { key: "ArrowDown" });
      expect(document.activeElement).toBe(first);
    });

    test("in un giorno selezionato ogni cella si toglie e si rimette (niente dettaglio); il segno c'è solo sugli stati liberi", () => {
      renderWithApp(<DayHarness />);
      fireEvent.click(screen.getByRole("button", { name: "A: tutto il giorno" }));
      const verified = screen.getByRole("button", { name: "A 10:00 Disponibile" });
      const booked = screen.getByRole("button", { name: /A 11:00/ });
      expect(verified.querySelector("svg")).not.toBeNull();
      expect(booked.querySelector("svg")).toBeNull();
      expect(booked).toHaveAttribute("aria-disabled", "false");
      fireEvent.click(booked);
      // la cella esclusa non ha anello né segno, e la sua cella di griglia non è selezionata
      expect(booked).toHaveAttribute("aria-pressed", "false");
      expect(booked.closest("[role=gridcell]")).toHaveAttribute("aria-selected", "false");
      fireEvent.click(verified);
      expect(verified).toHaveAttribute("aria-pressed", "false");
      expect(verified.querySelector("svg")).toBeNull();
      expect(verified).toHaveTextContent("✓");
      // un altro tocco la rimette dentro
      fireEvent.click(verified);
      expect(verified).toHaveAttribute("aria-pressed", "true");
      expect(verified.querySelector("svg")).not.toBeNull();
    });

    test("giorno parziale: l'intestazione è «mixed»; un tocco riseleziona il giorno intero, il successivo lo toglie", () => {
      renderWithApp(<DayHarness />);
      const head = screen.getByRole("button", { name: "A: tutto il giorno" });
      fireEvent.click(head);
      expect(head).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(screen.getByRole("button", { name: "A 10:00 Disponibile" }));
      expect(head).toHaveAttribute("aria-pressed", "mixed");
      fireEvent.click(head);
      expect(head).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "A 10:00 Disponibile" })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(head);
      expect(head).toHaveAttribute("aria-pressed", "false");
    });

    test("celle finite di un giorno selezionato: non si toccano e tengono l'anello", () => {
      renderWithApp(<DayHarness endedKeys={new Set([cellKey("a", "1")])} />);
      fireEvent.click(screen.getByRole("button", { name: "A: tutto il giorno" }));
      const ended = screen.getByRole("button", { name: "A 10:00 Disponibile" });
      expect(ended).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(ended);
      expect(ended).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "A: tutto il giorno" })).toHaveAttribute("aria-pressed", "true");
    });

    test("giorni disabilitati: il pulsante non attiva", () => {
      const onColumnToggle = vi.fn();
      renderWithApp(<CalendarGrid columns={columns} rows={rows} states={{}} onColumnToggle={onColumnToggle} disabledColumns={new Set(["a"])} />);
      const head = screen.getByRole("button", { name: "A: tutto il giorno" });
      expect(head).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(head);
      expect(onColumnToggle).not.toHaveBeenCalled();
    });

    test("senza onColumnToggle, e in sola lettura, l'intestazione resta un testo", () => {
      const { unmount } = renderWithApp(<CalendarGrid columns={columns} rows={rows} states={{}} />);
      expect(screen.queryByRole("button", { name: /tutto il giorno/ })).toBeNull();
      expect(screen.getAllByRole("columnheader").some((h) => h.querySelector("button"))).toBe(false);
      unmount();
      renderWithApp(<CalendarGrid columns={columns} rows={rows} states={{}} readOnly onColumnToggle={vi.fn()} />);
      expect(screen.queryAllByRole("button")).toHaveLength(0);
    });
  });
});

describe("FieldVisual", () => {
  test("senza foto: «7 vs 7» e fondo del formato", () => {
    const { container } = renderWithApp(<FieldVisual variant="row" footballType={7} />);
    expect(screen.getByText("7 vs 7")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect((container.firstElementChild as HTMLElement).className).toContain("f7");
  });

  test("con foto: l'immagine, senza etichetta; se non si carica torna il segnaposto", () => {
    const { container } = renderWithApp(<FieldVisual variant="row" footballType={7} photoUrl="/api/fields/a/photo?v=1" />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toContain("/api/fields/a/photo?v=1");
    expect(screen.queryByText("7 vs 7")).toBeNull();
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("7 vs 7")).toBeInTheDocument();
  });

  test("il segno del preferito c'è solo nella riga ed è leggibile", () => {
    const first = renderWithApp(<FieldVisual variant="row" footballType={5} preferred />);
    expect(screen.getByRole("img", { name: "Campo preferito" })).toBeInTheDocument();
    first.unmount();
    renderWithApp(<FieldVisual variant="preview" footballType={5} preferred />);
    expect(screen.queryByRole("img", { name: "Campo preferito" })).toBeNull();
  });
});

describe("FieldVisual list", () => {
  test("campo ed etichetta del formato, numero d'ordine a due cifre nascosto ai lettori di schermo", () => {
    const { container } = renderWithApp(<FieldVisual variant="list" footballType={8} order={3} />);
    expect(screen.getByText("8 vs 8")).toBeInTheDocument();
    const order = screen.getByText("03");
    expect(order).toHaveAttribute("aria-hidden", "true");
    expect((container.firstElementChild as HTMLElement).className).toContain("list");
    expect((container.firstElementChild as HTMLElement).className).toContain("f8");
  });

  test("con foto: l'immagine e il numero sopra; senza order nessun badge", () => {
    const { container } = renderWithApp(<FieldVisual variant="list" footballType={8} photoUrl="/api/fields/a/photo?v=1" order={12} />);
    expect(container.querySelector("img")).not.toBeNull();
    expect(screen.getByText("12")).toBeInTheDocument();
    const other = renderWithApp(<FieldVisual variant="list" footballType={8} />);
    expect(other.container.querySelector("[data-football-type='8']")).not.toHaveTextContent(/\d\d$/); // nessun badge
  });

  test("order è solo della variante list", () => {
    renderWithApp(<FieldVisual variant="row" footballType={8} order={3} />);
    expect(screen.queryByText("03")).toBeNull();
  });
});

describe("CheckField", () => {
  test("etichetta, nota e cambio di stato", () => {
    const fn = vi.fn();
    renderWithApp(<CheckField checked={false} onChange={fn} label="Etichetta" hint="Nota" />);
    expect(screen.getByLabelText("Etichetta")).not.toBeChecked();
    expect(screen.getByRole("checkbox")).toHaveAccessibleDescription("Nota");
    // la nota sta dietro l'icona info: non è visibile
    expect(screen.getByRole("button", { name: "Informazioni" })).toBeInTheDocument();
    expect(screen.getByText("Nota")).not.toBeVisible();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(fn).toHaveBeenCalledWith(true);
  });
});

describe("ResultCard con visual", () => {
  test("mostra il visual del formato accanto ai testi e tiene le azioni nel piede", () => {
    renderWithApp(
      <ResultCard state="available" title="Circolo" visual={{ footballType: 8, photoUrl: null }}>
        <button type="button">Sì</button>
      </ResultCard>,
    );
    expect(screen.getByRole("article")).toHaveTextContent("8 vs 8");
    expect(screen.getByRole("heading", { name: "Circolo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sì" })).toBeInTheDocument();
  });

  test("senza visual il markup resta quello di sempre", () => {
    renderWithApp(<ResultCard state="available" title="Circolo" />);
    expect(screen.getByRole("article")).not.toHaveTextContent("vs");
    expect(screen.getByRole("article").firstElementChild?.tagName).toBe("P");
  });
});

describe("NoticeList", () => {
  const items = [
    { id: "1", text: "Parcheggio chiuso" },
    { id: "2", text: "3 luci su 4 spente", fieldName: "Campo 2" },
    { id: "3", text: "Docce fredde", fieldName: "Campo 1" },
    { id: "4", text: "Cancello rotto" },
  ];

  test("senza avvisi non rende nulla", () => {
    const { container } = renderWithApp(<NoticeList notices={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  test("avviso di campo con il nome in grassetto, avviso di struttura senza prefisso", () => {
    renderWithApp(<NoticeList notices={items.slice(0, 2)} />);
    expect(screen.getByRole("list", { name: "Avvisi attivi" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Campo 2:").tagName).toBe("STRONG");
    expect(screen.getByText("Parcheggio chiuso").textContent).toBe("Parcheggio chiuso");
  });

  test("max: oltre il massimo una riga «+N altri avvisi», «+1 altro avviso» per uno solo", () => {
    const { unmount } = renderWithApp(<NoticeList notices={items} max={2} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("+2 altri avvisi")).toBeInTheDocument();
    expect(screen.queryByText("Docce fredde")).toBeNull();
    unmount();
    renderWithApp(<NoticeList notices={items} max={3} />);
    expect(screen.getByText("+1 altro avviso")).toBeInTheDocument();
  });

  test("labelledBy sostituisce l'etichetta", () => {
    renderWithApp(
      <>
        <h2 id="titolo">Avvisi attivi</h2>
        <NoticeList notices={items.slice(0, 1)} labelledBy="titolo" />
      </>,
    );
    const list = screen.getByRole("list");
    expect(list).toHaveAttribute("aria-labelledby", "titolo");
    expect(list).not.toHaveAttribute("aria-label");
  });
});

describe("ResultCard: avvisi attivi per stato", () => {
  const notices = [{ id: "1", text: "Parcheggio chiuso" }];
  test.each(["pending", "available", "booked", "conflict"] as const)("stato %s: gli avvisi si vedono", (state) => {
    renderWithApp(<ResultCard state={state} title="Titolo" notices={notices} />);
    expect(screen.getByText("Parcheggio chiuso")).toBeInTheDocument();
  });
  test.each(["unavailable", "lost", "declined", "external"] as const)("stato %s: nessun avviso", (state) => {
    renderWithApp(<ResultCard state={state} title="Titolo" notices={notices} />);
    expect(screen.queryByText("Parcheggio chiuso")).toBeNull();
  });
});

describe("CalendarCells", () => {
  const columns = [
    { id: "2026-11-12", label: "Gio 12", name: "Giovedì 12 novembre" },
    { id: "2026-11-13", label: "Ven 13", name: "Venerdì 13 novembre" },
  ];
  const d1 = "2026-11-12";
  const d2 = "2026-11-13";
  // estensione 14:00–18:00 = 8 righe; una prenotazione non allineata (16:15–17:15) copre 16:00–17:30
  const blocks: CellBlock[] = [
    { key: slotKey(d1, "14:00"), day: d1, row: 1, rows: 1, state: "open", times: { start: 840, end: 870 } },
    { key: slotKey(d1, "14:30"), day: d1, row: 2, rows: 1, state: "unknown", times: { start: 870, end: 900 } },
    { key: slotKey(d1, "16:00"), day: d1, row: 5, rows: 3, state: "service", code: "CC-1", times: { start: 975, end: 1035 } },
    { key: slotKey(d2, "15:00"), day: d2, row: 3, rows: 1, state: "unknown", times: { start: 900, end: 930 } },
  ];
  const noop = () => undefined;
  const extent = { from: 840, to: 1080 };

  function Harness({ onDay = noop, from = 840 }: { onDay?: (id: string) => void; from?: number }) {
    const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
    return (
      <CalendarCells
        columns={columns}
        blocks={blocks}
        extent={{ from, to: 1080 }}
        selected={sel}
        onSelectionChange={setSel}
        selectedColumns={new Set()}
        onColumnToggle={onDay}
        disabledColumns={new Set()}
        excludedKeys={new Set()}
        endedKeys={new Set()}
        onColumnCellToggle={noop}
      />
    );
  }

  test("un gruppo per giorno, celle pulsante con orari veri, ore piene scritte e legenda a sette voci", () => {
    const { container } = renderWithApp(<Harness />);
    expect(screen.getAllByRole("group")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Gio 12 14:00–14:30 Disponibile" })).toBeInTheDocument();
    // l'evento ha gli orari veri nell'etichetta, non quelli delle celle
    expect(screen.getByRole("button", { name: /^Gio 12 16:15–17:15 / })).toHaveAttribute("data-rows", "3");
    // due righe per ora: 14:00, 15:00, 16:00, 17:00, mai le mezz'ore
    const hours = [...container.querySelectorAll("ol > li")].map((li) => li.textContent);
    expect(hours).toEqual(["14:00", "15:00", "16:00", "17:00"]);
    expect(screen.getAllByRole("listitem").filter((li) => li.className.includes("legendItem"))).toHaveLength(7);
  });

  test("righe e span: la cella alla sua riga, l'evento su tre righe", () => {
    renderWithApp(<Harness />);
    expect(screen.getByRole("button", { name: /Gio 12 14:30–15:00/ })).toHaveStyle({ gridRow: "2 / span 1" });
    expect(screen.getByRole("button", { name: /Gio 12 16:15–17:15/ })).toHaveStyle({ gridRow: "5 / span 3" });
  });

  test("estensione che parte alla mezz'ora: la prima mezz'ora ha la sua etichetta", () => {
    const { container } = renderWithApp(<Harness from={870} />);
    const hours = [...container.querySelectorAll("ol > li")].map((li) => li.textContent);
    expect(hours).toEqual(["14:30", "15:00", "16:00", "17:00"]);
  });

  test("ogni cella e ogni evento si sceglie", () => {
    renderWithApp(<Harness />);
    const open = screen.getByRole("button", { name: /Gio 12 14:00–14:30/ });
    fireEvent.click(open);
    expect(open).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(open);
    expect(open).toHaveAttribute("aria-pressed", "false");
    const event = screen.getByRole("button", { name: /Gio 12 16:15–17:15/ });
    fireEvent.click(event);
    expect(event).toHaveAttribute("aria-pressed", "true");
  });

  test("tastiera: un solo tab stop; su e giù nel giorno, ai lati il giorno accanto sulla stessa riga, su dal primo va all'intestazione", () => {
    renderWithApp(<Harness />);
    const all = screen.getAllByRole("button").filter((b) => b.hasAttribute("aria-pressed"));
    expect(all.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    const first = screen.getByRole("button", { name: /Gio 12 14:00–14:30/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Gio 12 14:30–15:00/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    // la riga 2 non ha un blocco venerdì che la contenga: il più vicino è quello delle 15:00 (riga 3)
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Ven 13 15:00–15:30/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Gio 12 14:30–15:00/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Giovedì 12 novembre: tutto il giorno" }));
  });

  test("un giorno intero cerchia ogni cella e ogni evento", () => {
    renderWithApp(
      <CalendarCells columns={columns} blocks={blocks} extent={extent} selected={new Set()} onSelectionChange={noop} selectedColumns={new Set([d1])} onColumnToggle={noop} disabledColumns={new Set()} excludedKeys={new Set()} endedKeys={new Set()} onColumnCellToggle={noop} />,
    );
    expect(screen.getByRole("button", { name: /Gio 12 14:30–15:00/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Gio 12 16:15–17:15/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Ven 13 15:00–15:30/ })).toHaveAttribute("aria-pressed", "false");
  });

  test("una cella libera già finita non si sceglie", () => {
    const onChange = vi.fn();
    renderWithApp(
      <CalendarCells columns={columns} blocks={blocks} extent={extent} selected={new Set()} onSelectionChange={onChange} selectedColumns={new Set()} onColumnToggle={noop} disabledColumns={new Set()} excludedKeys={new Set()} endedKeys={new Set([slotKey(d1, "14:00")])} onColumnCellToggle={noop} />,
    );
    const cell = screen.getByRole("button", { name: /Gio 12 14:00–14:30/ });
    expect(cell).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(cell);
    expect(onChange).not.toHaveBeenCalled();
  });
});
