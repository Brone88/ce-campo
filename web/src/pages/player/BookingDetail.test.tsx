import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { BookingDetail } from "./BookingDetail";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = {
  user: { id: uuid(1), name: "Nome", email: "n@example.com", role: "player", phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: [],
};
const base = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 1000, structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", searchId: null, cancellationFreeWindowMinutes: null, conflict: null, cancelledAfterConflict: false, cancellation: null, notes: [], createdAt: "2026-11-01T10:00:00.000Z" };

function show(booking: unknown, opts: { cancel?: () => Response; retry?: () => Response; notices?: unknown[] } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (opts.cancel && init?.method === "POST" && url.endsWith("/cancel")) return opts.cancel();
      if (opts.retry && init?.method === "POST" && url.endsWith("/retry-search")) return opts.retry();
      const body = url.includes("/api/me") ? me : url.includes("/api/notices") ? { notices: { [base.structureId]: opts.notices ?? [] } } : url.includes("/alternatives") ? { conflictId: uuid(9), options: [] } : url.includes("/api/bookings/") ? { booking } : undefined;
      return new Response(JSON.stringify(body ?? { error: "not_found" }), { status: body ? 200 : 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/storico/${base.id}`]}>
            <Routes>
              <Route path="/storico/:bookingId" element={<BookingDetail />} />
              <Route path="/prenota" element={<p>Pagina ricerca</p>} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("giocatore: dettaglio prenotazione, ritorno alla lista", () => {
  test("«Torna alle tue partite» porta a /storico", async () => {
    show({ ...base });
    expect(await screen.findByRole("heading", { name: "Prenotazione confermata" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torna alle tue partite" })).toHaveAttribute("href", "/storico");
  });
});

describe("giocatore: dettaglio prenotazione, il motivo si vede sempre (Trello #79)", () => {
  test("problema segnalato: «Motivo: …» con il testo del gestore, o l'etichetta se manca", async () => {
    show({ ...base, status: "CONFLICT_REPORTED", conflict: { id: uuid(9), status: "open", reason: "other: Campo allagato", reasonCode: "other", details: "Campo allagato" } });
    expect(await screen.findByText("Motivo: Campo allagato")).toBeInTheDocument();
  });

  test("problema segnalato senza testo: etichetta «Già occupato»", async () => {
    show({ ...base, status: "CONFLICT_REPORTED", conflict: { id: uuid(9), status: "open", reason: "already_busy", reasonCode: "already_busy", details: null } });
    expect(await screen.findByText("Motivo: Già occupato")).toBeInTheDocument();
  });

  test("annullata dopo il problema: titolo e riga con il motivo", async () => {
    show({ ...base, status: "CANCELLED", cancelledAfterConflict: true, conflict: { id: uuid(9), status: "declined", reason: "other: Campo allagato", reasonCode: "other", details: "Campo allagato" }, cancellation: { by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo allagato", fromClosure: false } } });
    expect(await screen.findByRole("heading", { name: "Prenotazione annullata" })).toBeInTheDocument();
    expect(screen.getByText("Annullata dopo il problema segnalato dalla struttura: Campo allagato.")).toBeInTheDocument();
  });

  test("annullata: niente doppio punto; sostituita: riga dedicata; «Altro» storico senza testo: nessuna riga Motivo", async () => {
    show({ ...base, status: "CANCELLED", cancellation: { by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo chiuso.", fromClosure: false } } });
    expect(await screen.findByText("Annullata dopo il problema segnalato dalla struttura: Campo chiuso.")).toBeInTheDocument();
  });

  test("sostituita con un'altra struttura: motivo nella riga", async () => {
    show({ ...base, status: "CANCELLED", cancellation: { by: "player", reason: "replaced", structureReason: { code: "closure", details: null, fromClosure: true } } });
    expect(await screen.findByText("Sostituita con un'altra struttura dopo il problema segnalato: Chiusura.")).toBeInTheDocument();
  });

  test("«Altro» storico senza testo: nessuna riga «Motivo»", async () => {
    show({ ...base, status: "CONFLICT_REPORTED", conflict: { id: uuid(9), status: "open", reason: "other", reasonCode: "other", details: null } });
    expect(await screen.findByRole("heading", { name: "Problema segnalato dalla struttura" })).toBeInTheDocument();
    expect(screen.queryByText(/^Motivo:/)).toBeNull();
  });
});

describe("giocatore: comunicazioni dalla struttura (Trello #79 S2)", () => {
  test("con avvisi: sezione «Comunicazioni dalla struttura» e niente nota generica", async () => {
    show({ ...base, notes: [{ id: uuid(9), text: "Le docce non funzionano", createdAt: "2026-11-10T10:00:00.000Z" }] });
    expect(await screen.findByText("Comunicazioni dalla struttura")).toBeInTheDocument();
    expect(screen.getByText("Le docce non funzionano")).toBeInTheDocument();
    expect(screen.queryByText("Comunicazioni sulla partita disponibili qui.")).toBeNull();
  });

  test("senza avvisi: nessuna nota generica né sezione avvisi", async () => {
    show(base);
    await screen.findByRole("link", { name: "Organizza un’altra partita" });
    expect(screen.queryByText("Comunicazioni sulla partita disponibili qui.")).toBeNull();
    expect(screen.queryByText("Comunicazioni dalla struttura")).toBeNull();
  });
  test("avvisi visibili anche con problema segnalato o prenotazione annullata", async () => {
    const notes = [{ id: uuid(9), text: "Le docce non funzionano", createdAt: "2026-11-10T10:00:00.000Z" }];
    show({ ...base, status: "CONFLICT_REPORTED", conflict: { id: uuid(9), status: "open", reason: "closure", reasonCode: "closure", details: null }, notes });
    expect(await screen.findByText("Comunicazioni dalla struttura")).toBeInTheDocument();
    expect(screen.getByText("Le docce non funzionano")).toBeInTheDocument();
  });

  test("prenotazione annullata: gli avvisi restano", async () => {
    show({ ...base, status: "CANCELLED", cancellation: { by: "player", reason: "player", structureReason: null }, notes: [{ id: uuid(9), text: "Le docce non funzionano", createdAt: "2026-11-10T10:00:00.000Z" }] });
    expect(await screen.findByText("Comunicazioni dalla struttura")).toBeInTheDocument();
  });
});

describe("giocatore: annullare la prenotazione prima dell'inizio (Trello #79 S3)", () => {
  const future = { ...base, startAt: "2037-06-11T17:00:00.000Z", endAt: "2037-06-11T18:30:00.000Z" };
  const ok = () => new Response(JSON.stringify({ status: "cancelled" }), { status: 200 });

  test("azioni in ordine; «Annulla la prenotazione» apre la conferma in pagina e «Indietro» la chiude", async () => {
    show(future);
    const cancel = await screen.findByRole("button", { name: "Annulla la prenotazione" });
    const directions = screen.getByText("Apri indicazioni");
    const another = screen.getByText("Organizza un’altra partita");
    const before = (x: Node, y: Node) => Boolean(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(directions, another)).toBe(true);
    expect(before(another, cancel)).toBe(true);
    fireEvent.click(cancel);
    expect(screen.getByText("Annullando liberi il campo e la struttura viene avvisata.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Conferma annullamento" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Annulla la prenotazione" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Indietro" }));
    expect(screen.queryByText("Annullando liberi il campo e la struttura viene avvisata.")).toBeNull();
    expect(screen.getByRole("button", { name: "Annulla la prenotazione" })).toBeInTheDocument();
  });

  test("conferma: POST /cancel con chiave di idempotenza, toast «Prenotazione annullata.»", async () => {
    const fetchMock = show(future, { cancel: ok });
    fireEvent.click(await screen.findByRole("button", { name: "Annulla la prenotazione" }));
    fireEvent.click(screen.getByRole("button", { name: "Conferma annullamento" }));
    expect(await screen.findByText("Prenotazione annullata.")).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([u, i]) => String(u).endsWith(`/api/bookings/${base.id}/cancel`) && i?.method === "POST");
    expect(call).toBeDefined();
    expect(new Headers(call![1]!.headers).get("idempotency-key")).toBeTruthy();
  });

  test.each([
    ["already_started", "La partita è già iniziata."],
    ["not_active", "Questa prenotazione non è più attiva."],
  ])("errore %s: toast dedicato", async (code, message) => {
    show(future, { cancel: () => new Response(JSON.stringify({ error: code }), { status: 409 }) });
    fireEvent.click(await screen.findByRole("button", { name: "Annulla la prenotazione" }));
    fireEvent.click(screen.getByRole("button", { name: "Conferma annullamento" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Conferma annullamento" })).toBeNull());
  });

  test("partita già iniziata: l'azione di annullamento non c'è", async () => {
    show({ ...base, startAt: "2020-06-11T17:00:00.000Z", endAt: "2020-06-11T18:30:00.000Z" });
    expect(await screen.findByRole("link", { name: "Apri indicazioni" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Annulla la prenotazione" })).toBeNull();
  });

  test("annullata dal giocatore da un conflitto: solo «Hai annullato questa prenotazione.», mai «dopo il problema segnalato»", async () => {
    show({ ...future, status: "CANCELLED", cancelledAfterConflict: true, conflict: { id: uuid(9), status: "declined", reason: "closure", reasonCode: "closure", details: null }, cancellation: { by: "player", reason: "player", structureReason: null } });
    expect(await screen.findByText("Hai annullato questa prenotazione.")).toBeInTheDocument();
    expect(screen.queryByText(/dopo il problema segnalato/)).toBeNull();
  });

  test("annullata dalla struttura (S3b): «Annullata dalla struttura: {motivo}.» e «Cerca un altro campo» solo se offerto", async () => {
    const cancelled = { ...future, status: "CANCELLED", cancelledAfterConflict: true, conflict: { id: uuid(9), status: "declined", reason: "other: Campo allagato", reasonCode: "other", details: "Campo allagato" }, cancellation: { by: "gestore", reason: "structure", structureReason: { code: "other", details: "Campo allagato", fromClosure: false } } };
    show({ ...cancelled, retrySearchAvailable: false });
    expect(await screen.findByText("Annullata dalla struttura: Campo allagato.")).toBeInTheDocument();
    expect(screen.queryByText(/dopo il problema segnalato/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Cerca un altro campo" })).toBeNull();
  });

  test("«Cerca un altro campo»: avvia la nuova ricerca e porta alla sua pagina", async () => {
    const searchId = uuid(55);
    const fetchMock = show(
      { ...future, status: "CANCELLED", cancellation: { by: "gestore", reason: "structure", structureReason: { code: "closure", details: null, fromClosure: true } }, retrySearchAvailable: true },
      { retry: () => new Response(JSON.stringify({ status: "started", searchId }), { status: 200 }) },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Cerca un altro campo" }));
    expect(await screen.findByText("Pagina ricerca")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u, i]) => String(u).endsWith(`/api/bookings/${base.id}/retry-search`) && i?.method === "POST")).toBe(true);
  });

  test.each([
    [409, "in_progress", "Sto già cercando un altro campo."],
    [422, "no_eligible_fields", "Non trovo altri campi per quell'orario."],
    [409, "active_search_exists", "Hai già una ricerca in corso."],
    [429, "too_many_searches", "Hai avviato molte ricerche in poco tempo. Aspetta un po' e riprova."],
  ])("«Cerca un altro campo» rifiutato (%i %s): toast «%s»", async (status, error, message) => {
    show(
      { ...future, status: "CANCELLED", cancellation: { by: "gestore", reason: "structure", structureReason: { code: "closure", details: null, fromClosure: true } }, retrySearchAvailable: true },
      { retry: () => new Response(JSON.stringify({ error }), { status }) },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Cerca un altro campo" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  test("annullata dal giocatore: «Hai annullato questa prenotazione.», niente azione di annullamento", async () => {
    show({ ...future, status: "CANCELLED", cancellation: { by: "player", reason: "player", structureReason: null } });
    expect(await screen.findByRole("heading", { name: "Prenotazione annullata" })).toBeInTheDocument();
    expect(screen.getByText("Hai annullato questa prenotazione.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Annulla la prenotazione" })).toBeNull();
  });
});

describe("giocatore: avvisi attivi nel dettaglio prenotazione (Trello #63)", () => {
  const notice = (id: string, text: string, fieldId: string | null, fieldName: string | null) => ({ id, text, fieldId, fieldName, createdAt: "2026-11-10T10:00:00.000Z", startsAt: null, endsAt: null });
  const notices = [notice("a", "Parcheggio chiuso", null, null), notice("b", "Docce fredde", base.fieldId, "Campo 2"), notice("c", "Altro campo allagato", uuid(4), "Campo 5")];
  const future = { endAt: "2099-01-01T18:30:00.000Z", startAt: "2099-01-01T17:00:00.000Z" };

  test("prenotazione BOOKED non finita: sezione con gli avvisi della struttura e del suo campo, senza quelli degli altri campi", async () => {
    show({ ...base, ...future }, { notices });
    const list = await screen.findByRole("list", { name: "Avvisi attivi" });
    expect(screen.getAllByRole("heading", { name: "Avvisi attivi" })).toHaveLength(1);
    expect(list).toHaveTextContent("Parcheggio chiuso");
    expect(list).toHaveTextContent("Docce fredde");
    expect(list).not.toHaveTextContent("Altro campo allagato");
  });

  test("prenotazione finita: nessuna sezione e nessuna richiesta degli avvisi", async () => {
    const fetchMock = show({ ...base }, { notices });
    expect(await screen.findByText("CC-1")).toBeInTheDocument();
    expect(screen.queryByText("Parcheggio chiuso")).toBeNull();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/notices"))).toBe(false);
  });

  test("prenotazione con problema segnalato: nessuna sezione", async () => {
    show({ ...base, ...future, status: "CONFLICT_REPORTED", conflict: { id: uuid(9), status: "open", reason: "already_busy", reasonCode: "already_busy", details: null } }, { notices });
    expect(await screen.findByText("Motivo: Già occupato")).toBeInTheDocument();
    expect(screen.queryByText("Parcheggio chiuso")).toBeNull();
  });
});
