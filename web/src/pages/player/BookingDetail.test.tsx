import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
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
  authMethods: [],
  structures: [],
};
const base = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 1000, structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", searchId: null, cancellationFreeWindowMinutes: null, conflict: null, cancelledAfterConflict: false, cancellation: null, notes: [], createdAt: "2026-11-01T10:00:00.000Z" };

function show(booking: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/api/me") ? me : url.includes("/alternatives") ? { conflictId: uuid(9), options: [] } : url.includes("/api/bookings/") ? { booking } : undefined;
      return new Response(JSON.stringify(body ?? { error: "not_found" }), { status: body ? 200 : 404 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/storico/${base.id}`]}>
            <Routes>
              <Route path="/storico/:bookingId" element={<BookingDetail />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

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
    show({ ...base, status: "CANCELLED", cancelledAfterConflict: true, conflict: { id: uuid(9), status: "declined", reason: "other: Campo allagato", reasonCode: "other", details: "Campo allagato" }, cancellation: { by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo allagato" } } });
    expect(await screen.findByRole("heading", { name: "Prenotazione annullata" })).toBeInTheDocument();
    expect(screen.getByText("Annullata dopo il problema segnalato dalla struttura: Campo allagato.")).toBeInTheDocument();
  });

  test("annullata: niente doppio punto; sostituita: riga dedicata; «Altro» storico senza testo: nessuna riga Motivo", async () => {
    show({ ...base, status: "CANCELLED", cancellation: { by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo chiuso." } } });
    expect(await screen.findByText("Annullata dopo il problema segnalato dalla struttura: Campo chiuso.")).toBeInTheDocument();
  });

  test("sostituita con un'altra struttura: motivo nella riga", async () => {
    show({ ...base, status: "CANCELLED", cancellation: { by: "player", reason: "replaced", structureReason: { code: "closure", details: null } } });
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

  test("senza avvisi: resta la nota «Comunicazioni sulla partita disponibili qui.»", async () => {
    show(base);
    expect(await screen.findByText("Comunicazioni sulla partita disponibili qui.")).toBeInTheDocument();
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
