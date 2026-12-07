import "@testing-library/jest-dom/vitest";
import { type ReactElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { GestoreEventDetail } from "./EventDetail";
import { GestoreRecurring } from "./Recurring";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FIELD = uuid(3);
const FIELD2 = uuid(4);
const SERIES = uuid(77);

function renderAt(ui: ReactElement, route: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[route]}>
            <Routes>{ui}</Routes>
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
const field2 = { ...field, id: FIELD2, name: "Campo 2" };

const err = (status: number, error: string) => Promise.resolve(new Response(JSON.stringify({ error }), { status }));
const bodyOf = (c: unknown[]) => JSON.parse(String((c[1] as RequestInit).body));

const booking = (n: number) => ({ id: uuid(40 + n), code: `AB${n}`, fieldName: "Campo 1", startAt: `2026-11-1${3 + n}T17:00:00.000Z`, endAt: `2026-11-1${3 + n}T18:30:00.000Z` });
const emptyPreview = { days: 4, total: 4, included: 4, skipped: { exception: 0, past: 0, taken: 0, held: 0, booked: 0 }, bookings: [] };
const bookedPreview = { days: 4, total: 4, included: 2, skipped: { exception: 1, past: 0, taken: 0, held: 0, booked: 1 }, bookings: [booking(0)], previewToken: "tok" };

describe("nuova ricorrenza: occupazione e chiusura", () => {
  const recurring = (
    <>
      <Route path="/gestore/ricorrenza" element={<GestoreRecurring />} />
      <Route path="/gestore/calendario" element={<p>PAGINA CALENDARIO</p>} />
    </>
  );
  const api =
    (o: { fields?: unknown[]; preview?: () => unknown; post?: () => unknown } = {}): Handler =>
    (url, init) => {
      if (url.includes("/api/me")) return me;
      if (url.includes("/api/gestore/structure")) return { structure, fields: o.fields ?? [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
      if (url.endsWith("/recurring-events/preview")) return o.preview ? o.preview() : emptyPreview;
      if (init?.method === "POST" && url.endsWith("/api/gestore/recurring-events")) return o.post ? o.post() : { seriesId: SERIES, created: 4, cancelledBookingIds: [], preview: emptyPreview };
      return undefined;
    };
  const pick = async (name: string) => fireEvent.click(await screen.findByRole("radio", { name }));
  const check = async () => {
    const b = await screen.findByRole("button", { name: "Controlla le occorrenze" });
    await waitFor(() => expect(b).toBeEnabled());
    return b;
  };
  const calls = (f: ReturnType<typeof stubFetch>, suffix: string, method?: string) => f.mock.calls.filter(([u, i]) => String(u).endsWith(suffix) && (!method || (i as RequestInit).method === method));

  test("la scelta del tipo viene prima di «Campo»; il tipo cambia i campi mostrati", async () => {
    stubFetch(api({ fields: [field, field2] }));
    renderAt(recurring, "/gestore/ricorrenza");
    const group = await screen.findByRole("radiogroup", { name: "Cosa succede in questi orari?" });
    expect(group.compareDocumentPosition(screen.getByLabelText("Campo")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(group).getByRole("radio", { name: "Disponibile" })).toBeChecked();
    expect(screen.queryByLabelText("Nota (facoltativo)")).toBeNull();
    expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    await pick("Occupazione esterna");
    expect(screen.getByLabelText("Nota (facoltativo)")).toHaveAttribute("placeholder", "Scuola calcio");
    expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    await pick("Chiusura");
    expect(screen.queryByLabelText("Nota (facoltativo)")).toBeNull();
    expect(screen.getByLabelText("Motivo (facoltativo)")).toHaveAttribute("placeholder", "Ferie");
    expect(screen.getByRole("radiogroup", { name: "Che cosa chiudi?" })).toBeInTheDocument();
  });

  test("fine 00:00 = mezzanotte di fine giornata: l'intervallo e' valido e parte cosi (Trello #122)", async () => {
    const f = stubFetch(api());
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Occupazione esterna");
    // un orario di fine che non e' mezzanotte e' prima dell'inizio: non valido
    fireEvent.change(await screen.findByLabelText("Orario · Alle"), { target: { value: "01:00" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Controlla le occorrenze" })).toBeDisabled());
    fireEvent.change(screen.getByLabelText("Orario · Alle"), { target: { value: "00:00" } });
    fireEvent.click(await check());
    await waitFor(() => expect(calls(f, "/recurring-events/preview")).toHaveLength(1));
    expect(bodyOf(calls(f, "/recurring-events/preview")[0]!)).toMatchObject({ fromTime: "18:00", toTime: "00:00" });
  });

  test("con un solo campo attivo la chiusura non chiede «Che cosa chiudi?»", async () => {
    stubFetch(api());
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Chiusura");
    expect(screen.queryByRole("radiogroup", { name: "Che cosa chiudi?" })).toBeNull();
  });

  test("occupazione: anteprima con le tre cifre; salta è predefinito e la conferma non porta overwrite; toast e ritorno al calendario", async () => {
    const f = stubFetch(api({ preview: () => bookedPreview, post: () => ({ seriesId: SERIES, created: 2, cancelledBookingIds: [], preview: bookedPreview }) }));
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Occupazione esterna");
    fireEvent.change(screen.getByLabelText("Nota (facoltativo)"), { target: { value: "Scuola calcio" } });
    fireEvent.click(await check());
    expect(await screen.findByText("Occorrenze nel periodo")).toBeInTheDocument();
    expect(screen.getByText(/4 giorni · 18:00–22:30/)).toBeInTheDocument();
    expect(screen.getByText("Occorrenze da segnare occupate")).toBeInTheDocument();
    expect(screen.getByText("Saltate")).toBeInTheDocument();
    expect(screen.getByText(/Date escluse: 1 · Con prenotazioni: 1/)).toBeInTheDocument();
    expect(screen.queryByText(/Già passate/)).toBeNull();
    expect(screen.getAllByText(/^[0-9]+$/).map((n) => n.textContent)).toEqual(["4", "2", "2"]);
    expect(screen.getByText("Prenotazioni in questi orari")).toBeInTheDocument();
    expect(screen.getByText(/#AB0 · Campo 1/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Salta questi orari" })).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("PAGINA CALENDARIO")).toBeInTheDocument();
    expect(screen.getByText("Ricorrenza salvata.")).toBeInTheDocument();
    const post = calls(f, "/api/gestore/recurring-events", "POST")[0]!;
    expect(bodyOf(post)).toMatchObject({ kind: "busy", fieldId: FIELD, note: "Scuola calcio" });
    expect(bodyOf(post)).not.toHaveProperty("overwrite");
    expect(bodyOf(post)).not.toHaveProperty("previewToken");
    expect(bodyOf(calls(f, "/recurring-events/preview")[0]!)).not.toHaveProperty("overwrite");
  });

  test("occupazione: «Annulla le prenotazioni» mostra l'avviso «Decisione della struttura» e manda overwrite con previewToken; toast con le annullate", async () => {
    const f = stubFetch(api({ preview: () => bookedPreview, post: () => ({ seriesId: SERIES, created: 3, cancelledBookingIds: [uuid(40)], preview: bookedPreview }) }));
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Occupazione esterna");
    fireEvent.click(await check());
    fireEvent.click(await screen.findByRole("radio", { name: "Annulla le prenotazioni" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Sei sicuro? Questa prenotazione viene annullata e il giocatore è avvisato. Legge il motivo «Decisione della struttura».");
    fireEvent.click(screen.getByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("Ricorrenza salvata. 1 prenotazione annullata.")).toBeInTheDocument();
    expect(bodyOf(calls(f, "/api/gestore/recurring-events", "POST")[0]!)).toMatchObject({ overwrite: true, previewToken: "tok" });
  });

  test("con «Annulla le prenotazioni» i numeri seguono la scelta (senza nuova anteprima); il titolo ha il nome pulito", async () => {
    const f = stubFetch(api({ preview: () => bookedPreview }));
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Occupazione esterna");
    fireEvent.click(await check());
    expect(await screen.findByRole("heading", { level: 1, name: "Riepilogo ricorrenza" })).toBeInTheDocument();
    expect(screen.getAllByText(/^[0-9]+$/).map((n) => n.textContent)).toEqual(["4", "2", "2"]);
    fireEvent.click(screen.getByRole("radio", { name: "Annulla le prenotazioni" }));
    expect(screen.getAllByText(/^[0-9]+$/).map((n) => n.textContent)).toEqual(["4", "3", "1"]);
    expect(screen.getByText(/Date escluse: 1/)).toBeInTheDocument();
    expect(screen.queryByText(/Con prenotazioni/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Salta questi orari" }));
    expect(screen.getAllByText(/^[0-9]+$/).map((n) => n.textContent)).toEqual(["4", "2", "2"]);
    expect(calls(f, "/recurring-events/preview")).toHaveLength(1);
  });

  test("un errore di rete sulla conferma riprova con la stessa chiave di idempotenza", async () => {
    let n = 0;
    const f = stubFetch(api({ post: () => (n++ === 0 ? err(503, "boom") : { seriesId: SERIES, created: 4, cancelledBookingIds: [], preview: emptyPreview }) }));
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Occupazione esterna");
    fireEvent.click(await check());
    fireEvent.click(await screen.findByRole("button", { name: "Conferma ricorrenza" }));
    await screen.findByText("Qualcosa non ha funzionato. Riprova.");
    fireEvent.click(screen.getByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("PAGINA CALENDARIO")).toBeInTheDocument();
    const keys = calls(f, "/api/gestore/recurring-events", "POST").map(([, i]) => (i as { headers: Record<string, string> }).headers["Idempotency-Key"]);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  test("chiusura di struttura: scope, motivo e sub «Su tutti i campi»; avviso senza il motivo; toast al plurale", async () => {
    const two = { ...bookedPreview, bookings: [booking(0), booking(1)], skipped: { exception: 0, past: 2, taken: 1, held: 1, booked: 2 } };
    const f = stubFetch(api({ fields: [field, field2], preview: () => two, post: () => ({ seriesId: SERIES, created: 3, cancelledBookingIds: [uuid(40), uuid(41)], preview: two }) }));
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Chiusura");
    await pick("Tutta la struttura");
    fireEvent.change(screen.getByLabelText("Motivo (facoltativo)"), { target: { value: "Ferie" } });
    fireEvent.click(await check());
    expect(await screen.findByText("Occorrenze da segnare chiuse")).toBeInTheDocument();
    expect(screen.getByText(/Su tutti i campi della struttura/)).toBeInTheDocument();
    expect(screen.getByText(/Già passate: 2 · Già occupate o chiuse: 1 · Spostamento in corso: 1 · Con prenotazioni: 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Annulla le prenotazioni" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Sei sicuro? Queste prenotazioni vengono annullate e i giocatori sono avvisati.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("Decisione della struttura");
    fireEvent.click(screen.getByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("Ricorrenza salvata. 2 prenotazioni annullate.")).toBeInTheDocument();
    expect(bodyOf(calls(f, "/api/gestore/recurring-events", "POST")[0]!)).toMatchObject({ kind: "closed", scope: "structure", note: "Ferie", overwrite: true, previewToken: "tok" });
  });

  test("409 preview_changed: messaggio e anteprima riletta; nothing_to_set e errori hanno il proprio toast", async () => {
    let n = 0;
    const f = stubFetch(api({ preview: () => bookedPreview, post: () => (n++ === 0 ? err(409, "preview_changed") : err(422, "nothing_to_set")) }));
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Occupazione esterna");
    fireEvent.click(await check());
    fireEvent.click(await screen.findByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("Le prenotazioni sono cambiate. Controlla l'elenco e conferma di nuovo.")).toBeInTheDocument();
    await waitFor(() => expect(calls(f, "/recurring-events/preview")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Conferma ricorrenza" }));
    expect(await screen.findByText("Nessuna occorrenza da segnare.")).toBeInTheDocument();
  });

  test("«Modifica eccezioni» torna al modulo", async () => {
    stubFetch(api());
    renderAt(recurring, "/gestore/ricorrenza");
    await pick("Occupazione esterna");
    fireEvent.click(await check());
    fireEvent.click(await screen.findByRole("button", { name: "Modifica eccezioni" }));
    expect(await screen.findByRole("radiogroup", { name: "Cosa succede in questi orari?" })).toBeInTheDocument();
  });
});

describe("dettaglio di una occorrenza di ricorrenza", () => {
  const eventAt = (over: Record<string, unknown> = {}) => ({ id: uuid(30), fieldId: FIELD, startAt: "2026-11-12T07:00:00.000Z", endAt: "2026-11-12T09:00:00.000Z", kind: "busy", note: "Amici", source: "gestore", structureWide: false, wholeDay: false, seriesId: SERIES, ...over });
  const detail = (ev: { id: string }, extra?: Handler) =>
    stubFetch((url, init) => {
      if (url.includes("/api/me")) return me;
      if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
      if (url.includes("/api/gestore/calendar")) return { fieldId: FIELD, structureId: uuid(2), timezone: "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots: [], externalEvents: [ev] };
      return extra?.(url, init);
    });
  const open = (ev: { id: string }) => renderAt(<Route path="/gestore/eventi/:id" element={<GestoreEventDetail />} />, `/gestore/eventi/${ev.id}?campo=${FIELD}&giorno=2026-11-12`);

  test("badge «Ricorrenza»; «Solo questa» è predefinito e chiama la DELETE di oggi", async () => {
    const ev = eventAt();
    const f = detail(ev, (url, init) => (init?.method === "DELETE" ? { status: "applied" } : undefined));
    open(ev);
    expect(await screen.findByText("Ricorrenza")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Gestisci disdetta" }));
    expect(screen.getByRole("radio", { name: "Solo questa" })).toBeChecked();
    expect(screen.getByText("Le occorrenze già passate restano nel calendario.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Libera questo evento" }));
    expect(await screen.findByRole("heading", { name: "Evento liberato" })).toBeInTheDocument();
    const del = f.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === "DELETE")!;
    expect(String(del[0]).endsWith(`/external-events/${ev.id}?open=1`)).toBe(true);
  });

  test("«Da questa in poi»: bottone «Libera da questa in poi», series=from e titolo «Occorrenze liberate»", async () => {
    const ev = eventAt();
    const f = detail(ev, (url, init) => (init?.method === "DELETE" ? { status: "applied", released: 3 } : undefined));
    open(ev);
    fireEvent.click(await screen.findByRole("button", { name: "Gestisci disdetta" }));
    fireEvent.click(screen.getByRole("radio", { name: "Da questa in poi" }));
    fireEvent.click(screen.getByRole("button", { name: "Libera da questa in poi" }));
    expect(await screen.findByRole("heading", { name: "Occorrenze liberate" })).toBeInTheDocument();
    const del = f.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === "DELETE")!;
    expect(String(del[0])).toContain("series=from");
  });

  test("senza seriesId nessuna scelta e nessun badge", async () => {
    const ev = eventAt({ seriesId: null });
    detail(ev);
    open(ev);
    fireEvent.click(await screen.findByRole("button", { name: "Gestisci disdetta" }));
    expect(screen.queryByRole("radio", { name: "Solo questa" })).toBeNull();
    expect(screen.queryByText("Ricorrenza")).toBeNull();
  });

  test("chiusura di campo: nel dialogo «Da questa in poi» cambia il bottone e manda series=from", async () => {
    const ev = eventAt({ kind: "closed", note: "Ferie" });
    const f = detail(ev, (url, init) => (init?.method === "DELETE" ? { status: "applied" } : undefined));
    open(ev);
    fireEvent.click(await screen.findByRole("button", { name: "Rendi disponibile il campo" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Da questa in poi" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Rendi disponibile da questa in poi" }));
    expect(await screen.findByRole("heading", { name: "Occorrenze di nuovo disponibili" })).toBeInTheDocument();
    const del = f.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === "DELETE")!;
    expect(String(del[0])).toContain("series=from");
  });

  test("chiusura di struttura: la scelta sta solo sotto «Rendi disponibile la struttura» e manda series=from a reopenClosure", async () => {
    const ev = eventAt({ kind: "closed", structureWide: true, wholeDay: true, note: "Ferie" });
    const f = detail(ev, (url) => (url.endsWith("/closures/reopen") ? { status: "applied" } : undefined));
    open(ev);
    fireEvent.click(await screen.findByRole("button", { name: "Rendi disponibile solo questo campo" }));
    const field = await screen.findByRole("dialog");
    expect(within(field).queryByRole("radio", { name: "Da questa in poi" })).toBeNull();
    fireEvent.click(within(field).getByRole("button", { name: "Annulla" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rendi disponibile la struttura" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Da questa in poi" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Rendi disponibile da questa in poi" }));
    await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).endsWith("/closures/reopen"))).toBe(true));
    const reopen = f.mock.calls.find(([u]) => String(u).endsWith("/closures/reopen"))!;
    expect(bodyOf(reopen)).toMatchObject({ open: true, series: "from", seriesId: SERIES });
  });
});
