import type { ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AppConfig, ChatAction, ChatWidget } from "@cecampo/shared";
import { ToastProvider } from "../components/Toast/Toast";
import { StaticConfigProvider } from "../config/ConfigProvider";
import { Account } from "../pages/player/Account";
import { Position } from "../pages/player/Position";
import { SearchProgress } from "../pages/player/SearchProgress";
import { SearchForm } from "../pages/player/SearchForm";
import { testConfig } from "../test/helpers";
import { CHAT_KEY, ChatView } from "./chat/ChatView";
import { WidgetView } from "./chat/WidgetView";
import { Row } from "../components/Row/Row";
import { loadDraft, saveDraft } from "./draft";
import { dayOf, rangeOf, timeOf } from "./format";
import { ensurePushSubscription } from "./push";
import { RequireAccess } from "./session";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function renderApp(ui: ReactElement, opts: { route?: string; path?: string; config?: AppConfig; state?: unknown } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={opts.config ?? testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: opts.route ?? "/", state: opts.state }]}>
            <Routes>
              <Route path={opts.path ?? "*"} element={ui} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return Object.assign(r, { qc });
}

type Handler = (url: string, init?: RequestInit) => unknown;
function stubFetch(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const out = handler(url, init);
    if (out instanceof Response) return out;
    if (out === undefined) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    return new Response(JSON.stringify(out), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("WidgetView: ogni tipo di widget", () => {
  const act = { id: "a1", label: "Azione uno", variant: "primary" as const, action: { type: "command" as const, command: "authorize_search" as const } };
  const widgets: Array<[ChatWidget, string]> = [
    [{ type: "actions", actions: [act] }, "Azione uno"],
    [{ type: "result_card", state: "available", title: "Sporting Club", subtitle: "Campo 5", details: ["Ven 30"], priceCents: 10000, actions: [act] }, "Sporting Club"],
    [
      {
        type: "recap",
        title: "Prima di partire",
        subtitle: "Sottotitolo",
        recapId: "r1",
        mode: { question: "Come vuoi prenotare?", value: "auto", editable: true, options: [{ ...act, id: "m1", label: "Automatica", selected: true }, { ...act, id: "m2", label: "Scelta manuale", selected: false }], description: "Descrizione modalità", scopeNote: "Solo questa ricerca" },
        rows: [{ indicator: "01", title: "Riga recap" }],
        infoNote: "Nota recap",
        actions: [act],
      },
      "Riga recap",
    ],
    [
      {
        type: "structure_picker",
        title: "Vuoi valutare anche queste alternative?",
        items: [
          { structureId: uuid(1), title: "Antistadio", checked: true, locked: true },
          { structureId: uuid(2), title: "Sporting", checked: true },
        ],
        action: { ...act, id: "p1", label: "Sì, valutale" },
      },
      "Vuoi valutare anche queste alternative?",
    ],
    [
      {
        type: "search_confirm",
        recapId: "r1",
        title: "Prima di partire",
        rows: [{ indicator: "01", title: "Riga conferma" }],
        checkbox: { label: "Prenotazione automatica", checked: false, editable: true },
        statement: "La prenotazione avverrà in manuale. Va bene?",
        action: { ...act, id: "c1", label: "Avvia ricerca disponibilità" },
      },
      "Riga conferma",
    ],
    [{ type: "rows", title: "Titolo righe", rows: [{ indicator: "01", title: "Riga uno" }] }, "Riga uno"],
    [{ type: "fields", items: [{ label: "Campo", value: "Valore campo" }] }, "Valore campo"],
    [{ type: "info", text: "Testo informativo" }, "Testo informativo"],
    [{ type: "transcript", label: "Trascrizione", text: "Venerdì alle 21", actions: [act] }, "Venerdì alle 21"],
    [
      {
        type: "interval_picker",
        title: "Intervallo occupato",
        subtitle: "Venerdì · 20:00–23:00",
        checkId: uuid(1),
        from: "2026-10-30T18:00:00.000Z",
        to: "2026-10-30T21:00:00.000Z",
        reasons: [{ value: "external", label: "Prenotazione esterna", selected: true }, { value: "other", label: "Altro", selected: false }],
        actions: [act],
      },
      "Prenotazione esterna",
    ],
    [{ type: "timeline", title: "Cronologia", items: [{ time: "15:00", title: "Disponibilità verificata" }] }, "Disponibilità verificata"],
  ];

  test.each(widgets)("%j", (widget, text) => {
    const onAction = vi.fn();
    renderApp(<WidgetView widget={widget} onAction={onAction} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  describe("scheda di chiusura (#118)", () => {
    const go: ChatAction = { id: "go", label: "Chiudi il campo", variant: "primary", action: { type: "command", command: "closure_confirm" } };
    const no: ChatAction = { id: "no", label: "Annulla", variant: "ghost", action: { type: "command", command: "proposal_cancel" } };
    const proposal = (over: Record<string, unknown> = {}): ChatWidget => ({
      type: "result_card",
      state: "external",
      look: "proposal",
      statusLabel: "Chiuso",
      title: "Chiusura del campo",
      subtitle: "Campo 1",
      details: ["Sab 12 dic 2026 · tutto il giorno", "Vale solo per questo campo.", "Motivo per il giocatore: «Chiusura»"],
      question: "Se vuoi, scrivimi un motivo per i giocatori: è facoltativo, puoi anche confermare così.",
      lines: ["Sab 12 dic 2026 · tutto il giorno", "Vale solo per questo campo."],
      impact: { title: "In questi orari c'è una prenotazione:", rows: ["#CC-7K4M · Campo 1"], foot: "Se confermi la annullo e avviso il giocatore." },
      noteInput: { label: "Motivo (facoltativo)", placeholder: "Ferie", maxLength: 300 },
      actions: [go, no],
      ...over,
    } as ChatWidget);

    test("righe, conseguenze, campo del motivo e pulsanti nella scheda; dettagli e domanda nascosti", () => {
      renderApp(<WidgetView widget={proposal()} onAction={vi.fn()} />);
      expect(screen.getByText("Vale solo per questo campo.")).toBeInTheDocument();
      expect(screen.getByText("In questi orari c'è una prenotazione:")).toBeInTheDocument();
      expect(screen.getByLabelText("Motivo (facoltativo)")).toHaveAttribute("placeholder", "Ferie");
      expect(screen.getByLabelText("Motivo (facoltativo)")).toHaveAttribute("maxlength", "300");
      expect(screen.getByRole("button", { name: "Chiudi il campo" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Annulla" })).toBeInTheDocument();
      expect(screen.queryByText(/Motivo per il giocatore/)).toBeNull();
      expect(screen.queryByText(/Se vuoi, scrivimi un motivo/)).toBeNull();
      expect(screen.getByText("Chiuso")).toBeInTheDocument();
    });

    test("il campo parte dal motivo già dato in chat e il tocco manda quello scritto dall'utente", () => {
      const onAction = vi.fn();
      renderApp(<WidgetView widget={proposal({ noteInput: { label: "Motivo (facoltativo)", maxLength: 300, value: "Ferie" } })} onAction={onAction} />);
      const box = screen.getByLabelText("Motivo (facoltativo)") as HTMLTextAreaElement;
      expect(box.value).toBe("Ferie");
      fireEvent.change(box, { target: { value: "Manutenzione" } });
      fireEvent.click(screen.getByRole("button", { name: "Chiudi il campo" }));
      expect(onAction).toHaveBeenCalledWith(go, { note: "Manutenzione" }, undefined);
    });

    test("campo svuotato: il tocco manda note vuota; durante l'invio il campo è disabilitato", () => {
      const onAction = vi.fn();
      const { unmount } = renderApp(<WidgetView widget={proposal({ noteInput: { label: "Motivo (facoltativo)", maxLength: 300, value: "Ferie" } })} onAction={onAction} />);
      fireEvent.change(screen.getByLabelText("Motivo (facoltativo)"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Chiudi il campo" }));
      expect(onAction).toHaveBeenCalledWith(go, { note: "" }, undefined);
      unmount();
      renderApp(<WidgetView widget={proposal()} onAction={onAction} disabled />);
      expect(screen.getByLabelText("Motivo (facoltativo)")).toBeDisabled();
    });

    test("l'info con inCard non si mostra; senza inCard sì", () => {
      const { unmount } = renderApp(<WidgetView widget={{ type: "info", text: "In questi orari c'è una prenotazione:", inCard: true }} onAction={vi.fn()} />);
      expect(screen.queryByText("In questi orari c'è una prenotazione:")).toBeNull();
      unmount();
      renderApp(<WidgetView widget={{ type: "info", text: "In questi orari c'è una prenotazione:" }} onAction={vi.fn()} />);
      expect(screen.getByText("In questi orari c'è una prenotazione:")).toBeInTheDocument();
    });

    test("scheda di un'app vecchia (senza lines né noteInput): dettagli e domanda come prima, nessun campo", () => {
      renderApp(<WidgetView widget={proposal({ look: undefined, lines: undefined, impact: undefined, noteInput: undefined })} onAction={vi.fn()} />);
      expect(screen.getByText(/Motivo per il giocatore/)).toBeInTheDocument();
      expect(screen.getByText(/Se vuoi, scrivimi un motivo/)).toBeInTheDocument();
      expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    });

    test("esito: look closed, dettagli con il motivo scritto", () => {
      const rows = ["Sab 12 dic 2026 · tutto il giorno", "Motivo per il giocatore: «Manutenzione»"];
      renderApp(<WidgetView widget={{ type: "result_card", state: "external", look: "closed", statusLabel: "Chiuso", title: "Campo chiuso", subtitle: "Campo 1", details: rows, lines: rows }} onAction={vi.fn()} />);
      expect(screen.getByRole("article").className).toMatch(/closed/);
      expect(screen.getByText("Campo 1")).toBeInTheDocument();
      // una riga per voce, non unite con « · »
      expect(screen.getByText("Motivo per il giocatore: «Manutenzione»")).toBeInTheDocument();
    });

    test("proposta già usata (noteInput tolto dalla cronologia): né campo né domanda in sola lettura", () => {
      renderApp(<WidgetView widget={proposal({ noteInput: undefined, actions: undefined })} onAction={vi.fn()} />);
      expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
      expect(screen.queryByText(/Se vuoi, scrivimi un motivo/)).toBeNull();
    });
  });

  test("recap in chat: con visual mostra foto o segnaposto e il numero; senza, il numero di sempre", () => {
    const base = widgets.find(([x]) => x.type === "recap")![0] as Extract<ChatWidget, { type: "recap" }>;
    const w: ChatWidget = {
      ...base,
      rows: [
        { indicator: "01", title: "Con foto", visual: { footballType: 7, photoUrl: "/api/fields/a/photo?v=1" } },
        { indicator: "02", title: "Segnaposto", visual: { footballType: 7, photoUrl: null } },
        { indicator: "03", title: "Vecchio widget" },
      ],
    };
    const { container } = renderApp(<WidgetView widget={w} onAction={vi.fn()} />);
    const visuals = container.querySelectorAll("[data-football-type]");
    expect(visuals).toHaveLength(2);
    expect(visuals[0]!.querySelector("img")!.getAttribute("src")).toContain("/api/fields/a/photo?v=1");
    expect(visuals[0]).toHaveTextContent("01");
    expect(visuals[1]).toHaveTextContent("7 vs 7");
    expect(visuals[1]).toHaveTextContent("02");
    expect(screen.getByText("03")).toBeInTheDocument();
  });

  test("StructurePicker: togliere una struttura e riordinarne un'altra manda gli id spuntati nell'ordine mostrato", () => {
    const onAction = vi.fn();
    const w: ChatWidget = {
      type: "structure_picker",
      title: "Vuoi valutare anche queste alternative?",
      items: [
        { structureId: uuid(1), title: "Antistadio", checked: true, locked: true },
        { structureId: uuid(2), title: "Sporting", checked: true },
        { structureId: uuid(3), title: "Olimpia", checked: true },
        { structureId: uuid(4), title: "Roma Nord", checked: true },
      ],
      action: { id: "p1", label: "Sì, valutale", variant: "primary", action: { type: "command", command: "alternatives_set" } },
    };
    renderApp(<WidgetView widget={w} onAction={onAction} />);
    expect(screen.getByRole("checkbox", { name: "Antistadio" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Antistadio" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Sporting" })); // tolta
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Olimpia" })); // «Olimpia» scende sotto «Roma Nord»
    fireEvent.click(screen.getByText("Sì, valutale"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "p1" }), { structureIds: [uuid(1), uuid(4), uuid(3)] });
  });

  test("SearchConfirm: la casella parte dal valore del widget e togliendola l'azione porta automatic:false", () => {
    const onAction = vi.fn();
    const w: ChatWidget = {
      type: "search_confirm",
      recapId: "r1",
      rows: [{ indicator: "01", title: "Antistadio" }],
      checkbox: { label: "Prenotazione automatica", checked: true, editable: true },
      statement: "La prenotazione avverrà in automatico. Va bene?",
      action: { id: "c1", label: "Avvia ricerca disponibilità", variant: "primary", action: { type: "command", command: "authorize_search" } },
    };
    renderApp(<WidgetView widget={w} onAction={onAction} />);
    expect(screen.queryByText(/Va bene\?/)).not.toBeInTheDocument(); // la frase è per i canali testuali
    const box = screen.getByRole("checkbox", { name: "Prenotazione automatica" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), { automatic: false });
  });

  const confirmAction = { id: "c1", label: "Avvia ricerca disponibilità", variant: "primary" as const, action: { type: "command" as const, command: "authorize_search" as const } };
  const confirmWith = (over: object = {}): ChatWidget => ({
    type: "search_confirm",
    recapId: "r1",
    title: "Prima di partire",
    rows: [],
    items: [
      { structureId: uuid(1), title: "Antistadio", subtitle: "1 campo · € 60", checked: true },
      { structureId: uuid(2), title: "Sporting", subtitle: "2 campi · € 80", checked: true },
      { structureId: uuid(3), title: "Olimpia", subtitle: "1 campo · € 70", checked: false },
    ],
    labels: { first: "Prima preferenza effettiva", other: "Alternativa", excluded: "Esclusa" },
    hint: "Scegli con la spunta le strutture da contattare e mettile in ordine.",
    checkbox: { label: "Prenotazione automatica", checked: false, editable: true },
    statement: "x",
    action: confirmAction,
    ...over,
  } as ChatWidget);

  test("SearchConfirm con items: modificabile, l'azione porta automatic e structureIds nell'ordine mostrato e spuntato", () => {
    const onAction = vi.fn();
    renderApp(<WidgetView widget={confirmWith()} onAction={onAction} />);
    expect(screen.getByText("Prima preferenza effettiva · 1 campo · € 60")).toBeInTheDocument();
    expect(screen.getByText("Esclusa · 1 campo · € 70")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Olimpia" })); // riattivata
    fireEvent.click(screen.getByRole("button", { name: "Sposta su Olimpia" })); // sale sopra «Sporting»
    fireEvent.click(screen.getByRole("checkbox", { name: "Antistadio" })); // tolta: la prima effettiva diventa «Olimpia»
    expect(screen.getByText("Prima preferenza effettiva · 1 campo · € 70")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Prenotazione automatica" }));
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), { automatic: true, structureIds: [uuid(3), uuid(2)] });
  });

  test("SearchConfirm: una struttura con stato è spenta e ferma, il sottotitolo è lo stato; non entra in structureIds", () => {
    const onAction = vi.fn();
    const w = confirmWith({
      items: [
        { structureId: uuid(1), title: "Antistadio", subtitle: "1 campo · € 60", checked: false, status: "Chiuso · Ferie" },
        { structureId: uuid(2), title: "Sporting", subtitle: "2 campi · € 80", checked: true },
        { structureId: uuid(3), title: "Olimpia", subtitle: "1 campo · € 70", checked: false, status: "Non disponibile" },
      ],
    });
    renderApp(<WidgetView widget={w} onAction={onAction} />);
    expect(screen.getByText("Chiuso · Ferie")).toBeInTheDocument();
    expect(screen.getByText("Non disponibile")).toBeInTheDocument();
    expect(screen.queryByText(/Esclusa/)).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Antistadio" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Antistadio" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Olimpia" })).toBeDisabled();
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), { automatic: false, structureIds: [uuid(2)] });
  });

  test("SearchConfirm: tutte non disponibili → avviso e azione spenta, niente «Seleziona almeno una struttura»", () => {
    const w = confirmWith({
      items: [
        { structureId: uuid(1), title: "Antistadio", checked: false, status: "Chiuso" },
        { structureId: uuid(2), title: "Sporting", checked: false, status: "Non disponibile" },
      ],
    });
    renderApp(<WidgetView widget={w} onAction={vi.fn()} />);
    expect(screen.getByText("Nessuna struttura è disponibile in questo orario.")).toBeInTheDocument();
    expect(screen.queryByText("Seleziona almeno una struttura per avviare la ricerca.")).toBeNull();
    expect(screen.getByRole("button", { name: "Avvia ricerca disponibilità" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Antistadio" })).toBeDisabled();
  });

  test("SearchConfirm con items: senza nessuna spunta l'azione è spenta e compare l'avviso", () => {
    renderApp(<WidgetView widget={confirmWith()} onAction={vi.fn()} />);
    for (const name of ["Antistadio", "Sporting"]) fireEvent.click(screen.getByRole("checkbox", { name }));
    expect(screen.getByText("Seleziona almeno una struttura per avviare la ricerca.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Avvia ricerca disponibilità" })).toBeDisabled();
  });

  test("SearchConfirm: editable false o messaggio vecchio (solo rows) sono in sola lettura", () => {
    const onAction = vi.fn();
    const { unmount } = renderApp(<WidgetView widget={confirmWith({ editable: false })} onAction={onAction} />);
    expect(screen.queryAllByRole("checkbox", { name: "Antistadio" })).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Sposta/ })).toBeNull();
    expect(screen.getByText("Antistadio")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), { automatic: false, structureIds: [uuid(1), uuid(2)] });
    unmount();
    const old = confirmWith({ items: undefined, labels: undefined, hint: undefined, rows: [{ indicator: "01", title: "Antistadio" }] });
    renderApp(<WidgetView widget={old} onAction={onAction} />);
    expect(screen.queryByRole("button", { name: /Sposta/ })).toBeNull();
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ id: "c1" }), { automatic: false });
  });

  test("StructurePicker e SearchConfirm già usati (spent) sono in sola lettura e senza pulsante", () => {
    const onAction = vi.fn();
    const picker: ChatWidget = {
      type: "structure_picker",
      title: "Vuoi valutare anche queste alternative?",
      items: [{ structureId: uuid(2), title: "Sporting", checked: true }],
      action: { id: "p1", label: "Sì, valutale", variant: "primary", action: { type: "command", command: "alternatives_set" } },
      spent: true,
    };
    const { unmount } = renderApp(<WidgetView widget={picker} onAction={onAction} />);
    expect(screen.getByText("Sporting")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Sporting" })).toBeNull();
    unmount();
    const spent = { ...confirmWith({}), spent: true } as ChatWidget;
    renderApp(<WidgetView widget={spent} onAction={onAction} />);
    expect(screen.queryByText("Avvia ricerca disponibilità")).toBeNull();
    expect(screen.queryByRole("button", { name: /Sposta/ })).toBeNull();
    expect(screen.getByText("Antistadio")).toBeInTheDocument();
    expect(onAction).not.toHaveBeenCalled();
  });

  test("IntervalPicker già usato (nessuna azione): i motivi non si cambiano più", () => {
    const w = widgets.find(([x]) => x.type === "interval_picker")![0] as Extract<ChatWidget, { type: "interval_picker" }>;
    renderApp(<WidgetView widget={{ ...w, actions: [] }} onAction={vi.fn()} />);
    for (const r of w.reasons) expect(screen.getByRole("radio", { name: r.label })).toBeDisabled();
  });

  test("le azioni risalgono con l'azione e, per l'intervallo, con from/to/reason", () => {
    const onAction = vi.fn();
    const w = widgets.find(([x]) => x.type === "interval_picker")![0];
    renderApp(<WidgetView widget={w} onAction={onAction} />);
    fireEvent.click(screen.getByText("Altro"));
    fireEvent.click(screen.getByText("Azione uno"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }), { from: "2026-10-30T18:00:00.000Z", to: "2026-10-30T21:00:00.000Z", reason: "other" });
  });

  test("#125: la nota scritta con «Altro» non viaggia se si torna a «Prenotazione esterna»", () => {
    const onAction = vi.fn();
    const w = widgets.find(([x]) => x.type === "interval_picker")![0];
    renderApp(<WidgetView widget={w} onAction={onAction} />);
    fireEvent.click(screen.getByText("Altro"));
    fireEvent.change(screen.getByLabelText("Motivo (facoltativo)"), { target: { value: "Lavori" } });
    fireEvent.click(screen.getByText("Prenotazione esterna"));
    expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    fireEvent.click(screen.getByText("Azione uno"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }), { from: "2026-10-30T18:00:00.000Z", to: "2026-10-30T21:00:00.000Z", reason: "external" });
  });

  test("#125: con «Altro» compare la nota (max 300) e viaggia come note solo se non è vuota", () => {
    const onAction = vi.fn();
    const w = widgets.find(([x]) => x.type === "interval_picker")![0];
    renderApp(<WidgetView widget={w} onAction={onAction} />);
    expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    fireEvent.click(screen.getByText("Altro"));
    const box = screen.getByLabelText("Motivo (facoltativo)");
    expect(box).toHaveAttribute("maxlength", "300");
    fireEvent.change(box, { target: { value: " Lavori al campo " } });
    fireEvent.click(screen.getByText("Azione uno"));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }), { from: "2026-10-30T18:00:00.000Z", to: "2026-10-30T21:00:00.000Z", reason: "other", note: "Lavori al campo" });
  });
});

