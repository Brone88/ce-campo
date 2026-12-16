import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AppConfig } from "@cecampo/shared";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { PlayerFrame } from "../frames";
import { PlayerNotifications } from "./Notifications";
import { PlayerBell } from "./PlayerBell";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const future = (days: number, hour = 19) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};
const past = () => future(-3);
const end = (iso: string) => new Date(new Date(iso).getTime() + 90 * 60_000).toISOString();

const me = {
  user: { id: uuid(1), name: "Luca Rossi", email: "l@example.it", role: "player", phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "pwa",
  authMethods: [], tutorialHidden: true,
  structures: [],
};

const booking = (n: number, over: object = {}) => {
  const startAt = future(5);
  return {
    id: uuid(n),
    code: `C${n}`,
    status: "BOOKED",
    origin: "cecampo",
    startAt,
    endAt: end(startAt),
    priceCents: 6000,
    structureId: uuid(2),
    structureName: `Circolo ${n}`,
    structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null },
    fieldId: uuid(3),
    fieldName: "Campo 1",
    searchId: null,
    cancellationFreeWindowMinutes: null,
    conflict: null,
    cancelledAfterConflict: false,
    cancellation: null,
    notes: [],
    moveRequest: null,
    createdAt: past(),
    ...over,
  };
};
const move = (startAt = future(8)) => ({ id: uuid(90), requestedBy: "gestore", status: "pending", toStartAt: startAt, toEndAt: end(startAt), toFieldId: uuid(3), toFieldName: "Campo 1", toPriceCents: 6000, note: null });
const searchView = (state = "available") => ({
  id: uuid(10),
  status: "OPTIONS_AVAILABLE",
  mode: "manual",
  startAt: future(2),
  endAt: end(future(2)),
  createdAt: past(),
  effectiveFirstChoiceStructureId: null,
  snapshot: {},
  exhausted: false,
  bookingId: null,
  options: [{ optionId: uuid(30), fieldId: uuid(21), fieldName: "Campo 5", fieldCount: 1, fieldIds: [uuid(21)], structureId: uuid(40), structureName: "Sporting Club", footballType: 7, startAt: future(2), endAt: end(future(2)), rank: 1, state, priceCents: 10000, priceMinCents: 8000, priceMaxCents: 10000, photoUrl: null, progress: null, outcome: null, closedReason: null, alternativeTo: null }],
});

interface Data {
  bookings?: object[];
  search?: object | null;
  canBook?: boolean;
  role?: string;
  failBookings?: boolean;
  failSearch?: boolean;
  config?: AppConfig;
}

function setup(ui: ReactElement, data: Data) {
  const state = { ...data };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      const fail = () => new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      if (url.endsWith("/api/me")) return ok({ ...me, user: { ...me.user, role: state.role ?? "player" }, canBook: state.canBook ?? true });
      if (url.includes("/searches/active")) return state.failSearch ? fail() : ok({ search: state.search ?? null });
      if (url.endsWith("/api/bookings")) return state.failBookings ? fail() : ok({ bookings: state.bookings ?? [] });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={data.config ?? testConfig({ features: { ...testConfig().features, moveRequests: true } })}>
        <MemoryRouter>{ui}</MemoryRouter>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return { ...view, qc, state };
}

afterEach(() => vi.unstubAllGlobals());

const urls = () => vi.mocked(fetch).mock.calls.map(([u]) => String(u));
const called = (part: string) => urls().some((u) => u.includes(part));
/** Segnale positivo: profilo e prenotazioni sono arrivati e il rendering seguente è concluso. */
const settled = async () => {
  await waitFor(() => expect(called("/api/bookings") && called("/api/me")).toBe(true));
  await act(async () => {});
};

