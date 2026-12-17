import { useState, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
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
import { StructureList } from "./StructureList/StructureList";
import { NoticeList } from "./NoticeList/NoticeList";
import { ResultCard } from "./ResultCard/ResultCard";
import { BottomNav } from "./BottomNav/BottomNav";
import { Icon } from "./Icon/Icon";
import { Screen } from "./Screen/Screen";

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

describe("BottomNav: footer", () => {
  // «Esci» usa la sessione: un QueryClient senza richieste basta
  const withQuery = (ui: ReactElement) => renderWithApp(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>{ui}</QueryClientProvider>);
  test("in fondo alla navigazione del gestore: il footer, poi «Esci» (#142)", () => {
    withQuery(<BottomNav variant="gestore" footer={<p>Piano</p>} />);
    const last = screen.getByRole("navigation").lastElementChild;
    expect(last).toContainElement(screen.getByText("Piano"));
    expect(last?.lastElementChild).toBe(screen.getByRole("button", { name: "Esci" }));
  });

  test("senza footer il gestore ha solo «Esci» in fondo; il giocatore niente in più", () => {
    const { container, unmount } = withQuery(<BottomNav variant="gestore" />);
    expect(container.querySelectorAll("nav > :not(a)")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Esci" })).toBeInTheDocument();
    unmount();
    const player = withQuery(<BottomNav variant="player" />);
    expect(player.container.querySelectorAll("nav > :not(a)")).toHaveLength(0);
  });
});

describe("Screen: slot pinned", () => {
  test("sta tra intestazione e contenuto, fuori dall'area che scorre", () => {
    renderWithApp(
      <Screen header={<header>Intestazione</header>} pinned={<p>Fissata</p>}>
        <p>Contenuto</p>
      </Screen>,
    );
    const pinned = screen.getByText("Fissata");
    expect(screen.getByRole("main")).not.toContainElement(pinned);
    expect(screen.getByText("Intestazione").compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pinned.compareDocumentPosition(screen.getByRole("main")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("senza pinned non c'è nessun involucro in più", () => {
    const { container } = renderWithApp(<Screen header={<header>Intestazione</header>}>x</Screen>);
    expect(container.firstElementChild?.children).toHaveLength(2);
  });
});

describe("Screen: slot notice", () => {
  test("sta tra intestazione e barre fissate, fuori da main, con lo stato sul contenitore", () => {
    renderWithApp(
      <Screen header={<header>Intestazione</header>} notice={<p>Avviso</p>} noticeState="alert" pinned={<p>Fissata</p>}>
        <p>Contenuto</p>
      </Screen>,
    );
    const notice = screen.getByText("Avviso");
    expect(screen.getByRole("main")).not.toContainElement(notice);
    expect(notice.parentElement).toHaveAttribute("data-state", "alert");
    expect(screen.getByText("Intestazione").compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(screen.getByText("Fissata")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("Icon: chevron-down", () => {
  test("è un'icona Lucide decorativa", () => {
    const { container } = renderWithApp(<Icon name="chevron-down" />);
    expect(container.querySelector("svg")).toHaveClass("lucide-chevron-down");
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

  test("con il periodo il prefisso in grassetto apre con il periodo, poi il campo", () => {
    const startsAt = new Date(2027, 11, 17, 14, 0).toISOString();
    const endsAt = new Date(2027, 11, 17, 15, 30).toISOString();
    renderWithApp(<NoticeList notices={[{ id: "p", text: "Docce guaste", startsAt, endsAt }, { id: "q", text: "3 luci su 4 spente", fieldName: "Campo 2", startsAt, endsAt }]} />);
    expect(screen.getByText(/^Ven 17 dic 2027 · 14:00–15:30:$/).tagName).toBe("STRONG");
    expect(screen.getByText(/^Ven 17 dic 2027 · 14:00–15:30 · Campo 2:$/).tagName).toBe("STRONG");
  });

  test("dentro la scheda di una struttura l'avviso sta in fondo, nello stesso riquadro", () => {
    renderWithApp(<StructureList items={[{ id: "a", title: "Circolo", checked: true, notices: [{ id: "1", text: "Docce guaste" }] }]} readOnly />);
    const card = screen.getByText("Circolo").closest("li")!.firstElementChild!;
    expect(card).toContainElement(screen.getByText("Docce guaste"));
    expect(card.lastElementChild).toContainElement(screen.getByRole("list", { name: "Avvisi attivi" }));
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

  test("Maiusc+freccia sposta il fuoco come sempre e aggiunge la cella di partenza e quella di arrivo", () => {
    const onChange = vi.fn();
    renderWithApp(
      <CalendarCells columns={columns} blocks={blocks} extent={extent} selected={new Set()} onSelectionChange={onChange} selectedColumns={new Set()} onColumnToggle={noop} disabledColumns={new Set()} excludedKeys={new Set()} endedKeys={new Set([slotKey(d2, "15:00")])} onColumnCellToggle={noop} />,
    );
    const first = screen.getByRole("button", { name: /Gio 12 14:00–14:30/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Gio 12 14:30–15:00/ }));
    expect([...onChange.mock.calls[0]![0]].sort()).toEqual([slotKey(d1, "14:00"), slotKey(d1, "14:30")]);
    // senza Maiusc non cambia nulla; la cella finita di arrivo non si aggiunge
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("button", { name: /Gio 12 14:30–15:00/ }), { key: "ArrowRight", shiftKey: true });
    expect([...onChange.mock.calls[1]![0]]).toEqual([slotKey(d1, "14:30")]);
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

  describe("trascinamento (#124)", () => {
    // griglia finta: i due giorni sono alti 8 righe da 30px, a partire da y = 100 (sotto la zona di scorrimento); nessun vuoto tra le righe
    const rowY = (row: number) => 100 + (row - 0.5) * 30;
    const colX = (col: number) => (col === 0 ? 50 : 160);
    const k = (day: string, start: string) => slotKey(day, start);

    afterEach(() => vi.restoreAllMocks());

    function setup(over: { selected?: string[]; ended?: string[]; days?: string[] } = {}) {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const day = this.dataset.day;
        const left = day === d2 ? 110 : 0;
        return (day ? { left, right: left + 100, top: 100, bottom: 340, width: 100, height: 240, x: left, y: 100 } : { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;
      });
      const onChange = vi.fn();
      const view = renderWithApp(
        <CalendarCells columns={columns} blocks={blocks} extent={extent} selected={new Set(over.selected ?? [])} onSelectionChange={onChange} selectedColumns={new Set(over.days ?? [])} onColumnToggle={noop} disabledColumns={new Set()} excludedKeys={new Set()} endedKeys={new Set(over.ended ?? [])} onColumnCellToggle={noop} />,
      );
      return { onChange, ...view };
    }
    const cell = (name: RegExp) => screen.getByRole("button", { name });

    // jsdom non conosce PointerEvent: l'evento è un MouseEvent col tipo del puntatore e quel che serve, definiti a mano
    function ptr(type: string, target: Element | Window, at: { x?: number; y?: number; kind?: string; id?: number; primary?: boolean; button?: number } = {}) {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x ?? 0, clientY: at.y ?? 0, button: at.button ?? 0 });
      Object.defineProperties(e, { pointerType: { value: at.kind ?? "mouse" }, pointerId: { value: at.id ?? 1 }, isPrimary: { value: at.primary ?? true } });
      fireEvent(target, e);
      return e;
    }

    test("mouse: premere, portarsi su un'altra cella e rilasciare sceglie il rettangolo, una sola volta; il click dopo non lo rimette in discussione", () => {
      const { onChange } = setup();
      const start = cell(/Gio 12 14:00–14:30/);
      ptr("pointerdown", start, { x: colX(0), y: rowY(1) });
      ptr("pointermove", window, { x: colX(1), y: rowY(3) });
      expect(onChange).not.toHaveBeenCalled();
      ptr("pointerup", window, { x: colX(1), y: rowY(3) });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect([...onChange.mock.calls[0]![0]].sort()).toEqual([k(d1, "14:00"), k(d1, "14:30"), k(d2, "15:00")].sort());
      fireEvent.click(cell(/Ven 13 15:00–15:30/));
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    test("mouse: premere e rilasciare sulla stessa cella è il tocco di sempre", () => {
      const { onChange } = setup();
      const start = cell(/Gio 12 14:00–14:30/);
      ptr("pointerdown", start, { x: colX(0), y: rowY(1) });
      ptr("pointermove", window, { x: colX(0) + 3, y: rowY(1) + 2 });
      ptr("pointerup", window, { x: colX(0), y: rowY(1) });
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.click(start);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect([...onChange.mock.calls[0]![0]]).toEqual([k(d1, "14:00")]);
    });

    test("partendo da una cella già scelta il gesto toglie", () => {
      const { onChange } = setup({ selected: [k(d1, "14:00"), k(d1, "14:30"), k(d2, "15:00")] });
      ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { x: colX(0), y: rowY(1) });
      ptr("pointermove", window, { x: colX(0), y: rowY(2) });
      ptr("pointerup", window, { x: colX(0), y: rowY(2) });
      expect([...onChange.mock.calls[0]![0]]).toEqual([k(d2, "15:00")]);
    });

    test("partendo da un evento il lato di partenza copre tutte le sue righe", () => {
      const { onChange } = setup();
      ptr("pointerdown", cell(/Gio 12 16:15–17:15/), { x: colX(0), y: rowY(6) });
      ptr("pointermove", window, { x: colX(1), y: rowY(3) });
      ptr("pointerup", window, { x: colX(1), y: rowY(3) });
      expect([...onChange.mock.calls[0]![0]].sort()).toEqual([k(d1, "16:00"), k(d2, "15:00")].sort());
    });

    describe("dito", () => {
      const touch = { kind: "touch" };
      test("muoversi di 10px prima della pressione lunga è scorrimento: nessuna selezione e il touchmove non si previene", () => {
        vi.useFakeTimers();
        try {
          const { onChange, container } = setup();
          ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { ...touch, x: colX(0), y: rowY(1) });
          ptr("pointermove", window, { ...touch, x: colX(0), y: rowY(1) + 10 });
          act(() => vi.advanceTimersByTime(400));
          ptr("pointermove", window, { ...touch, x: colX(1), y: rowY(3) });
          ptr("pointerup", window, { ...touch, x: colX(1), y: rowY(3) });
          const move = new Event("touchmove", { bubbles: true, cancelable: true });
          fireEvent(container.querySelector("[data-day]")!, move);
          expect(onChange).not.toHaveBeenCalled();
          expect(move.defaultPrevented).toBe(false);
        } finally {
          vi.useRealTimers();
        }
      });

      test("dopo 350 ms si trascina: il touchmove si previene e il rilascio sceglie il rettangolo", () => {
        vi.useFakeTimers();
        try {
          const { onChange, container } = setup();
          ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { ...touch, x: colX(0), y: rowY(1) });
          act(() => vi.advanceTimersByTime(349));
          expect(container.querySelector("[data-dragging]")).toBeNull();
          act(() => vi.advanceTimersByTime(1));
          // la cella di partenza cambia subito aspetto
          expect(cell(/Gio 12 14:00–14:30/)).toHaveAttribute("aria-pressed", "true");
          ptr("pointermove", window, { ...touch, x: colX(0), y: rowY(2) });
          const move = new Event("touchmove", { bubbles: true, cancelable: true });
          fireEvent(container.querySelector("[data-day]")!, move);
          expect(move.defaultPrevented).toBe(true);
          ptr("pointerup", window, { ...touch, x: colX(0), y: rowY(2) });
          expect([...onChange.mock.calls[0]![0]].sort()).toEqual([k(d1, "14:00"), k(d1, "14:30")].sort());
        } finally {
          vi.useRealTimers();
        }
      });

      test("pressione lunga e rilascio fermo: la cella cambia una sola volta, anche col click che segue", () => {
        vi.useFakeTimers();
        try {
          const { onChange } = setup();
          const start = cell(/Gio 12 14:00–14:30/);
          ptr("pointerdown", start, { ...touch, x: colX(0), y: rowY(1) });
          act(() => vi.advanceTimersByTime(400));
          ptr("pointerup", window, { ...touch, x: colX(0), y: rowY(1) });
          fireEvent.click(start);
          expect(onChange).toHaveBeenCalledTimes(1);
          expect([...onChange.mock.calls[0]![0]]).toEqual([k(d1, "14:00")]);
        } finally {
          vi.useRealTimers();
        }
      });

      test("rilasciare prima dei 350 ms è un tocco: ci pensa il click", () => {
        vi.useFakeTimers();
        try {
          const { onChange } = setup();
          const start = cell(/Gio 12 14:00–14:30/);
          ptr("pointerdown", start, { ...touch, x: colX(0), y: rowY(1) });
          act(() => vi.advanceTimersByTime(100));
          ptr("pointerup", window, { ...touch, x: colX(0), y: rowY(1) });
          act(() => vi.advanceTimersByTime(400));
          expect(onChange).not.toHaveBeenCalled();
          fireEvent.click(start);
          expect(onChange).toHaveBeenCalledTimes(1);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    test("Esc, pointercancel e un secondo dito scartano l'anteprima", () => {
      const { onChange, container } = setup();
      const drag = () => {
        ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { x: colX(0), y: rowY(1) });
        ptr("pointermove", window, { x: colX(1), y: rowY(3) });
        expect(container.querySelector("[data-dragging]")).not.toBeNull();
      };
      drag();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(container.querySelector("[data-dragging]")).toBeNull();
      ptr("pointerup", window, { x: colX(1), y: rowY(3) });
      drag();
      ptr("pointercancel", window, { x: colX(1), y: rowY(3) });
      expect(container.querySelector("[data-dragging]")).toBeNull();
      drag();
      ptr("pointerdown", window, { x: 5, y: 5, id: 2, primary: false, kind: "touch" });
      expect(container.querySelector("[data-dragging]")).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    });

    test("una cella finita nel rettangolo non entra; un giorno intero è saltato e non fa partire il gesto", () => {
      const ended = setup({ ended: [k(d1, "14:30")], days: [d2] });
      ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { x: colX(0), y: rowY(1) });
      ptr("pointermove", window, { x: colX(1), y: rowY(3) });
      ptr("pointerup", window, { x: colX(1), y: rowY(3) });
      expect([...ended.onChange.mock.calls[0]![0]]).toEqual([k(d1, "14:00")]);
      ended.unmount();

      const day = setup({ days: [d2] });
      ptr("pointerdown", cell(/Ven 13 15:00–15:30/), { x: colX(1), y: rowY(3) });
      ptr("pointermove", window, { x: colX(0), y: rowY(1) });
      expect(day.container.querySelector("[data-dragging]")).toBeNull();
      ptr("pointerup", window, { x: colX(0), y: rowY(1) });
      expect(day.onChange).not.toHaveBeenCalled();
    });

    test("un evento già finito non fa partire il gesto", () => {
      const { onChange, container } = setup({ ended: [k(d1, "16:00")] });
      ptr("pointerdown", cell(/Gio 12 16:15–17:15/), { x: colX(0), y: rowY(6) });
      ptr("pointermove", window, { x: colX(1), y: rowY(3) });
      expect(container.querySelector("[data-dragging]")).toBeNull();
      ptr("pointerup", window, { x: colX(1), y: rowY(3) });
      expect(onChange).not.toHaveBeenCalled();
    });

    test("un pulsante diverso dal principale del mouse non fa partire il gesto", () => {
      const { onChange, container } = setup();
      ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { x: colX(0), y: rowY(1), button: 2 });
      ptr("pointermove", window, { x: colX(1), y: rowY(3) });
      expect(container.querySelector("[data-dragging]")).toBeNull();
      ptr("pointerup", window, { x: colX(1), y: rowY(3) });
      expect(onChange).not.toHaveBeenCalled();
    });

    test("la perdita del fuoco della finestra scarta il gesto", () => {
      const { onChange, container } = setup();
      ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { x: colX(0), y: rowY(1) });
      ptr("pointermove", window, { x: colX(1), y: rowY(3) });
      expect(container.querySelector("[data-dragging]")).not.toBeNull();
      fireEvent.blur(window);
      expect(container.querySelector("[data-dragging]")).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    });

    test("il click legittimo dopo un trascinamento o dopo Esc non viene inghiottito; quello subito dopo il rilascio sì", () => {
      vi.useFakeTimers();
      try {
        const { onChange } = setup();
        const start = cell(/Gio 12 14:00–14:30/);
        const other = cell(/Ven 13 15:00–15:30/);
        // trascinamento: il click del rilascio è inghiottito, quello dopo no
        ptr("pointerdown", start, { x: colX(0), y: rowY(1) });
        ptr("pointermove", window, { x: colX(1), y: rowY(3) });
        ptr("pointerup", window, { x: colX(1), y: rowY(3) });
        fireEvent.click(other);
        expect(onChange).toHaveBeenCalledTimes(1);
        act(() => vi.advanceTimersByTime(1));
        fireEvent.click(other);
        expect(onChange).toHaveBeenCalledTimes(2);
        // Esc con il pulsante ancora premuto: la soppressione aspetta il rilascio, poi passa
        ptr("pointerdown", start, { x: colX(0), y: rowY(1) });
        ptr("pointermove", window, { x: colX(1), y: rowY(3) });
        fireEvent.keyDown(window, { key: "Escape" });
        act(() => vi.advanceTimersByTime(50));
        ptr("pointerup", window, { x: colX(1), y: rowY(3) });
        fireEvent.click(other);
        expect(onChange).toHaveBeenCalledTimes(2);
        act(() => vi.advanceTimersByTime(1));
        fireEvent.click(other);
        expect(onChange).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });

    test("dito: il click dopo il gesto è inghiottito una volta sola e la soppressione scade", () => {
      vi.useFakeTimers();
      try {
        const { onChange } = setup();
        const start = cell(/Gio 12 14:00–14:30/);
        const other = cell(/Ven 13 15:00–15:30/);
        const long = () => {
          ptr("pointerdown", start, { kind: "touch", x: colX(0), y: rowY(1) });
          act(() => vi.advanceTimersByTime(400));
          ptr("pointerup", window, { kind: "touch", x: colX(0), y: rowY(1) });
        };
        long();
        fireEvent.click(start);
        expect(onChange).toHaveBeenCalledTimes(1);
        // un secondo click, anche subito, non è più inghiottito
        fireEvent.click(other);
        expect(onChange).toHaveBeenCalledTimes(2);
        // il click che non arriva: dopo circa 450 ms il tocco seguente passa comunque
        long();
        act(() => vi.advanceTimersByTime(500));
        fireEvent.click(other);
        expect(onChange).toHaveBeenCalledTimes(4);
      } finally {
        vi.useRealTimers();
      }
    });

    test("il menu contestuale si previene solo col dito durante il gesto, mai col mouse", () => {
      vi.useFakeTimers();
      try {
        setup();
        const start = cell(/Gio 12 14:00–14:30/);
        ptr("pointerdown", start, { x: colX(0), y: rowY(1) });
        ptr("pointermove", window, { x: colX(1), y: rowY(3) });
        expect(fireEvent.contextMenu(start)).toBe(true);
        ptr("pointerup", window, { x: colX(1), y: rowY(3) });
        act(() => vi.advanceTimersByTime(1));
        ptr("pointerdown", start, { kind: "touch", x: colX(0), y: rowY(1) });
        expect(fireEvent.contextMenu(start)).toBe(false);
        act(() => vi.advanceTimersByTime(400));
        expect(fireEvent.contextMenu(start)).toBe(false);
        ptr("pointerup", window, { kind: "touch", x: colX(0), y: rowY(1) });
        act(() => vi.advanceTimersByTime(500));
        expect(fireEvent.contextMenu(start)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    test("smontando a metà gesto non restano ascoltatori né il ciclo di scorrimento", () => {
      vi.useFakeTimers();
      try {
        const cancel = vi.spyOn(window, "cancelAnimationFrame");
        const { onChange, unmount } = setup();
        ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { x: colX(0), y: rowY(1) });
        ptr("pointermove", window, { x: colX(1), y: rowY(3) });
        unmount();
        expect(cancel).toHaveBeenCalled();
        ptr("pointermove", window, { x: colX(1), y: rowY(4) });
        ptr("pointerup", window, { x: colX(1), y: rowY(4) });
        act(() => vi.advanceTimersByTime(100));
        expect(onChange).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    test("durante il gesto la griglia è «in trascinamento» e giorni e ore coperti sono segnati", () => {
      const { container } = setup();
      ptr("pointerdown", cell(/Gio 12 14:00–14:30/), { x: colX(0), y: rowY(1) });
      ptr("pointermove", window, { x: colX(1), y: rowY(3) });
      expect(container.querySelector("[data-dragging]")).not.toBeNull();
      expect(container.querySelectorAll("[data-in-range]")).toHaveLength(2 + 2); // due giorni; 14:00 e 15:00 (righe 1-3)
      expect(cell(/Gio 12 14:30–15:00/)).toHaveAttribute("aria-pressed", "true");
      ptr("pointerup", window, { x: colX(1), y: rowY(3) });
      expect(container.querySelector("[data-dragging]")).toBeNull();
      expect(container.querySelector("[data-in-range]")).toBeNull();
    });
  });
});