const searchView = (over: object = {}) => ({
  id: uuid(10),
  status: "OPTIONS_AVAILABLE",
  mode: "manual",
  startAt: "2026-10-30T19:00:00.000Z",
  endAt: "2026-10-30T20:30:00.000Z",
  createdAt: "2026-10-29T10:00:00.000Z",
  effectiveFirstChoiceStructureId: uuid(40),
  snapshot: {},
  exhausted: false,
  bookingId: null,
  options: [{ optionId: uuid(30), fieldId: uuid(21), fieldName: "Campo 5", fieldCount: 2, fieldIds: [uuid(21), uuid(22)], structureId: uuid(40), structureName: "Sporting Club", footballType: 7, startAt: "2026-10-30T19:00:00.000Z", endAt: "2026-10-30T20:30:00.000Z", rank: 1, state: "available", priceCents: 10000, priceMinCents: 8000, priceMaxCents: 10000, photoUrl: null, progress: null, outcome: null, closedReason: null, alternativeTo: null }],
  ...over,
});

describe("Scheda di ricerca in chat: viva", () => {
  const cmd = (id: string, label: string) => ({ id, label, variant: "primary" as const, action: { type: "command" as const, command: "option_accept" as const } });
  const stored = (): ChatWidget => ({
    type: "result_card",
    state: "available",
    title: "Sporting Club",
    subtitle: "Campo 5 · Il campo è disponibile, ma non riservato.",
    priceCents: 10000,
    refs: { searchId: uuid(10), structureId: uuid(40), optionId: uuid(30), fieldId: uuid(21) },
    actions: [cmd("y", "Sì, prenota"), cmd("n", "No, continua")],
  });
  const stateOf = (c: HTMLElement) => c.querySelector("[data-state]")?.getAttribute("data-state");

  test("lo stato vivo prevale su quello salvato e i pulsanti vecchi spariscono", async () => {
    const live = searchView({ status: "COMPLETED", options: [{ ...searchView().options[0], state: "booked", optionId: null, priceCents: 9000 }] });
    const fn = stubFetch((url) => (url.includes("/api/searches/") ? { search: live } : undefined));
    const { container } = renderApp(<WidgetView widget={stored()} onAction={vi.fn()} />);
    await waitFor(() => expect(stateOf(container)).toBe("booked"));
    expect(screen.getByText("€ 90")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sì, prenota" })).toBeNull();
    expect(screen.queryByRole("button", { name: "No, continua" })).toBeNull();
    expect(String(fn.mock.calls[0]![0])).toContain(`/api/searches/${uuid(10)}`);
  });

  test("chiuso: l'occhiello viene dall'opzione viva; dopo la riapertura il «Chiuso» salvato non torna", async () => {
    const closedStored = { ...(stored() as Extract<ChatWidget, { type: "result_card" }>), state: "unavailable" as const, statusLabel: "Chiuso · Ferie", actions: undefined };
    const base = searchView().options[0];
    // chiusa: etichetta viva con il motivo
    let live = searchView({ status: "NO_AVAILABILITY", options: [{ ...base, state: "unavailable", optionId: null, outcome: "closed", closedReason: "Ferie" }] });
    stubFetch((url) => (url.includes("/api/searches/") ? { search: live } : undefined));
    const first = renderApp(<WidgetView widget={closedStored} onAction={vi.fn()} />);
    expect(await screen.findByText("Chiuso · Ferie")).toBeInTheDocument();
    first.unmount();
    // riaperta: l'opzione non ha più l'esito e la card non ricade su «Chiuso · Ferie» salvato
    live = searchView({ status: "NO_AVAILABILITY", options: [{ ...base, state: "unavailable", optionId: null, outcome: null, closedReason: null }] });
    stubFetch((url) => (url.includes("/api/searches/") ? { search: live } : undefined));
    renderApp(<WidgetView widget={closedStored} onAction={vi.fn()} />);
    expect(await screen.findByText("Non disponibile")).toBeInTheDocument();
    expect(screen.queryByText("Chiuso · Ferie")).toBeNull();
  });

  test("motivo e domanda salvati nella scheda arrivano alla card", () => {
    const w = { ...(stored() as Extract<ChatWidget, { type: "result_card" }>), refs: undefined, note: "Motivo: Campo allagato", question: "Vuoi che cerchi un altro campo alla stessa ora?" };
    renderApp(<WidgetView widget={w} onAction={vi.fn()} />);
    expect(screen.getByText("Motivo: Campo allagato")).toBeInTheDocument();
    expect(screen.getByText("Vuoi che cerchi un altro campo alla stessa ora?")).toBeInTheDocument();
  });

  test("con lo stesso stato i pulsanti restano; il campo e il prezzo sono quelli vivi", async () => {
    const live = searchView({ options: [{ ...searchView().options[0], fieldName: "Campo 9", priceCents: 12000 }] });
    stubFetch((url) => (url.includes("/api/searches/") ? { search: live } : undefined));
    const { container } = renderApp(<WidgetView widget={stored()} onAction={vi.fn()} />);
    expect(await screen.findByText(/Campo 9/)).toBeInTheDocument();
    expect(screen.getByText("€ 120")).toBeInTheDocument();
    expect(stateOf(container)).toBe("available");
    expect(screen.getByRole("button", { name: "Sì, prenota" })).toBeInTheDocument();
  });

  test("un'opzione viva a un altro orario mostra la fascia e «Orario proposto dalla struttura»; quella normale no (Trello #99)", async () => {
    const asked = "2026-10-30T17:00:00.000Z";
    const alt = searchView({ options: [{ ...searchView().options[0], alternativeTo: asked }] });
    stubFetch((url) => (url.includes("/api/searches/") ? { search: alt } : undefined));
    const first = renderApp(<WidgetView widget={stored()} onAction={vi.fn()} />);
    expect(await screen.findByText(`Orario proposto dalla struttura: avevi chiesto le ${timeOf(asked)}`)).toBeInTheDocument();
    const start = "2026-10-30T19:00:00.000Z";
    const end = "2026-10-30T20:30:00.000Z";
    expect(screen.getByText(`${dayOf(start)} · ${rangeOf(start, end)}`)).toBeInTheDocument();
    first.unmount();
    stubFetch((url) => (url.includes("/api/searches/") ? { search: searchView() } : undefined));
    renderApp(<WidgetView widget={stored()} onAction={vi.fn()} />);
    expect(await screen.findByText("€ 100")).toBeInTheDocument();
    expect(screen.queryByText(/Orario proposto dalla struttura/)).toBeNull();
  });

  test("ricerca chiusa senza disponibilità: una scheda in attesa diventa non disponibile", async () => {
    const w: ChatWidget = { ...(stored() as Extract<ChatWidget, { type: "result_card" }>), state: "pending", actions: undefined };
    const live = searchView({ status: "NO_AVAILABILITY", options: [{ ...searchView().options[0], state: "pending", optionId: null, fieldName: null, priceCents: null }] });
    stubFetch((url) => (url.includes("/api/searches/") ? { search: live } : undefined));
    const { container } = renderApp(<WidgetView widget={w} onAction={vi.fn()} />);
    await waitFor(() => expect(stateOf(container)).toBe("unavailable"));
    expect(screen.getByText("Calcetto 7")).toBeInTheDocument();
  });

  test("un aggiornamento in background fallito non toglie i dati vivi già arrivati", async () => {
    const live = searchView({ status: "COMPLETED", options: [{ ...searchView().options[0], state: "booked", optionId: null }] });
    let fail = false;
    stubFetch((url) => (url.includes("/api/searches/") ? (fail ? new Response("{}", { status: 500 }) : { search: live }) : undefined));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <WidgetView widget={stored()} onAction={vi.fn()} />
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(stateOf(container)).toBe("booked"));
    fail = true;
    await qc.invalidateQueries({ queryKey: ["search"] });
    await waitFor(() => expect(qc.getQueryState(["search", uuid(10)])?.status).toBe("error"));
    expect(stateOf(container)).toBe("booked");
  });

  test("errore o ricerca assente: resta la scheda salvata, con i suoi pulsanti", async () => {
    const fn = stubFetch(() => undefined);
    const { container } = renderApp(<WidgetView widget={stored()} onAction={vi.fn()} />);
    await waitFor(() => expect(fn).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(stateOf(container)).toBe("available");
    expect(screen.getByRole("button", { name: "Sì, prenota" })).toBeInTheDocument();
    expect(screen.getByText(/Il campo è disponibile, ma non riservato/)).toBeInTheDocument();
  });
});

describe("Scheda fissata (#125)", () => {
  const me = { user: { id: uuid(1), name: "Luca Rossi", email: "l@example.it", role: "player", phone: null }, verification: { email: true, phone: true, identity: true, identityMethod: null }, missing: [], canBook: true, primaryChannel: "pwa", authMethods: [], structures: [] };
  const cmd = (id: string, label: string) => ({ id, label, variant: "primary" as const, action: { type: "command" as const, command: "option_accept" as const } });
  const optionCard = (over: Partial<Extract<ChatWidget, { type: "result_card" }>> = {}): ChatWidget => ({
    type: "result_card",
    state: "available",
    title: "Sporting Club",
    subtitle: "Campo 5",
    refs: { searchId: uuid(10), structureId: uuid(40), optionId: uuid(30), fieldId: uuid(21) },
    actions: [cmd("y", "Sì, prenota"), cmd("n", "No, continua")],
    ...over,
  });
  const message = (n: number, widgets: ChatWidget[], text: string | null = null) => ({ id: uuid(n), role: "assistant", text, widgets, createdAt: `2026-12-09T10:0${n % 10}:00.000Z` });
  const future = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const bookingView = (over: object = {}) => ({
    id: uuid(50), code: "CC-1", status: "BOOKED", origin: "cecampo", startAt: future(24), endAt: future(25), priceCents: 10000, structureId: uuid(40), structureName: "Sporting Club",
    structureAddress: { street: "Via Roma", streetNumber: "1", postalCode: "00100", city: "Roma", province: "RM", entranceNotes: null }, fieldId: uuid(21), fieldName: "Campo 5", searchId: uuid(10), cancellationFreeWindowMinutes: null, conflict: null, cancelledAfterConflict: false,
    cancellation: null, notes: [], createdAt: "2026-12-09T09:00:00.000Z", ...over,
  });
  const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
  const bar = () => screen.getByRole("button", { expanded: false }) as HTMLElement;

  /** La chat del giocatore con la ricerca viva `live` (anche come ricerca attiva) e la cronologia `messages`. */
  function setup(messages: unknown[], opts: { live?: () => unknown; bookings?: () => unknown[]; active?: boolean; post?: () => unknown; hold?: (url: string) => Promise<unknown> | undefined } = {}) {
    const posts: Array<Record<string, unknown>> = [];
    // i messaggi che il server ha salvato con la risposta: la cronologia riletta li porta
    const saved: unknown[] = [];
    const handlerPost = (init: RequestInit) => void posts.push(JSON.parse(String(init.body)));
    const live = opts.live ?? (() => searchView({ status: "OPTIONS_AVAILABLE" }));
    const fn = stubFetch((url, init) => {
      if (url.endsWith("/api/me")) return me;
      if (url.includes("/api/chat/history")) return { messages: [...messages, ...saved], nextBefore: null };
      if (url.includes("/api/chat/messages") && init?.method === "POST") posts.push(JSON.parse(String(init.body)));
      if (url.includes("/api/searches/active")) return { search: opts.active === false ? null : live() };
      if (url.includes("/api/searches/")) return { search: live() };
      if (url.endsWith("/api/bookings")) return { bookings: opts.bookings?.() ?? [] };
      if (url.includes("/api/notices")) return { notices: {} };
    });
    // l'invio resta in corso: la scheda fissata si chiude e resta chiusa
    const inner = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/api/chat/messages") && init?.method === "POST") {
          handlerPost(init);
          if (!opts.post) return new Promise<Response>(() => {});
          const out = opts.post() as { messages: unknown[] };
          saved.push(...out.messages);
          return new Response(JSON.stringify(out), { status: 200 });
        }
        await opts.hold?.(String(input));
        return inner(input, init);
      }),
    );
    return { fn, posts, saved, ...renderApp(<><ChatView /><Where /></>) };
  }

  const pendingSearch = (status = "SEARCHING") => searchView({ status, options: [{ ...searchView().options[0], state: "pending", optionId: null, fieldName: null, priceCents: null }] });

  test("la ricerca attiva sta in cima, chiusa, e segue lo stato vivo; le copie nella cronologia sono righe", async () => {
    let live = pendingSearch();
    const { qc } = setup([message(1, [optionCard({ state: "pending", actions: undefined })]), message(2, [optionCard({ state: "pending", actions: undefined })])], { live: () => live });
    const region = await screen.findByRole("region", { name: "Stato della prenotazione" });
    expect(within(region).getByText("Verifica in corso")).toBeInTheDocument();
    expect(bar()).toHaveAttribute("aria-expanded", "false");
    expect(within(region).getByText(/Sporting Club · /)).toBeInTheDocument();
    // nessuna scheda intera nella cronologia: due righe di riferimento
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Vedi lo stato aggiornato/ })).toHaveLength(2));
    // stato vivo «in verifica»: la fascia che scorre su ogni riga, e il pulsante non è una regione viva
    for (const ref of screen.getAllByRole("button", { name: /Vedi lo stato aggiornato/ })) {
      expect(ref).toHaveAttribute("aria-live", "off");
      expect(ref.querySelector("[data-pending]")).not.toBeNull();
    }
    live = searchView({ status: "OPTIONS_AVAILABLE" });
    await qc.invalidateQueries({ queryKey: ["search"] });
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Stato della prenotazione" })).getByText("Disponibile, non riservato")).toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Stato della prenotazione" }).querySelector("[data-state]")).toHaveAttribute("data-state", "available");
  });

  const savedBooking = (): Extract<ChatWidget, { type: "result_card" }> => ({ type: "result_card", state: "booked", title: "Sporting Club · Campo 5", subtitle: "x", refs: { bookingId: uuid(50), structureId: uuid(40) }, endsAt: "2099-01-01T10:00:00.000Z" });
  const bookedSearch = () => searchView({ status: "COMPLETED", bookingId: uuid(50), options: [{ ...searchView().options[0], state: "booked" }] });

  /** Conta le schede intere (`article`) a ogni cambio del DOM: una scheda che compare e subito dopo sparisce lascia traccia. */
  const watchArticles = (container: HTMLElement) => {
    const seen: number[] = [];
    const obs = new MutationObserver(() => seen.push(container.querySelectorAll("article").length));
    obs.observe(container, { childList: true, subtree: true });
    return {
      seen,
      stop: () => {
        if (obs.takeRecords().length > 0) seen.push(container.querySelectorAll("article").length);
        obs.disconnect();
      },
    };
  };
  const refRows = () => screen.queryAllByRole("button", { name: /Vedi lo stato aggiornato/ });

  test("«Sì, prenota»: la risposta entra subito e nessuna scheda intera compare (né la prenotazione né la vecchia opzione), anche con le prenotazioni in ritardo", async () => {
    let booked = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { container } = setup([message(1, [optionCard()])], {
      live: () => (booked ? bookedSearch() : searchView({ status: "OPTIONS_AVAILABLE" })),
      bookings: () => (booked ? [bookingView({ status: "BOOKED" })] : []),
      post: () => ((booked = true), { messages: [message(2, [savedBooking()])] }),
      hold: (url) => (booked && url.endsWith("/api/bookings") ? gate : undefined),
    });
    // la barra c'è solo con la ricerca attiva letta: prima di cliccare i dati sono tutti arrivati e una lettura in ritardo non si confonde con la risposta
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    fireEvent.click(await screen.findByRole("button", { name: "Sì, prenota" }));
    const w = watchArticles(container);
    await waitFor(() => expect(refRows().length).toBeGreaterThan(0));
    expect(container.querySelector("article")).toBeNull();
    release();
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    w.stop();
    expect(w.seen.length).toBeGreaterThan(0);
    expect(w.seen.every((c) => c === 0)).toBe(true);
  });

  test("«Sì, prenota» con un'altra struttura non disponibile nella stessa ricerca: anche quella resta riga, mai intera", async () => {
    let booked = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const base = searchView().options[0];
    const other = optionCard({ state: "unavailable", actions: undefined, title: "Altro Club", refs: { searchId: uuid(10), structureId: uuid(41) } });
    const unavailable = { ...base, structureId: uuid(41), structureName: "Altro Club", optionId: null, state: "unavailable" };
    const { container } = setup([message(1, [other, optionCard()])], {
      live: () => (booked ? searchView({ status: "COMPLETED", bookingId: uuid(50), options: [{ ...base, state: "booked" }, unavailable] }) : searchView({ status: "OPTIONS_AVAILABLE", options: [base, unavailable] })),
      bookings: () => (booked ? [bookingView({ status: "BOOKED" })] : []),
      post: () => ((booked = true), { messages: [message(2, [savedBooking()])] }),
      hold: (url) => (booked && (url.endsWith("/api/bookings") || url.includes("/api/searches/")) ? gate : undefined),
    });
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    await waitFor(() => expect(container.querySelectorAll("article")).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Sì, prenota" }));
    const w = watchArticles(container);
    await waitFor(() => expect(refRows().length).toBeGreaterThan(1));
    expect(container.querySelector("article")).toBeNull();
    release();
    await waitFor(() => expect(screen.getByRole("region", { name: "Stato della prenotazione" }).querySelector("[data-state]")).toHaveAttribute("data-state", "booked"));
    w.stop();
    expect(w.seen.every((c) => c === 0)).toBe(true);
    expect(container.querySelector("article")).toBeNull();
  });

  test("la cronologia arriva prima della risposta (SSE) con prenotazioni e ricerca ancora vecchie: nessuna scheda intera, nemmeno a dati arrivati", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let late = false;
    const { container, saved, qc } = setup([message(1, [optionCard()])], {
      live: () => (late ? bookedSearch() : searchView({ status: "OPTIONS_AVAILABLE" })),
      bookings: () => (late ? [bookingView({ status: "BOOKED" })] : []),
      hold: (url) => (late && url.endsWith("/api/bookings") ? gate : undefined),
    });
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    fireEvent.click(await screen.findByRole("button", { name: "Sì, prenota" }));
    late = true;
    const w = watchArticles(container);
    saved.push(message(2, [savedBooking()]));
    await act(async () => void (await qc.invalidateQueries({ queryKey: CHAT_KEY })));
    await waitFor(() => expect(refRows().length).toBeGreaterThan(0));
    expect(container.querySelector("article")).toBeNull();
    // arrivano i dati: la barra passa alla prenotazione e ancora nessuna scheda intera
    void qc.invalidateQueries({ queryKey: ["bookings"] });
    void qc.invalidateQueries({ queryKey: ["search"] });
    release();
    await waitFor(() => expect(screen.getByRole("region", { name: "Stato della prenotazione" }).querySelector("[data-state]")).toHaveAttribute("data-state", "booked"));
    w.stop();
    expect(w.seen.length).toBeGreaterThan(0);
    expect(w.seen.every((c) => c === 0)).toBe(true);
    expect(container.querySelector("article")).toBeNull();
  });

  test("la verifica parte dalla chat con la ricerca non ancora nei dati: le schede dei campi sono subito righe, mai intere", async () => {
    let started = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const pendingCard = optionCard({ state: "pending", actions: undefined });
    const { container } = setup([], {
      live: () => pendingSearch(),
      active: false,
      post: () => ((started = true), { messages: [message(2, [pendingCard, optionCard({ state: "pending", actions: undefined, title: "Polisportiva", refs: { searchId: uuid(10), structureId: uuid(41) } })], "Ho avviato la ricerca in 2 strutture.")] }),
      // la ricerca attiva è già risolta (nessuna): in arrivo c'è solo la lettura della ricerca nuova
      hold: (url) => (started && url.includes(`/api/searches/${uuid(10)}`) ? gate : undefined),
    });
    const w = watchArticles(container);
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "cerca un campo" } });
    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
    await screen.findByText("Ho avviato la ricerca in 2 strutture.");
    expect(container.querySelector("article")).toBeNull();
    expect(refRows().length).toBeGreaterThan(0);
    release();
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    w.stop();
    expect(w.seen.length).toBeGreaterThan(0);
    expect(w.seen.every((c) => c === 0)).toBe(true);
  });

  test("prenotazione fissata: anche l'altra struttura della ricerca da cui è nata è una riga (porta alla ricerca), e un nuovo messaggio non cambia nulla", async () => {
    const other = optionCard({ state: "unavailable", actions: undefined, refs: { searchId: uuid(10), structureId: uuid(41), fieldId: uuid(21) } });
    const base = searchView().options[0];
    const live = () => searchView({ status: "COMPLETED", bookingId: uuid(50), options: [{ ...base, state: "booked" }, { ...base, structureId: uuid(41), structureName: "Altro Club", optionId: null, state: "unavailable" }] });
    const { container } = setup([message(1, [other]), message(2, [savedBooking()])], { live, bookings: () => [bookingView({ status: "BOOKED" })] });
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    await waitFor(() => expect(refRows()).toHaveLength(2));
    expect(container.querySelectorAll("article")).toHaveLength(0);
    const w = watchArticles(container);
    const field = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "Ciao" } });
    fireEvent.submit(field.form!);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    w.stop();
    expect(container.querySelectorAll("article")).toHaveLength(0);
    expect(w.seen.every((c) => c === 0)).toBe(true);
    fireEvent.click(refRows().find((r) => within(r).queryByText("Non disponibile"))!);
    expect(screen.getByTestId("where")).toHaveTextContent(`/prenota/ricerca/${uuid(10)}`);
  });

  test.each([
    ["l'altra struttura per ultima", false],
    ["la struttura prenotata per ultima", true],
  ])("la verifica si chiude con una prenotazione e la ricerca arriva prima del messaggio e delle prenotazioni (%s): la barra resta e nessuna scheda torna intera", async (_label, bookedLast) => {
    let done = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const base = searchView().options[0];
    const pend = { ...base, state: "pending", optionId: null, fieldName: null, priceCents: null };
    const live = () =>
      done
        ? searchView({ status: "COMPLETED", bookingId: uuid(50), startAt: future(24), endAt: future(25), options: [{ ...base, state: "booked" }, { ...base, structureId: uuid(41), structureName: "Altro Club", optionId: null, state: "unavailable" }] })
        : searchView({ status: "SEARCHING", startAt: future(24), endAt: future(25), options: [pend, { ...pend, structureId: uuid(41), structureName: "Altro Club" }] });
    const cardA = optionCard({ state: "pending", actions: undefined });
    const cardB = optionCard({ state: "pending", actions: undefined, title: "Altro Club", refs: { searchId: uuid(10), structureId: uuid(41) } });
    const { container, qc } = setup([message(1, bookedLast ? [cardB, cardA] : [cardA, cardB])], {
      live,
      active: false,
      bookings: () => (done ? [bookingView({ status: "BOOKED" })] : []),
      hold: (url) => (done && url.endsWith("/api/bookings") ? gate : undefined),
    });
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    await waitFor(() => expect(refRows().length).toBeGreaterThan(0));
    const w = watchArticles(container);
    done = true;
    await act(async () => void (await qc.invalidateQueries({ queryKey: ["search"] })));
    // la ricerca è già finita in prenotazione, le prenotazioni no: la barra resta (sulla ricerca, «Prenotata»)
    void qc.invalidateQueries({ queryKey: ["bookings"] });
    await waitFor(() => expect(screen.getByRole("region", { name: "Stato della prenotazione" }).querySelector("[data-state]")).toHaveAttribute("data-state", "booked"));
    expect(screen.getByRole("region", { name: "Stato della prenotazione" })).toHaveTextContent(/2 strutture/);
    expect(container.querySelector("article")).toBeNull();
    release();
    await waitFor(() => expect(screen.getByRole("region", { name: "Stato della prenotazione" }).querySelector("[data-state]")).toHaveAttribute("data-state", "booked"));
    w.stop();
    expect(w.seen.every((c) => c === 0)).toBe(true);
    expect(container.querySelector("article")).toBeNull();
  });

  test("primo caricamento con le prenotazioni in ritardo: la prenotazione è una riga fin dall'inizio, mai una scheda intera", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { container } = setup([message(1, [savedBooking()])], { bookings: () => [bookingView({ status: "BOOKED" })], active: false, hold: (url) => (url.endsWith("/api/bookings") ? gate : undefined) });
    const w = watchArticles(container);
    // fissata in via provvisoria: la scheda salvata è già una riga, la barra non c'è ancora
    await waitFor(() => expect(refRows().length).toBeGreaterThan(0));
    expect(container.querySelector("article")).toBeNull();
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
    release();
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    w.stop();
    expect(w.seen.length).toBeGreaterThan(0);
    expect(w.seen.every((c) => c === 0)).toBe(true);
  });

  test("le prenotazioni non si leggono (errore): l'invio riesce lo stesso e la scheda è una riga", async () => {
    const { container } = setup([message(1, [optionCard()])], {
      bookings: () => {
        throw new Error("boom");
      },
      post: () => ({ messages: [message(2, [savedBooking()])] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Sì, prenota" }));
    // lettura fallita: niente attesa infinita, le schede si mostrano come senza prenotazioni (la ricerca attiva è fissata)
    // la vecchia opzione resta intera (pulsanti ancora usabili), la scheda della prenotazione è una riga
    await waitFor(() => {
      expect(container.querySelectorAll("article")).toHaveLength(1);
      expect(refRows()).toHaveLength(1);
    });
    // e restano così quando l'invio e la rilettura (fallita) sono finiti
    await waitFor(() => expect(screen.queryByText(/sta scrivendo/)).toBeNull());
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(refRows()).toHaveLength(1);
    expect(screen.queryByText("Messaggio non inviato. Riprova.")).toBeNull();
  });

  test("si apre e si chiude con il tocco e con Esc; aperta mostra la scheda viva senza «Sì, prenota» e il collegamento alla ricerca", async () => {
    setup([message(1, [optionCard()])]);
    const region = await screen.findByRole("region", { name: "Stato della prenotazione" });
    fireEvent.click(within(region).getByRole("button"));
    expect(within(region).getByRole("button", { expanded: true })).toBeInTheDocument();
    // ogni scheda è un collegamento alla ricerca (nome per chi non vede: «Apri la ricerca»); nessun pulsante sotto
    const links = within(region).getAllByRole("link", { name: /Apri la ricerca/ });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", `/prenota/ricerca/${uuid(10)}`);
    expect(links[0]).toHaveTextContent("Sporting Club");
    expect(within(region).queryByRole("button", { name: "Sì, prenota" })).toBeNull();
    expect(within(region).getAllByRole("button")).toHaveLength(1);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(within(region).getByRole("button", { expanded: false })).toBeInTheDocument());
    expect(within(region).queryByRole("link", { name: /Apri la ricerca/ })).toBeNull();
  });

  test("il tocco su una riga di riferimento apre la scheda fissata; «Sì, prenota» resta nel flusso e manda l'azione", async () => {
    const { posts } = setup([message(1, [optionCard()]), message(2, [optionCard()])]);
    await screen.findByRole("button", { name: "Sì, prenota" });
    await waitFor(() => expect(refRows()).toHaveLength(1));
    fireEvent.click(refRows()[0]!);
    expect(within(screen.getByRole("region", { name: "Stato della prenotazione" })).getByRole("button", { expanded: true })).toBeInTheDocument();
    // la scheda con i pulsanti usabili è l'ultima: intera, nel flusso
    fireEvent.click(screen.getByRole("button", { name: "Sì, prenota" }));
    await waitFor(() => expect(posts).toEqual([{ type: "action", actionId: "y" }]));
    // l'invio chiude la scheda fissata
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Stato della prenotazione" })).getByRole("button", { expanded: false })).toBeInTheDocument());
  });

  test("ricerca chiusa: nessuna scheda fissata, anche l'ultima è una riga e porta alla ricerca", async () => {
    const closed = () => searchView({ status: "NO_AVAILABILITY", options: [{ ...searchView().options[0], state: "unavailable", optionId: null }] });
    const { container } = setup([message(1, [optionCard({ actions: undefined })]), message(2, [optionCard({ state: "unavailable", actions: undefined })])], { live: closed, active: false });
    const ref = (await screen.findAllByRole("button", { name: /Vedi lo stato aggiornato/ }))[1]!;
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
    // nessuna scheda intera; la riga ha nome e stato di adesso (la ricerca è chiusa senza disponibilità)
    expect(container.querySelectorAll("article")).toHaveLength(0);
    expect(within(ref).getByText("Sporting Club")).toBeInTheDocument();
    expect(within(ref).getByText("Non disponibile")).toBeInTheDocument();
    fireEvent.click(ref);
    expect(screen.getByTestId("where")).toHaveTextContent(`/prenota/ricerca/${uuid(10)}`);
  });

  test("pratiche vecchie e non fissate (prenotazione annullata, ricerca chiusa): righe che portano alla loro pagina; con «Sì, prenota» ancora usabile resta intera", async () => {
    const closed = () => searchView({ id: uuid(11), status: "NO_AVAILABILITY", options: [{ ...searchView().options[0], state: "unavailable", optionId: null }] });
    const oldBooking: ChatWidget = { ...savedBooking(), state: "unavailable", refs: { bookingId: uuid(51), structureId: uuid(40) } };
    const oldSearch = optionCard({ state: "unavailable", actions: undefined, refs: { searchId: uuid(11), structureId: uuid(40) } });
    const { container } = setup([message(1, [oldBooking]), message(2, [oldSearch])], {
      active: false,
      live: closed,
      bookings: () => [bookingView({ id: uuid(51), status: "CANCELLED" })],
    });
    await waitFor(() => expect(refRows()).toHaveLength(2));
    expect(container.querySelectorAll("article")).toHaveLength(0);
    fireEvent.click(refRows()[1]!);
    expect(screen.getByTestId("where")).toHaveTextContent(`/prenota/ricerca/${uuid(11)}`);
  });

  test("la riga di una prenotazione vecchia porta allo storico", async () => {
    const oldBooking: ChatWidget = { ...savedBooking(), state: "unavailable", refs: { bookingId: uuid(51), structureId: uuid(40) } };
    const { container } = setup([message(1, [oldBooking])], { active: false, bookings: () => [bookingView({ id: uuid(51), status: "CANCELLED" })] });
    const [row] = await screen.findAllByRole("button", { name: /Vedi lo stato aggiornato/ });
    expect(container.querySelectorAll("article")).toHaveLength(0);
    fireEvent.click(row!);
    expect(screen.getByTestId("where")).toHaveTextContent(`/storico/${uuid(51)}`);
  });

  test("una scheda di ricerca con «Sì, prenota» usabile resta intera, con i suoi pulsanti", async () => {
    const { container } = setup([message(1, [optionCard()])], { active: false });
    expect(await screen.findByRole("button", { name: "Sì, prenota" })).toBeInTheDocument();
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(refRows()).toHaveLength(0);
  });

  test("elenco di prenotazioni: righe chiuse all'inizio, ogni tocco apre e richiude la scheda intera, più righe aperte insieme, nessuna scheda fissata", async () => {
    const a: ChatWidget = { ...savedBooking(), title: "Club A · Campo 1", refs: { bookingId: uuid(51), structureId: uuid(40) } };
    const b: ChatWidget = { ...savedBooking(), title: "Club B · Campo 2", refs: { bookingId: uuid(52), structureId: uuid(40) } };
    const { container } = setup([message(1, [a, b])], { active: false, bookings: () => [bookingView({ id: uuid(51), status: "BOOKED" }), bookingView({ id: uuid(52), status: "BOOKED" })] });
    const rowA = await screen.findByRole("button", { name: /Club A/ });
    const rowB = screen.getByRole("button", { name: /Club B/ });
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
    expect(refRows()).toHaveLength(0);
    for (const r of [rowA, rowB]) {
      expect(r).toHaveAttribute("aria-expanded", "false");
      expect(r).not.toHaveAttribute("aria-controls");
    }
    expect(container.querySelectorAll("article")).toHaveLength(0);
    fireEvent.click(rowA);
    expect(rowA).toHaveAttribute("aria-expanded", "true");
    expect(rowA.getAttribute("aria-controls")).toBeTruthy();
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(container.querySelector(`#${CSS.escape(rowA.getAttribute("aria-controls")!)}`)?.querySelector("article")).not.toBeNull();
    // due righe aperte insieme
    fireEvent.click(rowB);
    expect(container.querySelectorAll("article")).toHaveLength(2);
    expect(rowA).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(rowA);
    expect(rowA).toHaveAttribute("aria-expanded", "false");
    expect(rowB).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelectorAll("article")).toHaveLength(1);
  });

  test("apertura a freddo con una vecchia opzione che ha ancora i pulsanti salvati e la sua lettura in ritardo: mai una scheda intera", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const done = () => searchView({ status: "COMPLETED", options: [{ ...searchView().options[0], state: "booked" }] });
    const { container } = setup([message(1, [optionCard()])], { live: done, active: false, hold: (url) => (url.includes(`/api/searches/${uuid(10)}`) ? gate : undefined) });
    const w = watchArticles(container);
    await waitFor(() => expect(refRows()).toHaveLength(1));
    expect(container.querySelectorAll("article")).toHaveLength(0);
    release();
    await waitFor(() => expect(within(refRows()[0]!).getByText("Prenotato")).toBeInTheDocument());
    w.stop();
    expect(w.seen.every((c) => c === 0)).toBe(true);
  });

  test("lo stesso con la lettura della ricerca che fallisce: resta una riga", async () => {
    const { fn, container } = setup([message(1, [optionCard()])], { active: false, live: () => { throw new Error("boom"); } });
    await waitFor(() => expect(refRows()).toHaveLength(1));
    await waitFor(() => expect(fn.mock.calls.some(([u]) => /\/api\/searches\/(?!active)/.test(String(u)))).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(refRows()).toHaveLength(1);
    expect(container.querySelectorAll("article")).toHaveLength(0);
  });

  test("la scheda della ricerca attiva con «Sì, prenota» usabile finisce intera, con i suoi pulsanti", async () => {
    const { container } = setup([message(1, [optionCard()])]);
    expect(await screen.findByRole("button", { name: "Sì, prenota" })).toBeInTheDocument();
    expect(container.querySelectorAll("article")).toHaveLength(1);
  });

  test("una scheda evento prenotazione in un elenco resta intera; le altre sono righe", async () => {
    const a: ChatWidget = { ...savedBooking(), title: "Club A · Campo 1", refs: { bookingId: uuid(51), structureId: uuid(40) } };
    const b: ChatWidget = { ...savedBooking(), title: "Club B · Campo 2", refs: { bookingId: uuid(52), structureId: uuid(40) } };
    const gate: ChatWidget = { ...savedBooking(), title: "Club C · Campo 3", question: "Vuoi annullare?", refs: { bookingId: uuid(53), structureId: uuid(40) } };
    const { container } = setup([message(1, [a, b, gate])], { active: false, bookings: () => [] });
    await screen.findByRole("button", { name: /Club A/ });
    expect(screen.getByRole("button", { name: /Club B/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Club C/ })).toBeNull();
    expect(container.querySelectorAll("article")).toHaveLength(1);
  });

  test("aprire una riga a fisarmonica toglie l'inseguimento del fondo: la chat non scorre via sotto il dito", async () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { callbacks.push(cb); } observe() {} disconnect() {} });
    const a: ChatWidget = { ...savedBooking(), title: "Club A · Campo 1", refs: { bookingId: uuid(51), structureId: uuid(40) } };
    const b: ChatWidget = { ...savedBooking(), title: "Club B · Campo 2", refs: { bookingId: uuid(52), structureId: uuid(40) } };
    setup([message(1, [a, b])], { active: false, bookings: () => [] });
    const main = (await screen.findByRole("main")) as HTMLElement;
    Object.defineProperty(main, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(main, "clientHeight", { configurable: true, value: 500 });
    main.scrollTop = 500;
    fireEvent.scroll(main);
    callbacks.forEach((cb) => cb());
    expect(main.scrollTop).toBe(1000);
    fireEvent.click(await screen.findByRole("button", { name: /Club A/ }));
    main.scrollTop = 300;
    callbacks.forEach((cb) => cb());
    expect(main.scrollTop).toBe(300);
    // solo quel cambio di altezza non si insegue: il successivo riporta in fondo
    callbacks.forEach((cb) => cb());
    expect(main.scrollTop).toBe(1000);
  });

  test("apertura a freddo con la lettura della ricerca attiva in ritardo: la cronologia aspetta e la scheda con «Sì, prenota» è intera fin dal primo disegno", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { container } = setup([message(1, [optionCard()])], { hold: (url) => (url.includes("/api/searches/active") ? gate : undefined) });
    await waitFor(() => expect(screen.getByRole("main")).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 30));
    expect(container.querySelectorAll("article")).toHaveLength(0);
    expect(refRows()).toHaveLength(0);
    const w = watchArticles(container);
    release();
    expect(await screen.findByRole("button", { name: "Sì, prenota" })).toBeInTheDocument();
    expect(refRows()).toHaveLength(0);
    expect(container.querySelectorAll("article")).toHaveLength(1);
    w.stop();
    expect(w.seen.every((c) => c === 1)).toBe(true);
  });

  test("la lettura della ricerca attiva fallisce: la chat si mostra lo stesso", async () => {
    setup([message(1, [optionCard()])], { hold: (url) => (url.includes("/api/searches/active") ? Promise.reject(new TypeError("rete")) : undefined) });
    await waitFor(() => expect(screen.getAllByText("Sporting Club").length).toBeGreaterThan(0), { timeout: 4000 });
  });

  test("apertura a freddo con l'ultima ricerca chiusa e la sua lettura in ritardo: nessuna scheda intera compare mai, sono righe fin dall'inizio", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const closed = () => searchView({ status: "NO_AVAILABILITY", options: [{ ...searchView().options[0], state: "unavailable", optionId: null }] });
    const { container } = setup([message(1, [optionCard({ actions: undefined })]), message(2, [optionCard({ state: "unavailable", actions: undefined })])], {
      live: closed,
      active: false,
      hold: (url) => (url.includes(`/api/searches/${uuid(10)}`) ? gate : undefined),
    });
    await screen.findAllByRole("button", { name: /Vedi lo stato aggiornato/ });
    const w = watchArticles(container);
    expect(container.querySelectorAll("article")).toHaveLength(0);
    release();
    await waitFor(() => expect(within(refRows()[0]!).getByText("Non disponibile")).toBeInTheDocument());
    w.stop();
    expect(w.seen.every((c) => c === 0)).toBe(true);
    expect(container.querySelectorAll("article")).toHaveLength(0);
  });

  test("la verifica parte ma la lettura della ricerca nuova fallisce: la scheda è una riga fin dall'inizio, e un invio dopo non la cambia", async () => {
    let started = false;
    const pendingCard = optionCard({ state: "pending", actions: undefined });
    const { container } = setup([], {
      live: () => pendingSearch(),
      active: false,
      post: () => (started ? { messages: [message(3, [], "Va bene.")] } : ((started = true), { messages: [message(2, [pendingCard], "Ho avviato la ricerca.")] })),
      hold: (url) => (url.includes(`/api/searches/${uuid(10)}`) ? Promise.reject(new TypeError("rete")) : undefined),
    });
    const box = await screen.findByRole("textbox");
    fireEvent.change(box, { target: { value: "cerca un campo" } });
    fireEvent.submit(box.closest("form")!);
    await screen.findByText("Ho avviato la ricerca.");
    await waitFor(() => expect(refRows()).toHaveLength(1));
    expect(container.querySelectorAll("article")).toHaveLength(0);
    const w = watchArticles(container);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "grazie" } });
    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
    await screen.findByText("Va bene.");
    w.stop();
    expect(w.seen.every((c) => c === 0)).toBe(true);
    expect(refRows()).toHaveLength(1);
  });

  test("la riga di riferimento segue lo stato vivo: «Chiuso · Ferie» anche se la scheda salvata diceva «in verifica», senza fascia", async () => {
    const closed = () => searchView({ status: "NO_AVAILABILITY", options: [{ ...searchView().options[0], state: "unavailable", optionId: null, outcome: "closed", closedReason: "Ferie" }] });
    const w = optionCard({ state: "pending", actions: undefined });
    setup([message(1, [w])], { live: closed, active: false });
    const ref = await screen.findByRole("button", { name: /Vedi lo stato aggiornato/ });
    expect(within(ref).getByText("Chiuso · Ferie")).toBeInTheDocument();
    expect(within(ref).queryByText("Verifica in corso")).toBeNull();
    expect(ref.querySelector("[data-pending]")).toBeNull();
  });

  test("senza stato vivo (errore di lettura) la riga ha l'etichetta salvata e nessuna fascia", async () => {
    const w = optionCard({ state: "pending", statusLabel: "Chiuso · Ferie", actions: undefined });
    const { fn } = setup([message(1, [w])], { live: () => { throw new Error("boom"); }, active: false });
    const ref = await screen.findByRole("button", { name: /Vedi lo stato aggiornato/ });
    // la lettura è partita ed è fallita: solo allora l'assenza della fascia dice qualcosa
    await waitFor(() => expect(fn.mock.calls.some(([u]) => /\/api\/searches\/(?!active)/.test(String(u)))).toBe(true));
    expect(within(ref).getByText("Chiuso · Ferie")).toBeInTheDocument();
    expect(ref.querySelector("[data-pending]")).toBeNull();
  });

  test("ricerca non più attiva (COMPLETED) con un'opzione ancora «in attesa»: nessuna fascia", async () => {
    const w = optionCard({ state: "pending", actions: undefined });
    const done = () => pendingSearch("COMPLETED");
    setup([message(1, [w])], { live: done, active: false });
    const ref = await screen.findByRole("button", { name: /Vedi lo stato aggiornato/ });
    expect(within(ref).getByText("Verifica in corso")).toBeInTheDocument();
    expect(ref.querySelector("[data-pending]")).toBeNull();
  });

  test("scheda fissata di una prenotazione: un collegamento allo storico, nessun pulsante sotto", async () => {
    const widget: ChatWidget = { type: "result_card", state: "booked", title: "Sporting Club · Campo 5", subtitle: "x", refs: { bookingId: uuid(50), structureId: uuid(40) }, endsAt: "2099-01-01T10:00:00.000Z" };
    setup([message(1, [widget])], { bookings: () => [bookingView({ status: "BOOKED" })], active: false });
    const region = await screen.findByRole("region", { name: "Stato della prenotazione" });
    fireEvent.click(within(region).getByRole("button"));
    const link = within(region).getByRole("link", { name: /Visualizza prenotazione/ });
    expect(link).toHaveAttribute("href", `/storico/${bookingView({}).id}`);
    expect(within(region).getAllByRole("button")).toHaveLength(1);
  });

  test("prenotazione annullata dalla struttura: l'etichetta salvata resta se lo stato è lo stesso", async () => {
    const widget: ChatWidget = { type: "result_card", state: "unavailable", statusLabel: "Annullata dalla struttura", title: "Sporting Club · Campo 5", subtitle: "x", refs: { bookingId: uuid(50), structureId: uuid(40) }, endsAt: future(25) };
    setup([message(1, [widget])], { bookings: () => [bookingView({ status: "CANCELLED" })], active: false });
    expect(await screen.findByText("Annullata dalla struttura")).toBeInTheDocument();
    expect(screen.queryByText("Annullata")).toBeNull();
  });

  test("la chat resta in fondo quando cambiano le altezze, solo se chi legge era in fondo", async () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { callbacks.push(cb); } observe() {} disconnect() {} });
    setup([message(1, [optionCard()])]);
    const main = (await screen.findByRole("main")) as HTMLElement;
    Object.defineProperty(main, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(main, "clientHeight", { configurable: true, value: 500 });
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    // in fondo: ogni cambio di altezza riporta in fondo
    main.scrollTop = 500;
    fireEvent.scroll(main);
    main.scrollTop = 300;
    callbacks.forEach((cb) => cb());
    expect(main.scrollTop).toBe(1000);
    // il contenuto cresce di 44px nello stesso frame dello scroll al vecchio fondo: scrollTop non è sceso, si resta in fondo
    main.scrollTop = 500;
    fireEvent.scroll(main);
    Object.defineProperty(main, "scrollHeight", { configurable: true, value: 1044 });
    fireEvent.scroll(main);
    callbacks.forEach((cb) => cb());
    expect(main.scrollTop).toBe(1044);
    Object.defineProperty(main, "scrollHeight", { configurable: true, value: 1000 });
    // risalito di 400px: lo scorrimento non salta in fondo
    main.scrollTop = 100;
    fireEvent.scroll(main);
    callbacks.forEach((cb) => cb());
    expect(main.scrollTop).toBe(100);
  });

  test("la scheda fissata si apre anche mentre un invio è in corso (chiude solo all'avvio dell'invio)", async () => {
    setup([message(1, [optionCard()])]);
    fireEvent.click(await screen.findByRole("button", { name: "Sì, prenota" }));
    const region = screen.getByRole("region", { name: "Stato della prenotazione" });
    expect(await screen.findByText(/sta scrivendo/)).toBeInTheDocument();
    fireEvent.click(within(region).getByRole("button"));
    await new Promise((r) => setTimeout(r, 30));
    expect(within(region).getByRole("button", { expanded: true })).toBeInTheDocument();
  });

  test.each([1, 2])("le proposte di un altro campo (%i) restano intere, con il loro stato e il pulsante, anche con la prenotazione fissata", async (count) => {
    const alt = (n: number): ChatWidget => ({
      type: "result_card",
      state: "available",
      title: `Altro Club ${n}`,
      refs: { bookingId: uuid(50), fieldId: uuid(60 + n) },
      actions: [{ id: `alt${n}`, label: "Autorizza questa alternativa", variant: "primary", action: { type: "command", command: "alt_accept" } }],
    });
    const booked: ChatWidget = { type: "result_card", state: "booked", title: "Sporting Club · Campo 5", refs: { bookingId: uuid(50), structureId: uuid(40) }, endsAt: future(25) };
    const alts = Array.from({ length: count }, (_, i) => alt(i + 1));
    const { container } = setup([message(1, [booked]), message(2, alts)], { bookings: () => [bookingView()], active: false, live: () => searchView({ status: "COMPLETED" }) });
    await screen.findByRole("region", { name: "Stato della prenotazione" });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Autorizza questa alternativa" })).toHaveLength(count));
    const cards = [...container.querySelectorAll("article")];
    expect(cards).toHaveLength(count);
    for (const c of cards) expect(c).toHaveAttribute("data-state", "available");
    // solo la prenotazione vera è diventata una riga
    expect(screen.getAllByRole("button", { name: /Vedi lo stato aggiornato/ })).toHaveLength(1);
  });

  test("la scheda di prenotazione passa ad annullata dopo l'aggiornamento di [\"bookings\"], e la scheda fissata esce", async () => {
    let list = [bookingView()];
    const widget: ChatWidget = { type: "result_card", state: "booked", title: "Sporting Club · Campo 5", subtitle: "x", refs: { bookingId: uuid(50), structureId: uuid(40) }, endsAt: future(25) };
    const done = searchView({ status: "COMPLETED", bookingId: uuid(50), options: [{ ...searchView().options[0], state: "booked", optionId: null }] });
    const { qc } = setup([message(1, [widget])], { live: () => done, bookings: () => list, active: false });
    const region = await screen.findByRole("region", { name: "Stato della prenotazione" });
    expect(within(region).getByText("Prenotato")).toBeInTheDocument();
    list = [bookingView({ status: "CANCELLED" })];
    await qc.invalidateQueries({ queryKey: ["bookings"] });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull());
    expect(await screen.findByText("Annullata")).toBeInTheDocument();
  });

  test("il gestore: due schede identiche restano intere, niente riga, niente scheda fissata, niente richiesta a /api/bookings", async () => {
    const fn = stubFetch((url) => {
      if (url.endsWith("/api/me")) return { ...me, user: { ...me.user, role: "gestore" }, canBook: true };
      if (url.includes("/api/chat/history")) return { messages: [message(1, [optionCard()]), message(2, [optionCard()])], nextBefore: null };
    });
    renderApp(<ChatView variant="gestore" />);
    await waitFor(() => expect(screen.getAllByText("Sporting Club")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: /Vedi lo stato aggiornato/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
    expect(fn.mock.calls.some(([u]) => String(u).endsWith("/api/bookings") || String(u).includes("/api/searches/active"))).toBe(false);
  });

  test("«Sì, prenota» in una scheda manda a onAction l'azione e i refs della scheda", async () => {
    stubFetch(() => undefined);
    const onAction = vi.fn();
    const w = optionCard();
    renderApp(<WidgetView widget={w} onAction={onAction} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sì, prenota" }));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: "y" }), undefined, (w as Extract<ChatWidget, { type: "result_card" }>).refs);
  });

  test("senza canBook non c'è scheda fissata né righe", async () => {
    stubFetch((url) => {
      if (url.endsWith("/api/me")) return { ...me, canBook: false };
      if (url.includes("/api/chat/history")) return { messages: [message(1, [optionCard()]), message(2, [optionCard()])], nextBefore: null };
    });
    renderApp(<ChatView />);
    await screen.findAllByText("Sporting Club");
    expect(screen.getAllByText("Sporting Club")).toHaveLength(2);
    expect(screen.queryByRole("region", { name: "Stato della prenotazione" })).toBeNull();
  });
});

describe("Ricerca in corso", () => {
  test("«Sì, prenota» manda una Idempotency-Key e la riusa se il tentativo si ripete", async () => {
    const accept: Array<Record<string, string>> = [];
    let fail = true;
    stubFetch((url, init) => {
      if (url.includes("/accept")) {
        accept.push(init?.headers as Record<string, string>);
        if (fail) {
          fail = false;
          return new Response(JSON.stringify({ error: "x" }), { status: 500 });
        }
        return { status: "booked", bookingId: uuid(50), code: "CC-1", duplicate: false };
      }
      if (url.includes("/api/catalog")) return { fields: [] };
      if (url.includes("/api/searches/")) return { search: searchView() };
    });
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    const btn = await screen.findByRole("button", { name: "Sì, prenota" });
    fireEvent.click(btn);
    await waitFor(() => expect(accept).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Sì, prenota" }));
    await waitFor(() => expect(accept).toHaveLength(2));
    expect(accept[0]!["Idempotency-Key"]).toBeTruthy();
    expect(accept[1]!["Idempotency-Key"]).toBe(accept[0]!["Idempotency-Key"]);
  });

  test("ricerca prenotata: «Ci vediamo in campo!» o «Il tuo preferito è tuo.»", async () => {
    const booked = searchView({ status: "COMPLETED", bookingId: uuid(50), options: [{ ...searchView().options[0], state: "booked" }] });
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: booked }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Il tuo preferito è tuo.")).toBeInTheDocument();
  });

  test("una scheda per struttura: formato e intervallo finché il campo non è assegnato, poi campo e prezzo", async () => {
    const pending = searchView({
      status: "SEARCHING",
      options: [{ ...searchView().options[0], state: "pending", optionId: null, fieldId: null, fieldName: null, priceCents: null }],
    });
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: pending }));
    const { unmount } = renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Sporting Club")).toBeInTheDocument();
    expect(screen.getByText("Calcetto 7")).toBeInTheDocument();
    expect(screen.getByText("€ 80–€ 100")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sì, prenota" })).toBeNull();
    unmount();
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: searchView() }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Campo 5")).toBeInTheDocument();
    expect(screen.getByText("€ 100")).toBeInTheDocument();
  });

  test("contatto con la struttura: l'etichetta sta nella scheda in attesa e sparisce a ricerca chiusa; «nessuna risposta» cambia l'occhiello", async () => {
    const waiting = { ...searchView().options[0], state: "pending" as const, optionId: null, fieldId: null, fieldName: null, priceCents: null, progress: { step: "calling" as const, attempt: 1 } };
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: searchView({ status: "SEARCHING", options: [waiting] }) }));
    const first = renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Tentativo di chiamata n. 1")).toBeInTheDocument();
    first.unmount();

    const silent = { ...waiting, state: "unavailable" as const, progress: null, outcome: "noAnswer" as const };
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: searchView({ status: "SEARCHING", options: [silent, { ...waiting, structureId: uuid(41), structureName: "Altro Club" }] }) }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Nessuna risposta dalla struttura")).toBeInTheDocument();
    expect(screen.queryByText("Non disponibile")).toBeNull();
  });

  test("ricerca esaurita: «Nessuna disponibilità» e «Crea una nuova richiesta»", async () => {
    const none = searchView({ status: "NO_AVAILABILITY", exhausted: true, options: [] });
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: none }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Nessuna disponibilità")).toBeInTheDocument();
    expect(screen.getByText("Crea una nuova richiesta")).toBeInTheDocument();
  });

  test("un'opzione a un altro orario dice quando era stato chiesto (Trello #99)", async () => {
    const asked = "2026-10-30T17:00:00.000Z";
    const alt = searchView({ status: "OPTIONS_AVAILABLE", options: [{ ...searchView().options[0], alternativeTo: asked }] });
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: alt }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText(`Orario proposto dalla struttura: avevi chiesto le ${timeOf(asked)}`)).toBeInTheDocument();
    cleanup();
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: searchView() }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Sporting Club")).toBeInTheDocument();
    expect(screen.queryByText(/Orario proposto dalla struttura/)).toBeNull();
  });

  test("una scheda rifiutata dal giocatore resta «Rifiutato», non «Non disponibile»", async () => {
    const closed = searchView({ status: "NO_AVAILABILITY", exhausted: true, options: [{ ...searchView().options[0], state: "declined", optionId: null }] });
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: closed }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Rifiutato")).toBeInTheDocument();
    expect(screen.queryByText("Non disponibile")).toBeNull();
  });
});