describe("campanello del giocatore", () => {
  test("pallino acceso con una decisione", async () => {
    setup(<PlayerBell />, { bookings: [booking(5, { status: "CONFLICT_REPORTED" })] });
    expect(await screen.findByTestId("bell-dot")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Notifiche" })).toHaveAttribute("href", "/notifiche");
  });

  test("pallino acceso per uno spostamento proposto dalla struttura", async () => {
    setup(<PlayerBell />, { bookings: [booking(5, { moveRequest: move() })] });
    expect(await screen.findByTestId("bell-dot")).toBeInTheDocument();
  });

  test("pallino spento con sole annullate dalla struttura", async () => {
    setup(<PlayerBell />, { bookings: [booking(5, { status: "CANCELLED", retrySearchAvailable: true })] });
    await settled();
    expect(screen.getByRole("link", { name: "Notifiche" })).toBeInTheDocument();
    expect(screen.queryByTestId("bell-dot")).toBeNull();
  });

  test("pallino acceso per un campo da autorizzare, spento se l'opzione non è available", async () => {
    const first = setup(<PlayerBell />, { search: searchView() });
    expect(await screen.findByTestId("bell-dot")).toBeInTheDocument();
    first.unmount();
    setup(<PlayerBell />, { search: searchView("pending") });
    await waitFor(() => expect(called("/searches/active")).toBe(true));
    await settled();
    expect(screen.queryByTestId("bell-dot")).toBeNull();
  });

  test("senza canBook la ricerca attiva non si chiede e l'opzione è ignorata", async () => {
    setup(<PlayerBell />, { canBook: false, search: searchView() });
    await settled();
    expect(called("/searches/active")).toBe(false);
    expect(screen.queryByTestId("bell-dot")).toBeNull();
  });

  test("per un non giocatore niente campanella e nessuna chiamata del giocatore", async () => {
    setup(<PlayerFrame>x</PlayerFrame>, { role: "gestore", bookings: [booking(5, { status: "CONFLICT_REPORTED" })] });
    await waitFor(() => expect(called("/api/me")).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole("link", { name: "Notifiche" })).toBeNull();
    expect(urls().some((u) => u.endsWith("/api/bookings") || u.includes("/searches/active"))).toBe(false);
  });
});

describe("pagina notifiche del giocatore", () => {
  test("voci, ordine e destinazioni", async () => {
    setup(<PlayerNotifications />, {
      search: searchView(),
      bookings: [
        booking(7, { status: "CONFLICT_REPORTED", startAt: future(9), endAt: end(future(9)) }),
        booking(6, { moveRequest: move(), startAt: future(4), endAt: end(future(4)) }),
        booking(8, { status: "CANCELLED", retrySearchAvailable: true }),
      ],
    });
    await waitFor(() => expect(screen.getAllByRole("link", { name: /Sporting Club|Circolo/ })).toHaveLength(4));
    const links = screen.getAllByRole("link", { name: /Sporting Club|Circolo/ });
    expect(links.map((l) => l.getAttribute("href"))).toEqual([`/prenota/ricerca/${uuid(10)}`, `/storico/${uuid(6)}`, `/storico/${uuid(7)}`, `/storico/${uuid(8)}`]);
    expect(screen.getByText("Vuoi prenotare?")).toBeInTheDocument();
    expect(screen.getByText("Richiesta di spostamento")).toBeInTheDocument();
    expect(screen.getByText("Problema segnalato dalla struttura")).toBeInTheDocument();
    expect(screen.getByText("Prenotazione annullata")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torna alla chat" })).toHaveAttribute("href", "/prenota");
  });

  test("la richiesta di spostamento sparisce se è nulla, del giocatore o se il flag è spento", async () => {
    const first = setup(<PlayerNotifications />, { bookings: [booking(6, { moveRequest: null })] });
    expect(await screen.findByText("Nessuna decisione in attesa.")).toBeInTheDocument();
    first.unmount();
    const second = setup(<PlayerNotifications />, { bookings: [booking(6, { moveRequest: { ...move(), requestedBy: "player" } })] });
    expect(await screen.findByText("Nessuna decisione in attesa.")).toBeInTheDocument();
    second.unmount();
    setup(<PlayerNotifications />, { bookings: [booking(6, { moveRequest: move() })], config: testConfig() });
    expect(await screen.findByText("Nessuna decisione in attesa.")).toBeInTheDocument();
  });

  test("opzione non available e prenotazioni passate escluse", async () => {
    setup(<PlayerNotifications />, {
      search: searchView("pending"),
      bookings: [
        booking(5, { status: "CONFLICT_REPORTED", startAt: past(), endAt: end(past()) }),
        booking(6, { status: "CANCELLED", retrySearchAvailable: true, startAt: past(), endAt: end(past()) }),
        booking(7, { status: "CANCELLED", retrySearchAvailable: false }),
      ],
    });
    expect(await screen.findByText("Nessuna decisione in attesa.")).toBeInTheDocument();
    expect(screen.getByText("Nessuna prenotazione annullata dalla struttura.")).toBeInTheDocument();
  });

  test("un errore della sola ricerca attiva non nasconde le annullate", async () => {
    setup(<PlayerNotifications />, { failSearch: true, bookings: [booking(8, { status: "CANCELLED", retrySearchAvailable: true })] });
    expect(await screen.findByRole("link", { name: /Circolo 8/ })).toHaveAttribute("href", `/storico/${uuid(8)}`);
    expect(await screen.findByText("Connessione non riuscita. Riprova.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Circolo 8/ })).toBeInTheDocument();
  });

  test("errore delle prenotazioni: entrambe le sezioni lo mostrano", async () => {
    setup(<PlayerNotifications />, { failBookings: true });
    await waitFor(() => expect(screen.getAllByText("Connessione non riuscita. Riprova.")).toHaveLength(2));
  });

  test("dal vivo: dopo il refetch la richiesta ritirata sparisce", async () => {
    const { qc, state } = setup(<PlayerNotifications />, { bookings: [booking(6, { moveRequest: move() })] });
    expect(await screen.findByText("Richiesta di spostamento")).toBeInTheDocument();
    state.bookings = [booking(6, { moveRequest: null })];
    await act(() => qc.invalidateQueries({ queryKey: ["bookings"] }));
    await waitFor(() => expect(screen.queryByText("Richiesta di spostamento")).toBeNull());
    expect(screen.getByText("Nessuna decisione in attesa.")).toBeInTheDocument();
  });
});
