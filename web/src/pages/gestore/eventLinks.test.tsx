import "@testing-library/jest-dom/vitest";
import { type ReactElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { GestoreBookingDetail, GestoreConflictForm, GestoreMoveForm, GestoreNoteForm, GestoreVariationChoice } from "./BookingDetail";
import { ClosureDialog } from "./Closure";
import { GestoreEventDetail } from "./EventDetail";
import { GestoreRecurring } from "./Recurring";
import { calendarHref } from "./time";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FIELD = uuid(3);
const BACK = "Torna al calendario";
const BACK_BOOKING = "Torna alla prenotazione";

/** Mostra dove si è arrivati: il percorso completo di query. */
function Where() {
  const l = useLocation();
  return <output data-testid="where">{`${l.pathname}${l.search}`}</output>;
}

function renderAt(ui: ReactElement, route: string, config = testConfig()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={config}>
        <ToastProvider>
          <MemoryRouter initialEntries={[route]}>
            <Routes>{ui}</Routes>
            <Where />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

type Handler = (url: string, init?: RequestInit) => unknown;
function stubFetch(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const out = handler(String(input), init);
    if (out === undefined) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    if (out instanceof Promise) return out as Promise<Response>;
    return new Response(JSON.stringify(out), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-11T12:00:00.000Z") }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const me = {
  user: { id: uuid(1), name: "Nome", email: "n@example.com", role: "gestore", phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "phone",
  authMethods: [],
  structures: [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "active" }],
};
const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", timezone: "Europe/Rome", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: 41, lng: 12, coordinatesVerified: true, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", cancellationFreeWindowMinutes: null, geocoded: true };
const field = { id: FIELD, structureId: uuid(2), name: "Campo 1", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 8000, status: "active", photoUrl: null, preferred: false };
const eventAt = (day: string, over: Record<string, unknown> = {}) => ({ id: uuid(30), fieldId: FIELD, startAt: `${day}T07:00:00.000Z`, endAt: `${day}T09:00:00.000Z`, kind: "busy", note: "Amici", source: "gestore", structureWide: false, wholeDay: false, ...over });
type Ev = ReturnType<typeof eventAt>;

interface Opts {
  events?: Ev[] | (() => Ev[]);
  /** Il calendario non risponde mai (la pagina resta in caricamento). */
  hang?: boolean;
  extra?: Handler;
}
const gestoreApi =
  (opts: Opts = {}): Handler =>
  (url, init) => {
    if (url.includes("/api/me")) return me;
    if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    if (url.includes("/api/gestore/calendar")) {
      if (opts.hang) return new Promise<Response>(() => {});
      const events = typeof opts.events === "function" ? opts.events() : (opts.events ?? []);
      return { fieldId: FIELD, structureId: uuid(2), timezone: "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots: [], externalEvents: events };
    }
    return opts.extra?.(url, init);
  };

const detail = (ev: Ev) => <Route path="/gestore/eventi/:id" element={<GestoreEventDetail />} key={ev.id} />;
const link = (name = BACK) => screen.findByRole("link", { name });

describe("dettaglio evento: «Torna al calendario»", () => {
  test("porta al Calendario su campo e giorno dell'indirizzo, ed è il primo elemento prima del titolo", async () => {
    const ev = eventAt("2026-11-12");
    stubFetch(gestoreApi({ events: [ev] }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);
    const back = await link();
    expect(back).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-12`);
    const heading = await screen.findByRole("heading", { level: 1, name: "Evento esterno" });
    expect(back.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // un vecchio `vista` nell'indirizzo si ignora
    cleanup();
    stubFetch(gestoreApi({ events: [ev] }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12&vista=settimana`);
    expect(await link()).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-12`);
  });

  test("senza campo e giorno nell'indirizzo: quelli dell'evento caricato (nel fuso della struttura)", async () => {
    // 23:30 a Roma dell'11 = 22:30 UTC: il giorno è l'11, non il 12 di Greenwich+2
    const ev = eventAt("2026-11-11", { startAt: "2026-11-11T22:30:00.000Z", endAt: "2026-11-11T23:30:00.000Z" });
    stubFetch(gestoreApi({ events: [ev] }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}`);
    await screen.findByRole("heading", { level: 1, name: "Evento esterno" });
    await waitFor(() => expect(screen.getByRole("link", { name: BACK })).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-11`));
  });

  test("c'è anche durante il caricamento (con quello che dice l'indirizzo, o senza niente)", async () => {
    const ev = eventAt("2026-11-12");
    stubFetch(gestoreApi({ hang: true }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);
    expect(await link()).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-12`);
    expect(screen.getByText("Caricamento…")).toBeInTheDocument();
    cleanup();
    stubFetch(gestoreApi({ hang: true }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}`);
    expect(await link()).toHaveAttribute("href", "/gestore/calendario");
  });

  test("c'è anche se l'evento non si trova", async () => {
    const ev = eventAt("2026-11-12");
    stubFetch(gestoreApi({ events: [] }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);
    expect(await screen.findByText("Evento non trovato.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: BACK })).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-12`);
  });

  test("dopo la liberazione niente link, e «Apri calendario» va allo stesso indirizzo (anche se l'evento non c'è più)", async () => {
    const ev = eventAt("2026-11-12");
    let deleted = false;
    const f = stubFetch(gestoreApi({ events: () => (deleted ? [] : [ev]), extra: (url, init) => (init?.method === "DELETE" && url.includes("/external-events/") ? ((deleted = true), { status: "applied" }) : undefined) }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);
    fireEvent.click(await screen.findByRole("button", { name: "Gestisci disdetta" }));
    fireEvent.click(screen.getByRole("button", { name: "Libera questo evento" }));
    expect(await screen.findByText("Il calendario è già aggiornato.")).toBeInTheDocument();
    // senza `openedSlots` nessuno slot è tornato aperto
    expect(screen.getByRole("heading", { name: "Evento liberato" })).toBeInTheDocument();
    const del = f.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === "DELETE")!;
    expect(String(del[0]).endsWith(`/external-events/${ev.id}?open=1`)).toBe(true);
    expect(screen.queryByRole("link", { name: BACK })).toBeNull();
    expect(screen.getByRole("link", { name: "Apri calendario" })).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-12`);
  });

  test("il giorno si mantiene quando si segue il nuovo id dopo una modifica", async () => {
    const ev = eventAt("2026-11-12");
    stubFetch(gestoreApi({ events: [ev], extra: (url, init) => (init?.method === "PATCH" && url.includes("/external-events/") ? { status: "applied", eventId: uuid(31) } : undefined) }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);
    fireEvent.click(await screen.findByRole("button", { name: "Modifica evento" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(`/gestore/eventi/${uuid(31)}?campo=${FIELD}&giorno=2026-11-12`));
  });

  test("«Rendi disponibile la struttura» riporta al Calendario", async () => {
    const ev = eventAt("2026-11-12", { kind: "closed", structureWide: true, wholeDay: true, note: "Ferie" });
    const f = stubFetch(gestoreApi({ events: [ev], extra: (url) => (url.endsWith("/closures/reopen") ? { status: "applied" } : url.endsWith("/closures/preview") ? { bookings: [] } : undefined) }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);
    fireEvent.click(await screen.findByRole("button", { name: "Rendi disponibile la struttura" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Rendi disponibile la struttura" }));
    await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).endsWith("/closures/reopen"))).toBe(true));
    const reopen = f.mock.calls.find(([u]) => String(u).endsWith("/closures/reopen"))!;
    expect(JSON.parse(String((reopen[1] as RequestInit).body))).toMatchObject({ open: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(`/gestore/calendario?campo=${FIELD}&giorno=2026-11-12`));
  });
});

describe("calendarHref", () => {
  test("codifica i parametri e salta quelli vuoti", () => {
    expect(calendarHref({})).toBe("/gestore/calendario");
    expect(calendarHref({ campo: null, giorno: "" })).toBe("/gestore/calendario");
    expect(calendarHref({ campo: "a b", giorno: "2026-11-12" })).toBe("/gestore/calendario?campo=a+b&giorno=2026-11-12");
    expect(calendarHref({ giorno: "2026-11-12" })).toBe("/gestore/calendario?giorno=2026-11-12");
  });
});

/* ───────── Prenotazione e variazione, ricorrenza ───────── */

const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: FIELD, fieldName: "Campo 1", startAt: "2026-11-20T12:00:00.000Z", endAt: "2026-11-20T13:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [] as unknown[], moveRequest: null as unknown, timeline: [] };
const bookingApi =
  (b: unknown = booking, status = 200): Handler =>
  (url) => {
    if (url.includes("/api/me")) return me;
    if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    if (url.includes(`/api/gestore/bookings/${booking.id}`)) return status === 200 ? { booking: b } : new Promise<Response>((r) => r(new Response(JSON.stringify({ error: "not_found" }), { status })));
    return undefined;
  };
const moveOn = { ...testConfig(), features: { ...testConfig().features, moveRequests: true } };

describe("dettaglio prenotazione: «Torna al calendario»", () => {
  const route = `/gestore/prenotazioni/${booking.id}`;
  const page = <Route path="/gestore/prenotazioni/:id" element={<GestoreBookingDetail />} />;

  test("prenotazione trovata: Calendario sul campo e sul giorno d'inizio, prima del titolo", async () => {
    stubFetch(bookingApi());
    renderAt(page, route);
    const back = await link();
    await waitFor(() => expect(back).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-20`));
    expect(back.compareDocumentPosition(await screen.findByRole("heading", { level: 1 })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("in caricamento e non trovata: «Torna al calendario» generico", async () => {
    stubFetch((url) => (url.includes("/api/gestore/bookings/") ? new Promise<Response>(() => {}) : undefined));
    renderAt(page, route);
    expect(await link()).toHaveAttribute("href", "/gestore/calendario");
    expect(screen.getByText("Caricamento…")).toBeInTheDocument();
    cleanup();
    stubFetch(bookingApi(undefined, 404));
    renderAt(page, route);
    expect(await screen.findByText("Prenotazione non trovata.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: BACK })).toHaveAttribute("href", "/gestore/calendario");
  });

  test("anche da annullata o in conflitto il link c'è", async () => {
    stubFetch(bookingApi({ ...booking, status: "CANCELLED" }));
    renderAt(page, route);
    await screen.findByRole("heading", { level: 1, name: "Prenotazione annullata" });
    expect(await link()).toHaveAttribute("href", `/gestore/calendario?campo=${FIELD}&giorno=2026-11-20`);
  });
});

describe("pagine di variazione: «Torna alla prenotazione»", () => {
  const base = `/gestore/prenotazioni/${booking.id}`;
  const pages: Array<[string, string, ReactElement]> = [
    ["scelta", "variazione", <GestoreVariationChoice />],
    ["avviso", "variazione/avviso", <GestoreNoteForm />],
    ["sposta", "variazione/sposta", <GestoreMoveForm />],
    ["annulla", "variazione/annulla", <GestoreConflictForm />],
  ];

  test.each(pages)("%s: il link porta alla prenotazione, prima del titolo, anche in caricamento", async (_name, path, el) => {
    // prima in caricamento (la prenotazione non arriva), poi a dati arrivati
    stubFetch((url) => (url.includes("/api/gestore/bookings/") ? new Promise<Response>(() => {}) : url.includes("/api/me") ? me : undefined));
    renderAt(<Route path={`/gestore/prenotazioni/:id/${path}`} element={el} />, `${base}/${path}`, moveOn);
    expect(await link(BACK_BOOKING)).toHaveAttribute("href", base);
    cleanup();
    stubFetch(bookingApi());
    renderAt(<Route path={`/gestore/prenotazioni/:id/${path}`} element={el} />, `${base}/${path}`, moveOn);
    const back = await link(BACK_BOOKING);
    expect(back).toHaveAttribute("href", base);
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(back.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("sposta con la funzione spenta: rimanda alla prenotazione, nessuna pagina e nessun link", async () => {
    stubFetch(bookingApi());
    renderAt(
      <>
        <Route path="/gestore/prenotazioni/:id/variazione/sposta" element={<GestoreMoveForm />} />
        <Route path="/gestore/prenotazioni/:id" element={<p>PAGINA PRENOTAZIONE</p>} />
      </>,
      `${base}/variazione/sposta`,
    );
    expect(await screen.findByText("PAGINA PRENOTAZIONE")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: BACK_BOOKING })).toBeNull();
  });
});

describe("ricorrenza", () => {
  const recurring = <Route path="/gestore/ricorrenza" element={<GestoreRecurring />} />;
  const slotsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ fieldId: FIELD, startAt: `2026-11-1${3 + i}T17:00:00.000Z`, endAt: `2026-11-1${3 + i}T18:00:00.000Z`, status: "included" }));
  const api = (o: { preview?: () => unknown; post?: () => unknown } = {}): Handler => (url, init) => {
    if (url.includes("/api/me")) return me;
    if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    if (url.endsWith("/delegations/preview")) return o.preview ? o.preview() : { included: 3, excluded: 1, slots: slotsOf(1) };
    if (init?.method === "POST" && url.endsWith("/api/gestore/delegations")) return o.post ? o.post() : { delegationId: uuid(9), status: "applied", preview: { included: 3, excluded: 1, slots: [] } };
    return undefined;
  };
  const err = (status: number, error: string) => new Promise<Response>((r) => r(new Response(JSON.stringify({ error }), { status })));
  const bodyOf = (c: unknown[]) => JSON.parse(String((c[1] as RequestInit).body));
  const check = async () => {
    const b = await screen.findByRole("button", { name: "Controlla le occorrenze" });
    await waitFor(() => expect(b).toBeEnabled());
    return b;
  };
  const previews = (f: ReturnType<typeof stubFetch>) => f.mock.calls.filter(([u]) => String(u).endsWith("/delegations/preview"));

  test("il modulo ha «Torna al calendario» prima del titolo; il riepilogo non ha nessun link di ritorno", async () => {
    stubFetch((url) => {
      if (url.includes("/api/me")) return me;
      if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
      if (url.includes("/delegations/preview")) return { included: 3, excluded: 1, slots: [{ fieldId: FIELD, startAt: "2026-11-13T17:00:00.000Z", endAt: "2026-11-13T18:00:00.000Z", status: "included" }] };
      return undefined;
    });
    renderAt(recurring, "/gestore/ricorrenza");
    const back = await link();
    expect(back).toHaveAttribute("href", "/gestore/calendario");
    expect(back.compareDocumentPosition(screen.getByRole("heading", { level: 1 })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const check = await screen.findByRole("button", { name: "Controlla le occorrenze" });
    await waitFor(() => expect(check).toBeEnabled());
    fireEvent.click(check);
    expect(await screen.findByRole("heading", { level: 1, name: "Riepilogo ricorrenza" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: BACK })).toBeNull();
    expect(screen.getByRole("button", { name: "Modifica eccezioni" })).toBeInTheDocument();
  });

  test("#103: titolo «Apri una ricorrenza», nota in fondo; riepilogo con i tre numeri e i testi nuovi; l'anteprima e la conferma non portano overwrite", async () => {
    const f = stubFetch(api());
    renderAt(<><Route path="/gestore/ricorrenza" element={<GestoreRecurring />} /><Route path="/gestore/calendario" element={<p>PAGINA CALENDARIO</p>} /></>, "/gestore/ricorrenza");
    expect(await screen.findByRole("heading", { level: 1, name: "Nuova ricorrenza" })).toBeInTheDocument();
    expect(screen.queryByText("Il riepilogo prima del salvataggio distingue gli orari da segnare disponibili e quelli esclusi.")).toBeNull();
    fireEvent.click(await check());
    expect(await screen.findByRole("heading", { level: 1, name: "Riepilogo ricorrenza" })).toBeInTheDocument();
    expect(screen.getByText("Il riepilogo prima del salvataggio distingue gli orari da segnare disponibili e quelli esclusi.")).toBeInTheDocument();
    expect(await screen.findByText("Ore nel perimetro")).toBeInTheDocument();
    expect(screen.getByText("Ore da segnare disponibili")).toBeInTheDocument();
    // le mezz'ore incluse si leggono come durata
    expect(screen.getByText("1 h 30 min")).toBeInTheDocument();
    expect(screen.getByText(/AgenteProva può prenotare in questi orari subito, senza chiederti conferma\./)).toBeInTheDocument();
    expect(screen.getByText("Ore escluse")).toBeInTheDocument();
    expect(screen.getByText(/Già disponibili, occupate, chiuse o prenotate: nessuna modifica/)).toBeInTheDocument();
    expect(screen.getByText("La ricorrenza non si rinnova da sola e non si annulla in blocco.")).toBeInTheDocument();
    // tutto in durate: perimetro 2 h = 1 h 30 min da segnare + 30 min esclusi
    expect(screen.getByText("2 h")).toBeInTheDocument();
    expect(screen.getByText("30 min")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("PAGINA CALENDARIO")).toBeInTheDocument();
    expect(await screen.findByText("Orari segnati disponibili")).toBeInTheDocument();
    const post = f.mock.calls.find(([u, i]) => String(u).endsWith("/api/gestore/delegations") && (i as RequestInit).method === "POST")!;
    expect(bodyOf(post)).not.toHaveProperty("overwrite");
    expect(bodyOf(previews(f)[0]!)).not.toHaveProperty("overwrite");
    expect(bodyOf(post)).toMatchObject({ kind: "recurring", fieldId: FIELD });
  });

  test("#103: con una mezz'ora sola la durata è «30 min» e il toast dice «Orari segnati disponibili»", async () => {
    stubFetch(api({ preview: () => ({ included: 1, excluded: 0, slots: slotsOf(1) }), post: () => ({ delegationId: uuid(9), status: "applied", preview: { included: 1, excluded: 0, slots: [] } }) }));
    renderAt(<><Route path="/gestore/ricorrenza" element={<GestoreRecurring />} /><Route path="/gestore/calendario" element={<p>PAGINA CALENDARIO</p>} /></>, "/gestore/ricorrenza");
    fireEvent.click(await check());
    expect((await screen.findAllByText("30 min")).length).toBeGreaterThan(0);
    expect(screen.getByText(/AgenteProva può prenotare in questi orari subito, senza chiederti conferma\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("Orari segnati disponibili")).toBeInTheDocument();
  });

  test("#103: più di 400 giorni: errore sul campo «Al» e nessuna richiesta; 400 giorni vanno bene", async () => {
    const f = stubFetch(api());
    renderAt(recurring, "/gestore/ricorrenza");
    await check();
    fireEvent.change(screen.getByLabelText("Periodo · Al"), { target: { value: "2027-12-16" } });
    expect(await screen.findByText("Scegli un periodo di 400 giorni al massimo.")).toBeInTheDocument();
    const b = screen.getByRole("button", { name: "Controlla le occorrenze" });
    expect(b).toBeDisabled();
    fireEvent.click(b);
    expect(previews(f)).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Periodo · Al"), { target: { value: "2027-12-15" } });
    expect(screen.queryByText("Scegli un periodo di 400 giorni al massimo.")).toBeNull();
    expect(b).toBeEnabled();
  });

  test("#103: 422 period_too_long sull'anteprima: lo stesso errore sul campo; 422 nothing_to_open: toast «Nessun orario da segnare disponibile.»", async () => {
    stubFetch(api({ preview: () => err(422, "period_too_long") }));
    const first = renderAt(recurring, "/gestore/ricorrenza");
    fireEvent.click(await check());
    expect(await screen.findByText("Scegli un periodo di 400 giorni al massimo.")).toBeInTheDocument();
    first.unmount();
    stubFetch(api({ preview: () => err(422, "nothing_to_open") }));
    renderAt(recurring, "/gestore/ricorrenza");
    fireEvent.click(await check());
    expect(await screen.findByText("Nessun orario da segnare disponibile.")).toBeInTheDocument();
  });

  test("#103: sulla conferma 422 nothing_to_open, 422 period_too_long e un errore generico hanno ciascuno il proprio toast", async () => {
    for (const [post, text] of [
      [() => err(422, "nothing_to_open"), "Nessun orario da segnare disponibile."],
      [() => err(422, "period_too_long"), "Scegli un periodo di 400 giorni al massimo."],
      [() => err(409, "key_reused"), "Qualcosa non ha funzionato. Riprova."],
      [() => err(500, "boom"), "Qualcosa non ha funzionato. Riprova."],
    ] as const) {
      stubFetch(api({ post }));
      const { unmount } = renderAt(recurring, "/gestore/ricorrenza");
      fireEvent.click(await check());
      fireEvent.click(await screen.findByRole("button", { name: "Conferma ricorrenza" }));
      expect(await screen.findByText(text)).toBeInTheDocument();
      unmount();
      vi.unstubAllGlobals();
    }
  });

  test("#123: gli orari della ricorrenza vanno di 30 minuti; un orario fuori mezz'ora blocca «Controlla le occorrenze» con il messaggio sul campo", async () => {
    const f = stubFetch(api());
    renderAt(recurring, "/gestore/ricorrenza");
    await check();
    const from = screen.getByLabelText("Orario · Dalle");
    const to = screen.getByLabelText("Orario · Alle");
    expect(from).toHaveAttribute("step", "1800");
    expect(to).toHaveAttribute("step", "1800");
    fireEvent.change(from, { target: { value: "18:15" } });
    expect(await screen.findByText("Scegli un orario alle :00 o alle :30.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Controlla le occorrenze" })).toBeDisabled();
    fireEvent.change(from, { target: { value: "18:30" } });
    expect(screen.queryByText("Scegli un orario alle :00 o alle :30.")).toBeNull();
    expect(screen.getByRole("button", { name: "Controlla le occorrenze" })).toBeEnabled();
    expect(previews(f)).toHaveLength(0);
  });

  test("#123: 422 not_half_hour dal server: lo stesso messaggio sul campo, sull'anteprima e sulla conferma", async () => {
    stubFetch(api({ preview: () => err(422, "not_half_hour") }));
    const first = renderAt(recurring, "/gestore/ricorrenza");
    fireEvent.click(await check());
    expect(await screen.findByText("Scegli un orario alle :00 o alle :30.")).toBeInTheDocument();
    first.unmount();
    vi.unstubAllGlobals();
    stubFetch(api({ post: () => err(422, "not_half_hour") }));
    renderAt(recurring, "/gestore/ricorrenza");
    fireEvent.click(await check());
    fireEvent.click(await screen.findByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("Scegli un orario alle :00 o alle :30.")).toBeInTheDocument();
  });
});

describe("fine a mezzanotte (Trello #122)", () => {
  // 22:00-00:00 del 12 novembre a Roma: la fine e' esclusiva, resta lo stesso giorno
  const night = { startAt: "2026-11-12T21:00:00.000Z", endAt: "2026-11-12T23:00:00.000Z" };

  test("dettaglio evento: «12 novembre · 22:00–00:00», non il giorno dopo", async () => {
    const ev = eventAt("2026-11-12", night);
    stubFetch(gestoreApi({ events: [ev] }));
    renderAt(detail(ev), `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);
    expect((await screen.findAllByText(/12 novembre · 22:00–00:00/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/13 novembre/)).toBeNull();
  });

  test("«Segna chiuso»: la riga della fascia e' il giorno per esteso e «22:00–00:00»", async () => {
    stubFetch(gestoreApi({ extra: () => ({ bookings: [], total: 0, previewToken: "t" }) }));
    renderAt(
      <Route
        path="*"
        element={<ClosureDialog structureId={uuid(2)} structureName="Circolo" fieldId={FIELD} fieldName="Campo 1" fieldCount={1} tz="Europe/Rome" days={[]} slotRanges={[{ from: night.startAt, to: night.endAt }]} onClose={() => {}} onDone={() => {}} />}
      />,
      "/",
    );
    expect(await screen.findByText("22:00–00:00")).toBeInTheDocument();
    expect(screen.queryByText(/13 novembre/)).toBeNull();
  });
});