describe("Ricerca chiusa senza disponibilità", () => {
  test("con le schede delle opzioni: titolo «Nessuna disponibilità», schede senza azioni e «Crea una nuova richiesta»", async () => {
    const closed = searchView({ status: "NO_AVAILABILITY", exhausted: true, options: [{ ...searchView().options[0], state: "unavailable", optionId: null }] });
    stubFetch((url) => (url.includes("/api/catalog") ? { fields: [] } : { search: closed }));
    renderApp(<SearchProgress />, { route: `/prenota/ricerca/${uuid(10)}`, path: "/prenota/ricerca/:id" });
    expect(await screen.findByText("Nessuna disponibilità")).toBeInTheDocument();
    expect(screen.getByText("Sporting Club")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sì, prenota" })).toBeNull();
    expect(screen.getByText("Crea una nuova richiesta")).toBeInTheDocument();
  });
});

const preview = {
  startAt: "2026-10-30T19:00:00.000Z",
  endAt: "2026-10-30T20:30:00.000Z",
  mode: "auto",
  criteria: { footballType: 5, radiusKm: 10 },
  profile: null,
  effectiveFirstChoiceStructureId: uuid(40),
  orderedStructureIds: [uuid(40)],
  excludedStructureIds: [],
  list: [{ structureId: uuid(40), structureName: "Sporting Club", rank: 1, fieldIds: [uuid(21), uuid(22)], fieldNames: ["Campo 5", "Campo 6"], minPriceCents: 8000, maxPriceCents: 10000, environments: ["outdoor"], distanceKm: 2, photoUrl: null, availability: null, closedReason: null }],
  candidates: [{ structureId: uuid(40), structureName: "Sporting Club", fieldIds: [uuid(21), uuid(22)], fieldNames: ["Campo 5", "Campo 6"], minPriceCents: 8000, maxPriceCents: 10000, environments: ["outdoor"], distanceKm: 2, photoUrl: null, included: true, availability: null, closedReason: null }],
  fullOrder: [uuid(40)],
  verification: { ok: true, missing: [] },
};

function notificationStub() {
  const requestPermission = vi.fn(async () => "denied");
  vi.stubGlobal("Notification", { permission: "default", requestPermission });
  Object.defineProperty(navigator, "serviceWorker", { value: {}, configurable: true });
  vi.stubGlobal("PushManager", class {});
  return requestPermission;
}

describe("Modulo senza riepilogo (D57) e permesso push (D4)", () => {
  beforeEach(() => {
    saveDraft({ request: { startAt: "2099-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "auto" } } });
    stubFetch((url) => {
      if (url.includes("/searches/preview")) return preview;
      if (url.endsWith("/api/searches")) return new Response(JSON.stringify({ search: searchView({ status: "SEARCHING" }) }), { status: 201 });
    });
  });

  test("modulo: niente «Salva come predefinito» né «Modifica», c'è «Avvia ricerca disponibilità»", async () => {
    renderApp(<SearchForm />, { state: { fromDraft: true } });
    expect(await screen.findByText("Sporting Club")).toBeInTheDocument();
    // una riga per struttura: i campi e l'intervallo di prezzo
    expect(screen.getByText(/2 campi · € 80–€ 100/)).toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.queryByText("Salva come predefinito")).toBeNull();
    expect(screen.queryByText("Autorizza e avvia la ricerca")).toBeNull();
    expect(screen.getByText("Avvia ricerca disponibilità")).toBeInTheDocument();
  });

  test("la modalità del modulo parte con l'anteprima e con la creazione", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/searches/preview")) return preview;
      if (url.endsWith("/api/searches")) return new Response(JSON.stringify({ search: searchView({ status: "SEARCHING" }) }), { status: 201 });
    });
    renderApp(<SearchForm />, { state: { fromDraft: true } });
    await screen.findByText("Sporting Club");
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    await waitFor(() => expect(fetchFn.mock.calls.some(([u]) => String(u).endsWith("/api/searches"))).toBe(true));
    const bodyOf = (match: (u: string) => boolean) => JSON.parse(String(fetchFn.mock.calls.find(([u]) => match(String(u)))![1]!.body));
    expect(bodyOf((u) => u.includes("/searches/preview")).overrides).toEqual({ mode: "auto" });
    const created = bodyOf((u) => u.endsWith("/api/searches"));
    expect(created.overrides).toEqual({ mode: "auto" });
    expect(created).not.toHaveProperty("saveAsDefault");
  });

  test("la ricerca creata toglie la bozza e porta a /prenota/ricerca/:id", async () => {
    const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
    renderApp(<><SearchForm /><Where /></>, { state: { fromDraft: true } });
    await screen.findByText("Sporting Club");
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toMatch(/^\/prenota\/ricerca\//));
    expect(loadDraft()).toBeNull();
  });

  test("il permesso push si chiede all'avvio della ricerca, non al caricamento", async () => {
    const requestPermission = notificationStub();
    renderApp(<SearchForm />, { state: { fromDraft: true }, config: testConfig({ vapidPublicKey: "BPublicKeyDiProvaPublicKeyDiProvaPublicKeyDiProvaPublicKeyDiProva" }) });
    await screen.findByText("Sporting Club");
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Avvia ricerca disponibilità"));
    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
  });

  test("senza chiave VAPID non chiede nulla", async () => {
    const requestPermission = notificationStub();
    expect(await ensurePushSubscription(null)).toBe("skipped");
    expect(requestPermission).not.toHaveBeenCalled();
  });
});

describe("Guardie", () => {
  const meBody = (role: "player" | "gestore") => ({
    user: { id: uuid(1), name: "Luca Rossi", email: "l@e.it", role, phone: null },
    verification: { email: true, phone: true, identity: true, identityMethod: "SPID" },
    missing: [],
    canBook: true,
    primaryChannel: "pwa",
    authMethods: [],
    structures: [],
  });

  function renderGuard(access: "player" | "gestore" | "guest", me: Response) {
    stubFetch((url) => (url.includes("/api/me") ? me : undefined));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <MemoryRouter initialEntries={["/qui"]}>
            <Routes>
              <Route element={<RequireAccess access={access} />}>
                <Route path="/qui" element={<p>pagina protetta</p>} />
              </Route>
              <Route path="/accedi" element={<p>pagina accesso</p>} />
              <Route path="/gestore" element={<p>home gestore</p>} />
              <Route path="/prenota" element={<p>home giocatore</p>} />
            </Routes>
          </MemoryRouter>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  });

  test("anonimo -> /accedi", async () => {
    renderGuard("player", new Response("{}", { status: 401 }));
    expect(await screen.findByText("pagina accesso")).toBeInTheDocument();
  });

  test("giocatore su route gestore -> /prenota", async () => {
    renderGuard("gestore", new Response(JSON.stringify(meBody("player")), { status: 200 }));
    expect(await screen.findByText("home giocatore")).toBeInTheDocument();
  });

  test("gestore su route giocatore -> /gestore", async () => {
    renderGuard("player", new Response(JSON.stringify(meBody("gestore")), { status: 200 }));
    expect(await screen.findByText("home gestore")).toBeInTheDocument();
  });

  test("ruolo giusto: mostra la pagina", async () => {
    renderGuard("player", new Response(JSON.stringify(meBody("player")), { status: 200 }));
    expect(await screen.findByText("pagina protetta")).toBeInTheDocument();
  });

  test("route guest con sessione -> home del ruolo", async () => {
    renderGuard("guest", new Response(JSON.stringify(meBody("player")), { status: 200 }));
    expect(await screen.findByText("home giocatore")).toBeInTheDocument();
  });
});

describe("Nuova chat", () => {
  test("pulsante -> dialog -> reset sul server -> cronologia svuotata e intro di nuovo vuota", async () => {
    let cleared = false;
    const msg = { id: uuid(9), role: "assistant", text: "Ciao dal passato", widgets: [], createdAt: "2026-11-01T10:00:00.000Z" };
    const fetchFn = stubFetch((url, init) => {
      if (url.endsWith("/api/chat/reset") && init?.method === "POST") {
        cleared = true;
        return new Response(null, { status: 204 });
      }
      if (url.includes("/api/chat/history")) return { messages: cleared ? [] : [msg], nextBefore: null };
    });
    renderApp(<ChatView intro={({ empty }) => <p>{empty ? "intro vuota" : "intro piena"}</p>} />);
    expect(await screen.findByText("Ciao dal passato")).toBeInTheDocument();
    expect(screen.getByText("intro piena")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Nuova chat"));
    expect(screen.getByText("Cancellare la conversazione e ricominciare?")).toBeInTheDocument();
    expect(cleared).toBe(false);
    fireEvent.click(screen.getByText("Conferma"));

    await waitFor(() => expect(screen.getByText("intro vuota")).toBeInTheDocument());
    expect(screen.queryByText("Ciao dal passato")).toBeNull();
    expect(fetchFn.mock.calls.some(([u, i]) => String(u).endsWith("/api/chat/reset") && i?.method === "POST")).toBe(true);
  });

  test("Annulla chiude il dialog senza chiamare il server", async () => {
    const fetchFn = stubFetch((url) => (url.includes("/api/chat/history") ? { messages: [], nextBefore: null } : undefined));
    renderApp(<ChatView />);
    await screen.findByText("Nuova chat");
    fireEvent.click(screen.getByText("Nuova chat"));
    fireEvent.click(screen.getByText("Annulla"));
    expect(fetchFn.mock.calls.some(([u]) => String(u).endsWith("/api/chat/reset"))).toBe(false);
  });
});

describe("Chat: niente messaggi persi dopo l'invio (#69)", () => {
  const mk = (n: number, role: "user" | "assistant", text: string) => ({ id: uuid(n), role, text, widgets: [], createdAt: `2026-11-01T10:00:0${n}.000Z` });
  const PH = "Scrivi";

  /** POST controllabile; dopo il primo caricamento la cronologia non risponde mai (rifetch appeso). */
  function setup(initial: ReturnType<typeof mk>[]) {
    const posts: Array<{ body: { text: string }; resolve: (m: ReturnType<typeof mk>[]) => void }> = [];
    let historyCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/chat/history")) {
          if (historyCalls++ === 0) return new Response(JSON.stringify({ messages: initial, nextBefore: null }), { status: 200 });
          return new Promise<Response>(() => undefined);
        }
        if (url.endsWith("/api/chat/messages") && init?.method === "POST") {
          return new Promise<Response>((resolve) => {
            posts.push({ body: JSON.parse(String(init.body)), resolve: (messages) => resolve(new Response(JSON.stringify({ messages }), { status: 200 })) });
          });
        }
        return new Response("{}", { status: 404 });
      }),
    );
    return posts;
  }
  const type = (text: string) => {
    fireEvent.change(screen.getByLabelText(PH), { target: { value: text } });
    fireEvent.submit(screen.getByLabelText(PH).closest("form")!);
  };

  test("POST in corso: storico e bolla visibili; alla risposta entrambi i messaggi compaiono subito, senza buchi", async () => {
    const posts = setup([mk(1, "assistant", "Messaggio salvato")]);
    const emptyStates: boolean[] = [];
    renderApp(<ChatView composerPlaceholder={PH} intro={({ empty }) => { emptyStates.push(empty); return null; }} />);
    await screen.findByText("Messaggio salvato");
    type("Ciao campo");
    expect(screen.getByText("Messaggio salvato")).toBeInTheDocument();
    expect(screen.getByText("Ciao campo")).toBeInTheDocument();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(document.body.dataset.chatBusy).toBe("1");

    const observed: boolean[] = [];
    const mo = new MutationObserver(() => observed.push(screen.queryByText("Ciao campo") !== null));
    mo.observe(document.body, { childList: true, subtree: true });
    await act(async () => posts[0]!.resolve([mk(2, "user", "Ciao campo"), mk(3, "assistant", "Risposta")]));
    mo.disconnect();
    expect(screen.getByText("Risposta")).toBeInTheDocument();
    expect(screen.getAllByText("Ciao campo")).toHaveLength(1);
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every(Boolean)).toBe(true);
    expect(document.body.dataset.chatBusy).toBeUndefined();
  });

  test("cronologia arrivata prima della risposta (SSE a turno in corso): il messaggio non compare due volte", async () => {
    let saved = [mk(1, "assistant", "Messaggio salvato"), mk(2, "user", "Ciao campo")];
    const posts = setup([mk(1, "assistant", "Messaggio salvato")]);
    const fetchFn = vi.mocked(fetch);
    const base = fetchFn.getMockImplementation()!;
    let calls = 0;
    fetchFn.mockImplementation(async (input, init) => {
      if (String(input).includes("/api/chat/history") && calls++ > 0) return new Response(JSON.stringify({ messages: saved, nextBefore: null }), { status: 200 });
      return base(input, init);
    });
    const { qc } = renderApp(<ChatView composerPlaceholder={PH} />);
    await screen.findByText("Messaggio salvato");
    type("Ciao campo");
    await waitFor(() => expect(posts).toHaveLength(1));
    await act(async () => void (await qc.invalidateQueries({ queryKey: CHAT_KEY })));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(screen.getAllByText("Ciao campo")).toHaveLength(1);
    saved = [...saved, mk(3, "assistant", "Risposta")];
    await act(async () => posts[0]!.resolve([mk(2, "user", "Ciao campo"), mk(3, "assistant", "Risposta")]));
    expect(screen.getAllByText("Ciao campo")).toHaveLength(1);
    expect(screen.getByText("Risposta")).toBeInTheDocument();
  });

  test("chat vuota: l'intro non torna mai vuota dopo l'invio", async () => {
    const posts = setup([]);
    const emptyStates: boolean[] = [];
    renderApp(<ChatView composerPlaceholder={PH} intro={({ empty }) => { emptyStates.push(empty); return null; }} />);
    await waitFor(() => expect(emptyStates).toContain(true));
    type("Primo");
    await waitFor(() => expect(posts).toHaveLength(1));
    const from = emptyStates.length;
    await act(async () => posts[0]!.resolve([mk(2, "user", "Primo"), mk(3, "assistant", "Eccomi")]));
    expect(screen.getByText("Eccomi")).toBeInTheDocument();
    expect(emptyStates.slice(from - 1).every((e) => e === false)).toBe(true);
  });

  test("due invii ravvicinati: ogni messaggio una volta sola e nessuna bolla pendente", async () => {
    const posts = setup([]);
    renderApp(<ChatView composerPlaceholder={PH} />);
    await screen.findByLabelText(PH);
    type("Uno");
    type("Due");
    await waitFor(() => expect(posts).toHaveLength(2));
    await act(async () => posts[0]!.resolve([mk(1, "user", "Uno"), mk(2, "assistant", "R1")]));
    await act(async () => posts[1]!.resolve([mk(3, "user", "Due"), mk(4, "assistant", "R2")]));
    expect(screen.getAllByText("Uno")).toHaveLength(1);
    expect(screen.getAllByText("Due")).toHaveLength(1);
    expect(screen.getByText("R1")).toBeInTheDocument();
    expect(screen.getByText("R2")).toBeInTheDocument();
    expect(screen.queryByText(/sta scrivendo/)).toBeNull();
  });

  test("pageReady che torna falso: i messaggi gia mostrati restano", async () => {
    setup([mk(1, "assistant", "Messaggio salvato")]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (ready: boolean) => (
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter>
              <ChatView pageReady={ready} />
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(true));
    await screen.findByText("Messaggio salvato");
    rerender(tree(false));
    expect(screen.getByText("Messaggio salvato")).toBeInTheDocument();
  });
});

describe("Row: indicatore di testo", () => {
  test("il testo sta nello span interno che si centra come un blocco", () => {
    render(
      <MemoryRouter>
        <Row indicator="17:00–18:30" title="Campo 1" />
      </MemoryRouter>,
    );
    const text = screen.getByText("17:00–18:30");
    expect(text.tagName).toBe("SPAN");
    expect(text.className).toMatch(/indicatorText/);
    expect(text.parentElement?.className).toMatch(/indicator/);
  });
});

describe("La tua posizione", () => {
  const prefs = (home: { lat: number; lng: number; label: string | null } | null) => ({
    orderedStructureIds: [],
    excludedStructureIds: [],
    automaticBookingDefault: false,
    footballType: null,
    radiusKm: 10,
    environment: null,
    maxPriceCents: null,
    home,
  });
  const meBody = {
    user: { id: uuid(1), name: "Luca Rossi", email: "l@e.it", role: "player", phone: null },
    verification: { email: true, phone: true, identity: true, identityMethod: "SPID" },
    missing: [],
    canBook: true,
    primaryChannel: "pwa",
    authMethods: [],
    structures: [],
  };
  const results = [
    { label: "Via Roma, Torino", lat: 45.07, lng: 7.68, street: "Via Roma", houseNumber: null, postalCode: "10121", city: "Torino", province: "TO" },
    { label: "Via Roma, Napoli", lat: 40.84, lng: 14.25, street: "Via Roma", houseNumber: null, postalCode: "80132", city: "Napoli", province: "NA" },
  ];

  beforeEach(() => {
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  });

  test("la riga di Account porta alla pagina", async () => {
    stubFetch((url) => (url.includes("/api/me/prefs") ? prefs(null) : url.includes("/api/me") ? meBody : undefined));
    renderApp(<Account />);
    const link = (await screen.findByText("La tua posizione")).closest("a");
    expect(link).toHaveAttribute("href", "/account/posizione");
  });

  const renderPosition = () =>
    renderApp(
      <Routes>
        <Route path="/account/posizione" element={<Position />} />
        <Route path="/account" element={<p>pagina account</p>} />
      </Routes>,
      { route: "/account/posizione", path: "/*" },
    );

  test("scelta del candidato: nessun salvataggio finché non si preme «Salva posizione predefinita»", async () => {
    const calls: string[] = [];
    let saved: unknown = null;
    stubFetch((url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.includes("/api/geo/suggest")) return { results };
      if (url.endsWith("/api/me/home") && init?.method === "PUT") {
        saved = JSON.parse(String(init.body));
        return prefs({ lat: 40.84, lng: 14.25, label: "Via Roma, Napoli" });
      }
      if (url.includes("/api/me/prefs")) return prefs(null);
    });
    renderPosition();
    const input = await screen.findByRole("combobox", { name: "Dove ti trovi?" });
    fireEvent.change(input, { target: { value: "Vi" } });
    // nessuna ricerca per il testo troppo corto
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(calls.filter((c) => c.includes("/api/geo/suggest"))).toHaveLength(0);
    fireEvent.change(input, { target: { value: "Via Roma" } });
    fireEvent.click(await screen.findByText("Via Roma, Napoli"));
    expect(input).toHaveValue("Via Roma, Napoli");
    expect(calls.some((c) => c.startsWith("PUT"))).toBe(false);
    fireEvent.click(screen.getByText("Salva posizione predefinita"));
    await screen.findByText("pagina account");
    expect(saved).toEqual({ home: { lat: 40.84, lng: 14.25, label: "Via Roma, Napoli" } });
    // una sola ricerca: quella del testo lungo abbastanza
    expect(calls.filter((c) => c.includes("/api/geo/suggest"))).toHaveLength(1);
  });

  test("modificare il testo dopo la scelta disabilita il salvataggio", async () => {
    stubFetch((url) => {
      if (url.includes("/api/geo/suggest")) return { results };
      if (url.includes("/api/me/prefs")) return prefs(null);
    });
    renderPosition();
    const input = await screen.findByRole("combobox", { name: "Dove ti trovi?" });
    fireEvent.change(input, { target: { value: "Via Roma" } });
    fireEvent.click(await screen.findByText("Via Roma, Napoli"));
    const saveBtn = screen.getByText("Salva posizione predefinita");
    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.change(input, { target: { value: "Via Roma, Napol" } });
    expect(saveBtn).toBeDisabled();
  });

  test("la posizione presente compare nell'input; svuotare e salvare la azzera", async () => {
    let body: unknown = null;
    stubFetch((url, init) => {
      if (url.endsWith("/api/me/home") && init?.method === "PUT") {
        body = JSON.parse(String(init.body));
        return prefs(null);
      }
      if (url.includes("/api/me/prefs")) return prefs({ lat: 45.07, lng: 7.68, label: "Via Roma, Torino" });
    });
    renderPosition();
    const input = await screen.findByRole("combobox", { name: "Dove ti trovi?" });
    await waitFor(() => expect(input).toHaveValue("Via Roma, Torino"));
    expect(screen.queryByText("Rimuovi")).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByText("Salva posizione predefinita"));
    await screen.findByText("pagina account");
    expect(body).toEqual({ home: null });
  });

  test("niente raggio: né slider né «Raggio massimo», il body resta la sola posizione", async () => {
    let body: unknown = null;
    stubFetch((url, init) => {
      if (url.endsWith("/api/me/home") && init?.method === "PUT") {
        body = JSON.parse(String(init.body));
        return prefs({ lat: 45.07, lng: 7.68, label: "Via Roma, Torino" });
      }
      if (url.includes("/api/me/prefs")) return { ...prefs({ lat: 45.07, lng: 7.68, label: "Via Roma, Torino" }), radiusKm: 15 };
    });
    renderPosition();
    await screen.findByText("Salva posizione predefinita");
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByText("Raggio massimo")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Salva posizione predefinita" })).not.toBeDisabled());
    fireEvent.click(screen.getByText("Salva posizione predefinita"));
    await screen.findByText("pagina account");
    expect(body).toEqual({ home: { lat: 45.07, lng: 7.68, label: "Via Roma, Torino" } });
  });

  test("«Usa la mia posizione»: coordinate del dispositivo, indirizzo inverso, poi salvataggio", async () => {
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => ok({ coords: { latitude: 41.88, longitude: 12.45 } }) } });
    const urls: string[] = [];
    let body: unknown = null;
    stubFetch((url, init) => {
      urls.push(url);
      if (url.includes("/api/geo/reverse")) return { results: [{ label: "Via di Monteverde, Roma", lat: 41.88, lng: 12.45, street: "Via di Monteverde", houseNumber: null, postalCode: null, city: "Roma", province: "RM" }] };
      if (url.endsWith("/api/me/home") && init?.method === "PUT") {
        body = JSON.parse(String(init.body));
        return prefs({ lat: 41.88, lng: 12.45, label: "Via di Monteverde, Roma" });
      }
      if (url.includes("/api/me/prefs")) return prefs(null);
    });
    renderPosition();
    const input = await screen.findByRole("combobox", { name: "Dove ti trovi?" });
    fireEvent.click(screen.getByText("⌖ Usa la mia posizione"));
    await waitFor(() => expect(input).toHaveValue("Via di Monteverde, Roma"));
    expect(urls.some((u) => u.includes("lat=41.88") && u.includes("lng=12.45"))).toBe(true);
    fireEvent.click(screen.getByText("Salva posizione predefinita"));
    await screen.findByText("pagina account");
    expect(body).toEqual({ home: { lat: 41.88, lng: 12.45, label: "Via di Monteverde, Roma" } });
  });

  test("posizione del dispositivo negata: messaggio e nessuna scelta", async () => {
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: (_ok: unknown, fail: () => void) => fail() } });
    stubFetch((url) => (url.includes("/api/me/prefs") ? prefs(null) : undefined));
    renderPosition();
    const input = await screen.findByRole("combobox", { name: "Dove ti trovi?" });
    fireEvent.click(screen.getByText("⌖ Usa la mia posizione"));
    expect(await screen.findByText("Posizione del dispositivo non disponibile. Cerca un indirizzo.")).toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(screen.getByText("⌖ Usa la mia posizione")).toBeEnabled();
  });

  test("l'esito della geolocalizzazione arrivato dopo una scelta o una modifica non sovrascrive", async () => {
    let finish: (() => void) | undefined;
    vi.stubGlobal("navigator", {
      ...navigator,
      geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => (finish = () => ok({ coords: { latitude: 41.88, longitude: 12.45 } })) },
    });
    stubFetch((url) => {
      if (url.includes("/api/geo/reverse")) return { results: [{ label: "Via di Monteverde, Roma", lat: 41.88, lng: 12.45, street: "Via di Monteverde", houseNumber: null, postalCode: null, city: "Roma", province: "RM" }] };
      if (url.includes("/api/geo/suggest")) return { results };
      if (url.includes("/api/me/prefs")) return prefs(null);
    });
    renderPosition();
    const input = await screen.findByRole("combobox", { name: "Dove ti trovi?" });
    // 1) l'utente scrive mentre il dispositivo risponde
    fireEvent.click(screen.getByText("⌖ Usa la mia posizione"));
    fireEvent.change(input, { target: { value: "Via Ro" } });
    finish!();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(input).toHaveValue("Via Ro");
    // 2) l'utente sceglie un candidato mentre il dispositivo risponde
    fireEvent.change(input, { target: { value: "Via Roma" } });
    fireEvent.click(screen.getByText("⌖ Usa la mia posizione"));
    fireEvent.click(await screen.findByText("Via Roma, Napoli"));
    finish!();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(input).toHaveValue("Via Roma, Napoli");
    expect(screen.getByText("⌖ Usa la mia posizione")).toBeEnabled();
  });

});
