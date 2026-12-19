import "@testing-library/jest-dom/vitest";
import { StrictMode, type ComponentProps, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AppConfig, DelegationSpecInput } from "@cecampo/shared";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { isoToLocal } from "../../core/format";
import { applyRealtimeEvent } from "../../core/realtime";
import { RequireAccess } from "../../core/session";
import { SHELL_QUERY } from "../../lib/useMediaQuery";
import { testConfig } from "../../test/helpers";
import { stubPopover } from "../../test/infoTip";
import { stubQueries } from "../../test/media";
import { ALL_DAYS, WEEKDAYS, fromWindows, rangesValid, toWindows } from "./callWindows";
import { CallWindowsEditor } from "./Channels";
import { Bell } from "./Bell";
import { GestoreConflictForm, GestoreBookingDetail, GestoreMoveForm, GestoreNoteForm, GestoreVariationChoice } from "./BookingDetail";
import { GestoreCalendar, detailHref, mergeSlots } from "./Calendar";
import { bookingCalendarHref } from "./time";
import { CheckAnswer, outcomeMessage } from "./CheckAnswer";
import { GestoreAccount } from "./Account";
import { GestoreFields } from "./Fields";
import { GestoreHome } from "./Home";
import { GestoreNotifications } from "./Notifications";
import { GestoreNoticeForm } from "./Notices";
import { GestoreSubscription } from "./Subscription";

/** Avviso di «gestore.release.openWarning» con il nome dell'agente dei test. */
const OPEN_WARNING = "L'orario liberato diventa disponibile: AgenteProva può prenotarlo subito.";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function renderApp(ui: ReactElement, opts: { route?: string; path?: string; config?: AppConfig; notifiche?: boolean; qc?: QueryClient } = {}) {
  const qc = opts.qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={opts.config ?? testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[opts.route ?? "/"]}>
            <Routes>
              <Route path="/gestore/prenotazioni/:id" element={<p>PAGINA PRENOTAZIONE</p>} />
              {opts.notifiche && <Route path="/gestore/notifiche" element={<p>PAGINA NOTIFICHE</p>} />}
              <Route path={opts.path ?? "*"} element={ui} />
            </Routes>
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
    if (out instanceof Response) return out;
    // una Promise (es. che non si risolve mai) passa così com'è: simula una richiesta ancora in corso
    if (out instanceof Promise) return out as Promise<Response>;
    return new Response(JSON.stringify(out), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
/** GET /api/gestore/checks/:id: la verifica se c'è, altrimenti 404 not_found; `null` se l'indirizzo non è quello della singola verifica. */
const oneCheck = (url: string, checks: Array<{ id: string }>): unknown => {
  const m = /\/api\/gestore\/checks\/([^/?]+)$/.exec(url);
  if (!m) return null;
  const c = checks.find((x) => x.id === m[1]);
  return c ? { check: c } : new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
};
const calls = (fn: ReturnType<typeof stubFetch>, path: string) => fn.mock.calls.filter(([u]) => String(u).includes(path));
/** Le chiamate a `path` che non sono la lettura GET /api/gestore/move-requests del campanello. */
const postsTo = (fn: ReturnType<typeof stubFetch>, path: string) => calls(fn, path).filter(([u]) => !String(u).includes("/api/gestore/move-requests"));
/** Un'«ora» della fixture del Calendario (08:00–09:00) sono due celle da mezz'ora: i nomi delle due metà. */
const hourHalves = (name: string) => {
  const m = /^(.* )(\d{2}):00–(\d{2}):00 (.*)$/.exec(name)!;
  return [`${m[1]}${m[2]}:00–${m[2]}:30 ${m[4]}`, `${m[1]}${m[2]}:30–${m[3]}:00 ${m[4]}`];
};
/** Tocca entrambe le metà di un'«ora» libera. */
const clickHour = async (name: string) => {
  for (const n of hourHalves(name)) fireEvent.click(await screen.findByRole("button", { name: n }));
};
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

// «adesso» è fissato prima delle prenotazioni dei test (11 novembre): una prenotazione finita non è più attiva
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-11T12:00:00.000Z") }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const me = (role: "player" | "gestore") => ({
  user: { id: uuid(1), name: "Nome", email: "n@example.com", role, phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: role === "gestore" ? [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "trial" }] : [],
});

const check = { id: uuid(5), status: "CHECKING", structureId: uuid(2), structureName: "Circolo", fieldId: uuid(3), fieldName: "Campo 1", footballType: 5, candidates: [{ fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true }], yesAt: null, startAt: "2026-11-12T19:00:00.000Z", endAt: "2026-11-12T20:30:00.000Z", requestedAt: "2026-11-01T10:00:00.000Z", answer: null };

describe("verifica di disponibilità", () => {
  test("«Sì, libero» risponde yes", async () => {
    const f = stubFetch((url) => (url.includes("/answer") ? { status: "applied" } : url.includes("/api/gestore/checks") ? { checks: [] } : undefined));
    const onOutcome = vi.fn();
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={onOutcome} />);
    fireEvent.click(screen.getByText("Sì, libero"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "yes" });
    // non naviga e non mostra il messaggio: lo fa chi lo ospita
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "applied", answer: "yes" }));
    expect(screen.queryByText("Disponibilità registrata")).toBeNull();
  });

  const twoFields = [
    { fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true },
    { fieldId: uuid(4), name: "Campo 2", ord: 2, dropped: false, wanted: true },
  ];

  test("titolo della verifica: struttura e formato finché il campo non è assegnato", async () => {
    const open = { ...check, fieldId: null, fieldName: "calcio a 5", candidates: twoFields };
    stubFetch((url) => (url.includes("/api/me") ? me("gestore") : oneCheck(url, [open]) ?? (url.includes("/api/gestore/checks") ? { checks: [open] } : undefined)));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}` });
    expect(await screen.findByRole("heading", { name: "Circolo · calcio a 5" })).toBeInTheDocument();
  });

  test("«Sì, libero» con più campi chiede quale campo è libero, poi conferma con il campo scelto", async () => {
    const needsField = { checkId: check.id, structureName: "Circolo", footballType: 5, startAt: check.startAt, endAt: check.endAt, choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }, { ord: 2, fieldId: uuid(4), name: "Campo 2" }] };
    let n = 0;
    const f = stubFetch((url) => (url.includes("/answer") ? (n++ === 0 ? { status: "applied", needsField } : { status: "applied" }) : url.includes("/api/gestore/checks") ? { checks: [] } : undefined));
    const onOutcome = vi.fn();
    renderApp(<CheckAnswer question="Il campo è libero?" check={{ ...check, fieldId: null, fieldName: "calcio a 5", candidates: twoFields }} onOutcome={onOutcome} />);
    fireEvent.click(screen.getByText("Sì, libero"));
    expect(await screen.findByText("Quale campo è libero?")).toBeInTheDocument();
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "yes" });
    expect(screen.getByText("Conferma").closest("button")).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Campo 2" }));
    fireEvent.click(screen.getByText("Conferma"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(2));
    expect(bodyOf(calls(f, "/answer")[1]!)).toEqual({ answer: "yes", fieldId: uuid(4) });
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "applied", answer: "yes" }));
    expect(onOutcome).toHaveBeenCalledTimes(1);
    const keys = calls(f, "/answer").map((c) => new Headers((c[1] as RequestInit).headers).get("idempotency-key"));
    expect(new Set(keys).size).toBe(2);
  });

  test("verifica con il sì già ricevuto mostra subito i campi; un campo non più disponibile riporta le scelte rimaste", async () => {
    const stale = { error: "stale", needsField: { checkId: check.id, structureName: "Circolo", footballType: 5, startAt: check.startAt, endAt: check.endAt, choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }] } };
    const f = stubFetch((url) => (url.includes("/answer") ? new Response(JSON.stringify(stale), { status: 409, headers: { "content-type": "application/json" } }) : undefined));
    renderApp(<CheckAnswer question="Il campo è libero?" check={{ ...check, fieldId: null, fieldName: "calcio a 5", yesAt: "2026-11-01T10:05:00.000Z", candidates: twoFields }} onOutcome={vi.fn()} />);
    expect(screen.queryByText("Sì, libero")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Campo 2" }));
    fireEvent.click(screen.getByText("Conferma"));
    expect(await screen.findByText("Quel campo non è più disponibile.")).toBeInTheDocument();
    expect(calls(f, "/answer")).toHaveLength(1);
    expect(screen.queryByRole("radio", { name: "Campo 2" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Campo 1" })).toBeInTheDocument();
  });

  test("#125: la domanda sparisce nel passo «No» (titolo con il fuoco, poi il testo), «Annulla» la riporta, azzera i valori e ridà il fuoco a «No, occupato»", () => {
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={vi.fn()} />);
    expect(screen.getByText("Il campo è libero?")).toBeInTheDocument();
    const no = screen.getByRole("button", { name: "No, occupato" });
    expect(document.activeElement).not.toBe(no);
    fireEvent.click(no);
    expect(screen.queryByText("Il campo è libero?")).toBeNull();
    const h = screen.getByRole("heading", { level: 3, name: "Intervallo occupato" });
    expect(h).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(h);
    expect(screen.getByText("Indica da quando a quando il campo è occupato e perché.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Alle"), { target: { value: "2026-11-12T23:30" } });
    fireEvent.click(screen.getByRole("radio", { name: "Altro" }));
    fireEvent.change(screen.getByLabelText("Motivo (facoltativo)"), { target: { value: "Lavori" } });
    fireEvent.click(screen.getByText("Annulla"));
    expect(screen.getByText("Il campo è libero?")).toBeInTheDocument();
    expect(screen.queryByText("Intervallo occupato")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "No, occupato" }));
    fireEvent.click(screen.getByRole("button", { name: "No, occupato" }));
    expect(screen.getByLabelText("Alle")).toHaveValue(isoToLocal(check.endAt));
    expect(screen.getByRole("radio", { name: "Prenotazione esterna" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Altro" }));
    expect(screen.getByLabelText("Motivo (facoltativo)")).toHaveValue("");
  });

  test("«No, occupato» chiede intervallo e motivo, poi «Registra indisponibilità»", async () => {
    const f = stubFetch((url) => (url.includes("/answer") ? { status: "applied" } : undefined));
    const onOutcome = vi.fn();
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={onOutcome} />);
    fireEvent.click(screen.getByText("No, occupato"));
    expect(screen.getByText("Intervallo occupato")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Prenotazione esterna" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("radio", { name: "Manutenzione" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Altro" }));
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    const body = bodyOf(calls(f, "/answer")[0]!);
    expect(body).toMatchObject({ answer: "no", reason: "other", ifUnanswered: true });
    expect(body).not.toHaveProperty("note");
    expect(new Date(body.busyFrom).toISOString()).toBe(check.startAt);
    expect(new Date(body.busyTo).toISOString()).toBe(check.endAt);
    expect(body).toHaveProperty("ifUnbooked", true);
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "applied", answer: "no" }));
  });

  test("#106/#125: il motivo (facoltativo) c'è con Chiusura e con Altro, resta cambiando motivo e viaggia come note", async () => {
    const f = stubFetch((url) => (url.includes("/answer") ? { status: "applied" } : undefined));
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={vi.fn()} />);
    fireEvent.click(screen.getByText("No, occupato"));
    expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Chiusura" }));
    fireEvent.change(screen.getByLabelText("Motivo (facoltativo)"), { target: { value: "  Ferie  " } });
    fireEvent.click(screen.getByRole("radio", { name: "Prenotazione esterna" }));
    expect(screen.queryByLabelText("Motivo (facoltativo)")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Altro" }));
    expect(screen.getByLabelText("Motivo (facoltativo)")).toHaveValue("  Ferie  ");
    expect(screen.getByPlaceholderText("Lavori al campo")).toBeInTheDocument();
    expect(screen.getByText("Lo leggono i giocatori che cercano questo orario.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Chiusura" }));
    expect(screen.getByLabelText("Motivo (facoltativo)")).toHaveValue("  Ferie  ");
    expect(screen.getByPlaceholderText("Ferie")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toMatchObject({ answer: "no", reason: "closure", note: "Ferie" });
  });

  test("#125: «Altro» con la nota la invia come note, senza nota no", async () => {
    const f = stubFetch((url) => (url.includes("/answer") ? { status: "applied" } : undefined));
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={vi.fn()} />);
    fireEvent.click(screen.getByText("No, occupato"));
    fireEvent.click(screen.getByRole("radio", { name: "Altro" }));
    fireEvent.change(screen.getByLabelText("Motivo (facoltativo)"), { target: { value: " Lavori al campo " } });
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toMatchObject({ answer: "no", reason: "other", note: "Lavori al campo" });
  });

  test("#106: nessuna note con Prenotazione esterna né con il motivo vuoto", async () => {
    const f = stubFetch((url) => (url.includes("/answer") ? { status: "applied" } : undefined));
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={vi.fn()} />);
    fireEvent.click(screen.getByText("No, occupato"));
    fireEvent.click(screen.getByRole("radio", { name: "Chiusura" }));
    fireEvent.change(screen.getByLabelText("Motivo (facoltativo)"), { target: { value: "Ferie" } });
    fireEvent.click(screen.getByRole("radio", { name: "Prenotazione esterna" }));
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).not.toHaveProperty("note");
  });

  test("#103: «No, occupato» con l'intervallo sopra una prenotazione (409 slot_booked): testo nel modulo, il modulo resta coi valori, nessun esito; si può accorciare e riprovare", async () => {
    let n = 0;
    const f = stubFetch((url) => (url.includes("/answer") ? (n++ === 0 ? new Response(JSON.stringify({ error: "slot_booked" }), { status: 409 }) : { status: "applied" }) : url.includes("/api/gestore/calendar") ? { slots: [], externalEvents: [] } : undefined));
    const onOutcome = vi.fn();
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} inline onOutcome={onOutcome} />);
    fireEvent.click(screen.getByText("No, occupato"));
    fireEvent.change(screen.getByLabelText("Alle"), { target: { value: "2026-11-12T23:30" } });
    fireEvent.click(screen.getByRole("radio", { name: "Altro" }));
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    expect(await screen.findByRole("alert")).toHaveTextContent("In questo orario c'è una prenotazione. Controlla il calendario.");
    expect(onOutcome).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Alle")).toHaveValue("2026-11-12T23:30");
    expect(screen.getByRole("radio", { name: "Altro" })).toHaveAttribute("aria-checked", "true");
    fireEvent.change(screen.getByLabelText("Alle"), { target: { value: "2026-11-12T21:30" } });
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "applied", answer: "no" }));
    expect(calls(f, "/answer")).toHaveLength(2);
    expect(screen.queryByText("In questo orario c'è una prenotazione. Controlla il calendario.")).toBeNull();
  });

  test("#103: «No, occupato» fuori dal dialog (card): lo stesso testo nel modulo, non nel toast", async () => {
    stubFetch((url) => (url.includes("/answer") ? new Response(JSON.stringify({ error: "slot_booked" }), { status: 409 }) : undefined));
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={vi.fn()} />);
    fireEvent.click(screen.getByText("No, occupato"));
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    expect(await screen.findByRole("alert")).toHaveTextContent("In questo orario c'è una prenotazione. Controlla il calendario.");
  });
});

describe("verifica di disponibilità: proponi un altro orario (Trello #126)", () => {
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: false };
  const fld = (n: number, over: Record<string, unknown> = {}) => ({ id: uuid(n), structureId: uuid(2), name: `Campo ${n}`, footballType: 5, environment: "outdoor", surface: null, price90Cents: 6000, status: "active", photoUrl: null, preferred: false, ...over });
  const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const PROPOSE = "Proponi un altro orario";
  const TITLE = "Altro orario libero";
  const SUBMIT = "Invia proposta";
  const setup = (fields: unknown[] | (() => unknown[]), answer: (init?: RequestInit) => unknown = () => ({ status: "applied" }), c: ComponentProps<typeof CheckAnswer>["check"] = check) => {
    const f = stubFetch((url, init) =>
      url.includes("/answer") ? answer(init) : url.includes("/api/gestore/structure") ? { structure, fields: typeof fields === "function" ? fields() : fields, callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } } : undefined,
    );
    const onOutcome = vi.fn();
    renderApp(<CheckAnswer question="Il campo è libero?" check={c} onOutcome={onOutcome} />);
    return { f, onOutcome };
  };
  const open = async () => fireEvent.click(await screen.findByRole("button", { name: PROPOSE }));
  const times = (from: string, to: string) => {
    fireEvent.change(screen.getByLabelText("Dalle"), { target: { value: from } });
    fireEvent.change(screen.getByLabelText("Alle"), { target: { value: to } });
  };
  const submit = () => screen.getByRole("button", { name: SUBMIT });

  test("tre pulsanti nell'ordine «Sì, libero», «No, occupato», «Proponi un altro orario» (terziario, riga intera)", async () => {
    setup([fld(3)]);
    const third = await screen.findByRole("button", { name: PROPOSE });
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Sì, libero", "No, occupato", PROPOSE]);
    expect(third.className).toMatch(/pairWide/);
  });

  test("senza campi attivi dello stesso formato il terzo pulsante non si offre", async () => {
    const { f } = setup([fld(3, { footballType: 7 }), fld(4, { status: "disabled" })]);
    await waitFor(() => expect(calls(f, "/api/gestore/structure").length).toBeGreaterThan(0));
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(screen.queryByRole("button", { name: PROPOSE })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  test("senza la struttura caricata il terzo pulsante non si offre", async () => {
    stubFetch((url) => (url.includes("/api/gestore/structure") ? new Response("{}", { status: 500 }) : undefined));
    renderApp(<CheckAnswer question="Il campo è libero?" check={check} onOutcome={vi.fn()} />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(screen.queryByRole("button", { name: PROPOSE })).toBeNull();
  });

  test("il passo «No» è quello di prima: niente sezione dell'altro orario e nessun freeSlot", async () => {
    const { f } = setup([fld(3)]);
    await screen.findByRole("button", { name: PROPOSE });
    fireEvent.click(screen.getByText("No, occupato"));
    expect(screen.queryByRole("button", { name: /altro orario/i })).toBeNull();
    expect(screen.queryByRole("group", { name: TITLE })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Registra indisponibilità" }));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    const body = bodyOf(calls(f, "/answer")[0]!);
    expect(body).not.toHaveProperty("freeSlot");
    expect(body).toMatchObject({ answer: "no", reason: "external", ifUnanswered: true, ifUnbooked: true });
  });

  test("il passo: titolo a fuoco, testo visibile, Dalle/Alle vuoti, un solo campo senza scelta; il corpo ha l'occupato = slot richiesto, motivo «other», niente nota", async () => {
    const { f, onOutcome } = setup([fld(3)]);
    await open();
    const title = screen.getByRole("heading", { level: 3, name: TITLE });
    expect(document.activeElement).toBe(title);
    expect(screen.getByText("L'orario richiesto viene segnato occupato: puoi liberarlo dal calendario.")).toBeInTheDocument();
    expect(screen.queryByText("Il campo è libero?")).toBeNull();
    expect(screen.getByLabelText("Dalle")).toHaveValue("");
    expect(screen.getByLabelText("Alle")).toHaveValue("");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(submit()).toBeDisabled();
    times("17:00", "18:30");
    expect(submit()).not.toBeDisabled();
    fireEvent.click(submit());
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "no", busyFrom: check.startAt, busyTo: check.endAt, reason: "other", freeSlot: { fromTime: "17:00", toTime: "18:30", fieldIds: [uuid(3)] }, ifUnbooked: true, ifUnanswered: true });
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "applied", answer: "no" }));
  });

  test("un «sì» già dato: «Proponi un altro orario» si offre e l'invio ritira il «sì» (niente ifUnanswered)", async () => {
    const withYes = { ...check, yesAt: "2026-11-11T11:00:00.000Z", candidates: [{ fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true }, { fieldId: uuid(4), name: "Campo 2", ord: 2, dropped: false, wanted: true }] };
    const { f } = setup([fld(3)], undefined, withYes);
    fireEvent.click(await screen.findByRole("button", { name: "Indietro" }));
    await open();
    times("17:00", "18:30");
    fireEvent.click(submit());
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    const body = bodyOf(calls(f, "/answer")[0]!);
    expect(body).not.toHaveProperty("ifUnanswered");
    expect(body).toMatchObject({ answer: "no", reason: "other", freeSlot: { fromTime: "17:00", toTime: "18:30" } });
  });

  test("più campi: nessuna scelta di partenza, invio bloccato finché non si sceglie; «Tutti» manda tutti i campi del formato", async () => {
    const { f } = setup([fld(3), fld(4), fld(5, { footballType: 7 }), fld(6, { status: "disabled" })]);
    await open();
    const group = screen.getByRole("radiogroup", { name: "Campo" });
    expect(group).toHaveAttribute("aria-required", "true");
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Campo 3", "Campo 4", "Tutti i campi da calcio a 5"]);
    expect(within(group).getAllByRole("radio").every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
    times("17:00", "18:30");
    expect(submit()).toBeDisabled();
    fireEvent.click(within(group).getByRole("radio", { name: "Campo 4" }));
    expect(submit()).not.toBeDisabled();
    fireEvent.click(within(group).getByRole("radio", { name: "Tutti i campi da calcio a 5" }));
    fireEvent.click(submit());
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!).freeSlot).toEqual({ fromTime: "17:00", toTime: "18:30", fieldIds: [uuid(3), uuid(4)] });
  });

  test("più campi: un campo scelto manda solo quello", async () => {
    const { f } = setup([fld(3), fld(4)]);
    await open();
    times("17:00", "18:30");
    fireEvent.click(screen.getByRole("radio", { name: "Campo 4" }));
    fireEvent.click(submit());
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!).freeSlot.fieldIds).toEqual([uuid(4)]);
  });

  test("un orario solo scritto, uguale, non a mezz'ora, che comprende lo slot o troppo corto: errore e invio bloccato", async () => {
    setup([fld(3)]);
    await open();
    fireEvent.change(screen.getByLabelText("Dalle"), { target: { value: "17:00" } });
    expect(submit()).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
    times("17:00", "17:00");
    expect(screen.getByText("Scegli due orari diversi.")).toBeInTheDocument();
    times("17:10", "18:30");
    expect(screen.getByLabelText("Dalle").closest("div")).toHaveTextContent("Scegli un orario alle :00 o alle :30.");
    expect(submit()).toBeDisabled();
    // richiesto 20:00–21:30 (Roma)
    times("20:30", "22:00");
    expect(screen.queryByText("L'altro orario comprende quello richiesto: se il campo è libero, rispondi «Sì, libero».")).toBeNull();
    expect(submit()).not.toBeDisabled();
    times("19:30", "22:00");
    expect(screen.getByText("L'altro orario comprende quello richiesto: se il campo è libero, rispondi «Sì, libero».")).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    times("17:00", "18:00");
    expect(screen.getByLabelText("Alle").closest("div")).toHaveTextContent("L'altro orario deve durare almeno 90 minuti.");
    expect(submit()).toBeDisabled();
    times("17:00", "18:30");
    expect(screen.queryByText("L'altro orario deve durare almeno 90 minuti.")).toBeNull();
    expect(submit()).not.toBeDisabled();
  });

  test("un orario già passato è un errore", async () => {
    const past = { ...check, startAt: "2026-11-11T08:00:00.000Z", endAt: "2026-11-11T09:30:00.000Z" };
    setup([fld(3)], undefined, past);
    await open();
    times("07:00", "08:30");
    expect(screen.getByText("Questo orario è già passato.")).toBeInTheDocument();
    expect(submit()).toBeDisabled();
  });

  test("422 free_past: il modulo resta aperto coi valori e l'errore del server, nessun esito; cambiando un valore l'errore sparisce", async () => {
    const { onOutcome } = setup([fld(3)], () => json({ error: "free_past" }, 422));
    await open();
    times("17:00", "18:30");
    fireEvent.click(submit());
    expect(await screen.findByText("Questo orario è già passato.")).toBeInTheDocument();
    expect(onOutcome).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Dalle")).toHaveValue("17:00");
    expect(screen.getByLabelText("Alle")).toHaveValue("18:30");
    fireEvent.change(screen.getByLabelText("Dalle"), { target: { value: "17:30" } });
    expect(screen.queryByText("Questo orario è già passato.")).toBeNull();
  });

  test("422 con gli altri codici free_*: il testo giusto, e quello di ripiego per i codici sconosciuti", async () => {
    for (const [code, text] of [["free_not_half_hour", "Scegli un orario alle :00 o alle :30."], ["free_overlaps_busy", "Orario non valido. Controlla gli orari e riprova."], ["free_covers_slot", "L'altro orario comprende quello richiesto: se il campo è libero, rispondi «Sì, libero»."], ["free_invalid", "Orario non valido. Controlla gli orari e riprova."], ["free_field_invalid", "Orario non valido. Controlla gli orari e riprova."], ["free_boh", "Orario non valido. Controlla gli orari e riprova."]] as const) {
      cleanup();
      setup([fld(3)], () => json({ error: code }, 422));
      await open();
      times("17:00", "18:30");
      fireEvent.click(submit());
      expect(await screen.findByText(text)).toBeInTheDocument();
    }
  });

  test("slot_booked: il modulo resta aperto con i valori", async () => {
    const { onOutcome } = setup([fld(3)], () => json({ error: "slot_booked" }, 409));
    await open();
    times("17:00", "18:30");
    fireEvent.click(submit());
    expect(await screen.findByText("In questo orario c'è una prenotazione. Controlla il calendario.")).toBeInTheDocument();
    expect(onOutcome).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Dalle")).toHaveValue("17:00");
    expect(screen.getByLabelText("Alle")).toHaveValue("18:30");
  });

  test("free_field_invalid: la struttura si rilegge e la scelta del campo si toglie; senza più campi si torna alla domanda", async () => {
    let list = [fld(3), fld(4)];
    const { f } = setup(() => list, () => json({ error: "free_field_invalid" }, 422));
    await open();
    const before = calls(f, "/api/gestore/structure").length;
    times("17:00", "18:30");
    fireEvent.click(screen.getByRole("radio", { name: "Campo 4" }));
    list = [fld(3), fld(5)];
    fireEvent.click(submit());
    await waitFor(() => expect(screen.getByRole("radio", { name: "Campo 5" })).toBeInTheDocument());
    expect(calls(f, "/api/gestore/structure").length).toBeGreaterThan(before);
    expect(screen.getAllByRole("radio").every((x) => x.getAttribute("aria-checked") === "false")).toBe(true);
    expect(submit()).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Campo 5" }));
    list = [];
    fireEvent.click(submit());
    await waitFor(() => expect(screen.getByText("Il campo è libero?")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: PROPOSE })).toBeNull();
  });

  test("«Annulla» azzera orari, campo ed errore, torna alla domanda col fuoco su «Proponi un altro orario»", async () => {
    const { f } = setup([fld(3), fld(4)], () => json({ error: "slot_booked" }, 409));
    await open();
    times("17:00", "18:30");
    fireEvent.click(screen.getByRole("radio", { name: "Campo 4" }));
    fireEvent.click(submit());
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.getByText("Il campo è libero?")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    const third = screen.getByRole("button", { name: PROPOSE });
    expect(document.activeElement).toBe(third);
    fireEvent.click(third);
    expect(screen.getByLabelText("Dalle")).toHaveValue("");
    expect(screen.getByLabelText("Alle")).toHaveValue("");
    expect(screen.getAllByRole("radio").every((x) => x.getAttribute("aria-checked") === "false")).toBe(true);
    expect(calls(f, "/answer")).toHaveLength(1);
  });

  test("invio perso: lo stesso corpo riprova e recupera (esito semplice), un orario modificato è stale", async () => {
    for (const edited of [false, true]) {
      cleanup();
      let n = 0;
      const { onOutcome } = setup([fld(3)], () => (n++ === 0 ? new Response("{}", { status: 503 }) : { status: "duplicate" }));
      await open();
      times("17:00", "18:30");
      fireEvent.click(submit());
      await waitFor(() => expect(n).toBe(1));
      await waitFor(() => expect(submit()).not.toBeDisabled());
      await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
      expect(onOutcome).not.toHaveBeenCalled();
      if (edited) times("17:30", "19:00");
      fireEvent.click(submit());
      await waitFor(() => expect(onOutcome).toHaveBeenCalledWith(edited ? { kind: "stale" } : { kind: "applied", answer: "no" }));
    }
  });

  test("un orario che si sovrappone a quello richiesto è ammesso: il corpo parte con freeSlot", async () => {
    const { f } = setup([fld(3)]);
    await open();
    times("20:30", "22:00");
    fireEvent.click(submit());
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toMatchObject({ answer: "no", busyFrom: check.startAt, busyTo: check.endAt, reason: "other", freeSlot: { fromTime: "20:30", toTime: "22:00" } });
  });

  test("l'esito porta l'alternativa con «full»", async () => {
    const { onOutcome } = setup([fld(3)], () => ({ status: "applied", alternative: { opened: true, full: true, offered: 2 } }));
    await open();
    times("17:00", "18:30");
    fireEvent.click(submit());
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "applied", answer: "no", alternative: { opened: true, full: true, offered: 2 } }));
  });

  test("outcomeMessage: proposta, solo aperto, niente da aprire, senza alternativa e «sì»", () => {
    const t = (k: string) => k;
    const m = (alternative?: { opened: boolean; full: boolean; offered: number }, answer: "yes" | "no" = "no") => outcomeMessage({ kind: "applied", answer, alternative }, t);
    expect(m({ opened: true, full: true, offered: 2 })).toBe("gestore.check.propose.done.offered");
    expect(m({ opened: true, full: false, offered: 2 })).toBe("gestore.check.propose.done.offeredPartial");
    expect(m({ opened: true, full: true, offered: 0 })).toBe("gestore.check.propose.done.opened");
    expect(m({ opened: true, full: false, offered: 0 })).toBe("gestore.check.propose.done.openedPartial");
    expect(m({ opened: false, full: false, offered: 0 })).toBe("gestore.check.propose.done.nothing");
    expect(m()).toBe("gestore.no.calendario-aggiornato");
    expect(m(undefined, "yes")).toBe("gestore.yes.disponibilita-registrata");
  });
});

describe("verifica di disponibilità: esiti della risposta", () => {
  const twoFields = [
    { fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true },
    { fieldId: uuid(4), name: "Campo 2", ord: 2, dropped: false, wanted: true },
  ];
  const needsField = { checkId: check.id, structureName: "Circolo", footballType: 5, startAt: check.startAt, endAt: check.endAt, choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }, { ord: 2, fieldId: uuid(4), name: "Campo 2" }] };
  const booked = { bookingId: uuid(7), title: "Prenotazione effettuata", text: "Prenotazione effettuata" };
  const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const setup = (handler: Handler, c: ComponentProps<typeof CheckAnswer>["check"] = check) => {
    const f = stubFetch((url, init) => (url.includes("/answer") ? handler(url, init) : undefined));
    const onOutcome = vi.fn();
    renderApp(<CheckAnswer question="Il campo è libero?" check={c} onOutcome={onOutcome} />);
    return { f, onOutcome };
  };
  const yes = () => fireEvent.click(screen.getByText("Sì, libero"));
  const settled = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

  test("«Sì» che prenota: esito booked", async () => {
    const { onOutcome } = setup(() => ({ status: "applied", booked }));
    yes();
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "booked" }));
  });

  test("risposta finale già registrata (duplicate) senza un invio perso prima: stale, anche con «booked»", async () => {
    const a = setup(() => ({ status: "duplicate" }));
    yes();
    await waitFor(() => expect(a.onOutcome).toHaveBeenCalledWith({ kind: "stale" }));
    cleanup();
    const b = setup(() => ({ status: "duplicate", booked }));
    yes();
    await waitFor(() => expect(b.onOutcome).toHaveBeenCalledWith({ kind: "stale" }));
    expect(b.onOutcome).toHaveBeenCalledTimes(1);
  });

  test("duplicate dopo un invio finito in rete o con un 5xx, con lo stesso corpo: recupero della risposta persa", async () => {
    for (const lost of [() => Promise.reject(new TypeError("network")), () => new Response("{}", { status: 503 })]) {
      cleanup();
      let n = 0;
      const { onOutcome } = setup(() => (n++ === 0 ? (lost() as Response) : { status: "duplicate", booked }));
      yes();
      await waitFor(() => expect(screen.getByText("Sì, libero").closest("button")).not.toBeDisabled());
      await settled();
      expect(onOutcome).not.toHaveBeenCalled();
      yes();
      await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "booked" }));
    }
  });

  test("duplicate dopo un invio perso ma con un corpo diverso: stale", async () => {
    let n = 0;
    const { onOutcome } = setup(() => (n++ === 0 ? new Response("{}", { status: 500 }) : { status: "duplicate" }));
    yes();
    await waitFor(() => expect(screen.getByText("Sì, libero").closest("button")).not.toBeDisabled());
    await settled();
    fireEvent.click(screen.getByText("No, occupato"));
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "stale" }));
  });

  test("duplicate con i campi da scegliere: si mostrano sempre le scelte", async () => {
    const { onOutcome } = setup(() => ({ status: "duplicate", needsField }), { ...check, fieldId: null, fieldName: "calcio a 5", candidates: twoFields });
    yes();
    expect(await screen.findByText("Quale campo è libero?")).toBeInTheDocument();
    expect(onOutcome).not.toHaveBeenCalled();
  });

  test("409: stale; 409 con le scelte rimaste: fieldTaken e nessun esito", async () => {
    const a = setup(() => json({ error: "stale" }, 409));
    yes();
    await waitFor(() => expect(a.onOutcome).toHaveBeenCalledWith({ kind: "stale" }));
    cleanup();
    const b = setup(() => json({ error: "stale", needsField: { ...needsField, choices: [needsField.choices[0]] } }, 409), { ...check, yesAt: "2026-11-01T10:05:00.000Z", fieldId: null, candidates: twoFields });
    fireEvent.click(screen.getByRole("radio", { name: "Campo 2" }));
    fireEvent.click(screen.getByText("Conferma"));
    expect(await screen.findByText("Quel campo non è più disponibile.")).toBeInTheDocument();
    expect(b.onOutcome).not.toHaveBeenCalled();
  });

  test("5xx: errore nel toast, il modulo resta e nessun esito", async () => {
    const { onOutcome } = setup(() => new Response("{}", { status: 500 }));
    yes();
    expect(await screen.findByText("Risposta non registrata. Riprova.")).toBeInTheDocument();
    expect(onOutcome).not.toHaveBeenCalled();
    expect(screen.getByText("Sì, libero")).toBeInTheDocument();
  });

  test("senza scelte rimaste dopo un «sì»: stale", async () => {
    const { onOutcome } = setup(() => ({ status: "applied", needsField: { ...needsField, choices: [] } }));
    yes();
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ kind: "stale" }));
  });

  test("un esito in ritardo dopo lo smontaggio non arriva a nessuno", async () => {
    let release: (r: Response) => void = () => {};
    const { f, onOutcome } = setup(() => new Promise<Response>((r) => { release = r; }));
    yes();
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    cleanup();
    release(new Response(JSON.stringify({ status: "applied" }), { status: 200 }));
    await settled();
    expect(onOutcome).not.toHaveBeenCalled();
  });
});

describe("calendario: dettaglio notifica", () => {
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [], timeline: [] };
  const feed = (checks: unknown[], b?: unknown): Handler => (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/answer")) return { status: "applied" };
    const one = oneCheck(url, checks as Array<{ id: string }>);
    if (one !== null) return one;
    if (url.includes("/api/gestore/checks")) return { checks };
    if (b && url.includes(`/api/gestore/bookings/${booking.id}`)) return { booking: b };
    return undefined;
  };

  test("?verifica= mostra la card, «Sì, libero» risponde e torna alle notifiche", async () => {
    const f = stubFetch(feed([check]));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}`, notifiche: true });
    // struttura non ancora letta: il testo è quello da slot di griglia
    expect(await screen.findByText("Il campo è libero? Con il sì resta disponibile: AgenteProva può prenotarlo anche più avanti.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Circolo · Campo 1" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Calendario" })).toBeInTheDocument();
    expect(screen.getByText("Disponibilità dei tuoi campi.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torna alle notifiche" })).toHaveAttribute("href", "/gestore/notifiche");
    fireEvent.click(screen.getByText("Sì, libero"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "yes" });
    expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
  });

  test("testo della domanda: il sì resta disponibile (#123: nessuna variante «solo per questo orario»)", async () => {
    stubFetch(feed([check]));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}`, notifiche: true });
    expect(await screen.findByText("Il campo è libero? Con il sì resta disponibile: AgenteProva può prenotarlo anche più avanti.")).toBeInTheDocument();
    expect(screen.queryByText("Il campo è libero? Il sì vale solo per questo orario.")).toBeNull();
  });

  test("«Sì, libero» che prenota torna alle Notifiche con il toast «Prenotazione effettuata», anche se la verifica sparisce dall'elenco", async () => {
    let answered = false;
    const f = stubFetch((url) => {
      if (url.includes("/answer")) {
        answered = true;
        return { status: "applied", booked: { bookingId: booking.id, title: "Prenotazione effettuata", text: "Prenotazione effettuata" } };
      }
      return feed(answered ? [] : [check], booking)(url);
    });
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}`, notifiche: true });
    fireEvent.click(await screen.findByText("Sì, libero"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
    expect(screen.getByText("Prenotazione effettuata")).toBeInTheDocument();
    expect(screen.queryByText("Prenotazione confermata · Marco Rossi")).toBeNull();
    expect(screen.queryByText("La verifica è già stata chiusa.")).toBeNull();
  });

  describe("chiusa altrove mentre è aperta (?verifica=)", () => {
    const refresh = (qc: QueryClient) => act(async () => void (await qc.invalidateQueries({ queryKey: ["gestore", "checks"] })));

    test("card: risposta al telefono → torna alle notifiche con «Hai risposto al telefono. Verifica chiusa.»", async () => {
      let now: unknown = check;
      stubFetch((url) => (url.includes("/api/gestore/checks/") ? { check: now } : feed([check])(url)));
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}`, notifiche: true, qc });
      await screen.findByText("Sì, libero");
      now = { ...check, status: "ANSWERED", answer: "yes", answeredVia: "voice" };
      await refresh(qc);
      expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
      expect(screen.getByText("Hai risposto al telefono. Verifica chiusa.")).toBeInTheDocument();
    });

    test("card: chiusa da un altro canale → «La verifica è già stata chiusa.»", async () => {
      let now: unknown = check;
      stubFetch((url) => (url.includes("/api/gestore/checks/") ? { check: now } : feed([check])(url)));
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}`, notifiche: true, qc });
      await screen.findByText("Sì, libero");
      now = { ...check, status: "ANSWERED", answer: "no", answeredVia: "whatsapp" };
      await refresh(qc);
      expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
      expect(screen.getByText("La verifica è già stata chiusa.")).toBeInTheDocument();
    });

    test("card: un «sì» dato da qui (campo da scegliere) non chiude, né durante l'invio né dopo", async () => {
      let now: unknown = check;
      let release: (r: Response) => void = () => {};
      stubFetch((url) => (url.includes("/answer") ? new Promise<Response>((r) => { release = r; }) : url.includes("/api/gestore/checks/") ? { check: now } : feed([check])(url)));
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}`, notifiche: true, qc });
      fireEvent.click(await screen.findByText("Sì, libero"));
      now = { ...check, status: "ANSWERED", answer: "yes", answeredVia: "pwa" };
      await refresh(qc); // invio in corso
      expect(screen.queryByText("PAGINA NOTIFICHE")).toBeNull();
      release(new Response(JSON.stringify({ status: "applied" }), { status: 200 }));
      expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
      expect(screen.getByText("Disponibilità registrata")).toBeInTheDocument();
      expect(screen.queryByText("Hai risposto al telefono. Verifica chiusa.")).toBeNull();
    });
  });

  test("verifica già chiusa: messaggio e nessuna card", async () => {
    stubFetch(feed([]));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}` });
    expect(await screen.findByText("La verifica è già stata chiusa.")).toBeInTheDocument();
    expect(screen.queryByText("Sì, libero")).toBeNull();
  });

  test("?prenotazione= rimanda alla pagina della prenotazione, prenotata o annullata, senza dialog né card", async () => {
    for (const b of [booking, { ...booking, status: "CANCELLED" as const }]) {
      cleanup();
      stubFetch(feed([], b));
      renderApp(<GestoreCalendar />, { route: `/gestore/calendario?prenotazione=${booking.id}&campo=x` });
      expect(await screen.findByText("PAGINA PRENOTAZIONE")).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText("Segnala variazione")).toBeNull();
    }
  });

  test("senza parametri non c'è nessuna card", async () => {
    stubFetch(feed([check]));
    renderApp(<GestoreCalendar />, { route: "/gestore/calendario" });
    expect(await screen.findByRole("heading", { name: "Calendario" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Torna alle notifiche" })).toBeNull();
  });
});

describe("fasce di chiamata", () => {
  test("serializzazione giorni × fasce", () => {
    expect(toWindows(WEEKDAYS, [{ start: 540, end: 720 }])).toHaveLength(5);
    const w = toWindows([6, 7], [{ start: 1080, end: 1260 }, { start: 720, end: 840 }]);
    expect(w).toEqual([
      { dayOfWeek: 6, startMinute: 720, endMinute: 840 },
      { dayOfWeek: 6, startMinute: 1080, endMinute: 1260 },
      { dayOfWeek: 7, startMinute: 720, endMinute: 840 },
      { dayOfWeek: 7, startMinute: 1080, endMinute: 1260 },
    ]);
    expect(toWindows(ALL_DAYS, [{ start: 0, end: 60 }, { start: 100, end: 200 }])).toHaveLength(14);
  });

  test("lettura inversa e validazione", () => {
    expect(fromWindows(toWindows(WEEKDAYS, [{ start: 540, end: 720 }, { start: 900, end: 1200 }]))).toEqual({ days: WEEKDAYS, ranges: [{ start: 540, end: 720 }, { start: 900, end: 1200 }] });
    expect(fromWindows([]).days).toEqual(ALL_DAYS);
    expect(rangesValid([{ start: 600, end: 700 }, { start: 650, end: 800 }])).toBe(false);
    expect(rangesValid([{ start: 700, end: 600 }])).toBe(false);
  });

  test("«Salva disponibilità» invia PUT /api/gestore/call-windows con il preset scelto", async () => {
    const f = stubFetch((url) => (url.includes("/call-windows") ? { timezone: "Europe/Rome", windows: [], exceptions: [] } : undefined));
    renderApp(<CallWindowsEditor structureId={uuid(2)} callWindows={{ timezone: "Europe/Rome", windows: [], exceptions: [] }} />);
    expect(screen.getByText("Tutti i giorni · 09:00–21:00")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Weekend" }));
    fireEvent.click(screen.getByRole("button", { name: /Dopo il lavoro/ }));
    expect(screen.getByText("Weekend · 18:00–21:00")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Salva disponibilità"));
    await waitFor(() => expect(calls(f, "/call-windows")).toHaveLength(1));
    const call = calls(f, "/call-windows")[0]!;
    expect((call[1] as RequestInit).method).toBe("PUT");
    expect(bodyOf(call)).toEqual({ structureId: uuid(2), windows: [{ dayOfWeek: 6, startMinute: 1080, endMinute: 1260 }, { dayOfWeek: 7, startMinute: 1080, endMinute: 1260 }], exceptions: [] });
  });

  test("seconda fascia sovrapposta: salvataggio disabilitato", () => {
    renderApp(<CallWindowsEditor callWindows={{ timezone: "Europe/Rome", windows: [{ id: "1", dayOfWeek: 1, startMinute: 540, endMinute: 1440 }], exceptions: [] }} />);
    fireEvent.click(screen.getByText("+ Aggiungi una seconda fascia"));
    expect(screen.getByText("Salva disponibilità")).toBeDisabled();
  });
});

describe("abbonamento (nessun contatore consumi, D19)", () => {
  const serviceState = { structureId: uuid(2), serviceState: "trial", changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: "2027-01-12T10:00:00.000Z", endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: null }, daysRemaining: 24 };
  const handler: Handler = (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/service-state")) return serviceState;
    return undefined;
  };

  test("la pagina abbonamento non mostra consumi né crediti", async () => {
    stubFetch(handler);
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText("24 giorni rimanenti")).toBeInTheDocument();
    expect(screen.queryByText(/CONSUMI/)).toBeNull();
    expect(screen.queryByText(/crediti disponibili/)).toBeNull();
  });

  test("in testa il link «Torna all’account» verso /gestore/account; niente pulsante in fondo", async () => {
    stubFetch(handler);
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText("24 giorni rimanenti")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torna all’account" })).toHaveAttribute("href", "/gestore/account");
    expect(screen.getAllByText("Torna all’account")).toHaveLength(1);
  });

  const sub = (over: Record<string, unknown>): Handler => (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/service-state")) return { ...serviceState, ...over };
    return undefined;
  };
  const active = { serviceState: "active", daysRemaining: null, billing: { available: true, subscription: { status: "active", currentPeriodEnd: "2027-02-12T10:00:00.000Z", cancelAtPeriodEnd: false } } };

  test("in prova: corpo con giorni e data, comprende, prezzo; «Attiva l’abbonamento» disattivato con la nota dei pagamenti non attivi", async () => {
    stubFetch(handler);
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText(/La prova dura 30 giorni e finisce il 12 gennaio\./)).toBeInTheDocument();
    expect(screen.getByText("Un solo piano, con tutto: app, WhatsApp, Telegram e telefono.")).toBeInTheDocument();
    expect(screen.getByText(/al mese, IVA inclusa/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Attiva l’abbonamento" })).toBeDisabled();
    expect(screen.getByText("I pagamenti non sono ancora attivi. Riprova più avanti.")).toBeInTheDocument();
  });

  test("in configurazione: «Attiva l’abbonamento» c'è (abilitato con Stripe), con comprende e prezzo", async () => {
    stubFetch(sub({ serviceState: "setup", daysRemaining: null, trialEndsAt: null, billing: { available: true, subscription: null } }));
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText("Un solo piano, con tutto: app, WhatsApp, Telegram e telefono.")).toBeInTheDocument();
    expect(screen.getByText(/al mese, IVA inclusa/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Attiva l’abbonamento" })).toBeEnabled();
  });

  test("attivo: rinnovo con data e prezzo, «Gestisci pagamento e ricevute» abilitato con Stripe configurato", async () => {
    stubFetch(sub(active));
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText(/Si rinnova il 12 febbraio a .* al mese\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Gestisci pagamento e ricevute" })).toBeEnabled();
  });

  describe("verso Stripe", () => {
    const assign = vi.fn();
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    const stripeHandler = (over: Record<string, unknown>): Handler => (url, init) => {
      if (url.includes("/api/billing/")) {
        calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return { url: "https://stripe.test/go" };
      }
      return sub(over)(url, init);
    };
    afterEach(() => {
      assign.mockReset();
      calls.length = 0;
    });

    test("in prova «Attiva l’abbonamento» apre il Checkout della struttura attiva", async () => {
      vi.stubGlobal("location", { ...window.location, assign });
      stubFetch(stripeHandler({ billing: { available: true, subscription: null } }));
      renderApp(<GestoreSubscription />);
      const button = await screen.findByRole("button", { name: "Attiva l’abbonamento" });
      expect(button).toBeEnabled();
      button.click();
      await waitFor(() => expect(assign).toHaveBeenCalledWith("https://stripe.test/go"));
      expect(calls[0]).toMatchObject({ url: expect.stringContaining("/api/billing/checkout"), method: "POST", body: { plan: "gestore", structureId: uuid(2) } });
    });

    test("attivo: «Gestisci pagamento e ricevute» apre il portale", async () => {
      vi.stubGlobal("location", { ...window.location, assign });
      stubFetch(stripeHandler(active));
      renderApp(<GestoreSubscription />);
      (await screen.findByRole("button", { name: "Gestisci pagamento e ricevute" })).click();
      await waitFor(() => expect(assign).toHaveBeenCalledWith("https://stripe.test/go"));
      expect(calls[0]!.url).toContain("/api/billing/portal");
    });
  });

  test("attivo senza abbonamento: nessuna riga di rinnovo", async () => {
    stubFetch(sub({ ...active, billing: { available: true, subscription: null } }));
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText(/Un solo piano, con tutto/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Gestisci pagamento e ricevute" })).toBeNull();
    expect(screen.queryByText(/Si rinnova/)).toBeNull();
  });

  test("disdetto: badge «Attivo fino al…» e «Riattiva il rinnovo»; pagamento non riuscito: nota in cima e «Aggiorna il pagamento»", async () => {
    stubFetch(sub({ ...active, billing: { available: true, subscription: { status: "active", currentPeriodEnd: "2027-02-12T10:00:00.000Z", cancelAtPeriodEnd: true } } }));
    const { unmount } = renderApp(<GestoreSubscription />);
    expect(await screen.findByText("Attivo fino al 12 febbraio")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riattiva il rinnovo" })).toBeEnabled();
    unmount();
    stubFetch(sub({ ...active, billing: { available: true, subscription: { status: "past_due", currentPeriodEnd: "2027-02-12T10:00:00.000Z", cancelAtPeriodEnd: false } } }));
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText(/Non siamo riusciti ad addebitare il rinnovo\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aggiorna il pagamento" })).toBeEnabled();
  });

  test("terminato dopo un abbonamento pagato: badge «Abbonamento terminato»; dopo la sola prova «Prova terminata»", async () => {
    stubFetch(sub({ serviceState: "expired", daysRemaining: null, endedAfterPaid: true }));
    const { unmount } = renderApp(<GestoreSubscription />);
    expect(await screen.findByText("Abbonamento terminato")).toBeInTheDocument();
    expect(screen.getByText("Le prenotazioni esistenti restano valide. Storico e report restano consultabili.")).toBeInTheDocument();
    unmount();
    stubFetch(sub({ serviceState: "expired", daysRemaining: null }));
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText("Prova terminata")).toBeInTheDocument();
  });

  test("nessun selettore di stato: lo stato non si cambia dalla pagina", async () => {
    stubFetch(handler);
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText("24 giorni rimanenti")).toBeInTheDocument();
    expect(screen.queryByText("Esplora gli stati · demo")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });
});

describe("home: avviso di prova", () => {
  // sotto 1024px la card sta nella pagina; da 1024px è in fondo alla sidebar (vedi «card del piano nella sidebar»)
  beforeEach(() => void stubQueries({ [SHELL_QUERY]: false }));
  const home = (serviceState: string, daysRemaining: number | null): Handler => (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState, changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: "2027-01-12T10:00:00.000Z", endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: null }, daysRemaining };
    if (url.includes("/api/gestore/checks")) return { checks: [] };
    if (url.includes("/api/gestore/bookings")) return { bookings: [] };
    if (url.includes("/api/chat/history")) return { messages: [], nextBefore: null };
    return undefined;
  };

  test("in prova: striscia fuori da main con riga, link e barra dei giorni trascorsi; con chat vuota e con messaggi", async () => {
    const a = stubFetch(home("trial", 24));
    const r = renderApp(<GestoreHome />);
    const line = await screen.findByText("Prova gratuita · 24 giorni rimanenti");
    expect(screen.getByRole("main")).not.toContainElement(line);
    expect(screen.queryByText("Prova gratuita · AgenteProva")).toBeNull();
    r.unmount();
    stubFetch((url, init) => (url.includes("/api/chat/history") ? { messages: [{ id: uuid(9), role: "user", text: "Il campo 2 è occupato", widgets: [], createdAt: "2026-01-01T10:00:00.000Z" }], nextBefore: null } : home("trial", 24)(url, init)));
    renderApp(<GestoreHome />);
    expect(await screen.findByText("Il campo 2 è occupato")).toBeInTheDocument();
    expect(await screen.findByText("Prova gratuita · 24 giorni rimanenti")).toBeInTheDocument();
    expect(screen.getByRole("main")).not.toContainElement(screen.getByText("Prova gratuita · 24 giorni rimanenti"));
    void a;
    const bar = screen.getByLabelText("Tempo di prova trascorso");
    expect(bar).toHaveAttribute("max", "30");
    expect(bar).toHaveAttribute("value", "6");
    expect(screen.getByRole("link", { name: "Attiva l’abbonamento" })).toHaveAttribute("href", "/gestore/account/abbonamento");
    expect(screen.queryByText("Account gestore ↗")).toBeNull();
    expect(screen.queryByText(/Configura/)).toBeNull();
  });

  test("scaduta: una riga e il link, senza barra, fuori da main; pagamento non riuscito: riga e «Aggiorna il pagamento»", async () => {
    stubFetch(home("expired", null));
    renderApp(<GestoreHome />);
    expect(await screen.findByText(/Le nuove operazioni .* sono sospese\./)).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByRole("link", { name: "Attiva l’abbonamento" })).toHaveAttribute("href", "/gestore/account/abbonamento");
  });

  test("in scadenza: eyebrow «Prova in scadenza»", async () => {
    stubFetch(home("ending", 2));
    renderApp(<GestoreHome />);
    expect(await screen.findByText("Prova gratuita · 2 giorni rimanenti")).toBeInTheDocument();
    expect(screen.getAllByRole("link").some((l) => l.getAttribute("href") === "/gestore/account/abbonamento")).toBe(true);
  });

  test("all'ultimo giorno: «Ultimo giorno di prova», non «1 giorni rimanenti»", async () => {
    stubFetch(home("ending", 1));
    renderApp(<GestoreHome />);
    expect(await screen.findByText("Ultimo giorno di prova")).toBeInTheDocument();
    expect(screen.queryByText(/giorni rimanenti/)).toBeNull();
  });

  test("la chat non mostra più le sezioni di verifiche e prenotazioni né i suggerimenti", async () => {
    stubFetch(home("trial", 24));
    renderApp(<GestoreHome />);
    expect(await screen.findByRole("heading", { name: "Che variazione segniamo?" })).toBeInTheDocument();
    expect(screen.queryByText("Verifiche disponibilità")).toBeNull();
    expect(screen.queryByText("Prenotazioni effettuate")).toBeNull();
    expect(screen.queryByTestId("checks-count")).toBeNull();
    expect(screen.queryByText(/Quanto abbiamo libero sabato/)).toBeNull();
    expect(screen.getByRole("link", { name: "Notifiche" })).toHaveAttribute("href", "/gestore/notifiche");
  });

  test.each([["setup", null], ["active", null]] as const)("in stato %s non c'è nessun avviso", async (stato, days) => {
    const fetchMock = stubFetch(home(stato, days));
    renderApp(<GestoreHome />);
    expect(await screen.findByRole("heading", { name: "Che variazione segniamo?" })).toBeInTheDocument();
    await waitFor(() => expect(calls(fetchMock, "/api/gestore/service-state").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByText(/giorni rimanenti/)).toBeNull());
    expect(screen.queryByLabelText("Tempo di prova trascorso")).toBeNull();
    expect(screen.queryByText(/Configura/)).toBeNull();
    expect(screen.queryByText("Account gestore ↗")).toBeNull();
  });
});

describe("card del piano nella sidebar (da 1024px)", () => {
  const svc = (over: Record<string, unknown>): Handler => (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState: "trial", changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: "2027-01-12T10:00:00.000Z", endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: null }, daysRemaining: 24, ...over };
    if (url.includes("/api/chat/history")) return { messages: [], nextBefore: null };
    return undefined;
  };
  const card = async () => within(await screen.findByRole("navigation")).findByRole("region", { name: "Il tuo abbonamento" });

  test("in prova: nella navigazione, con barra e link; non nell'intro della chat né in Account", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubFetch(svc({}));
    renderApp(<GestoreAccount />);
    const c = await card();
    expect(within(c).getByText("24 giorni rimanenti")).toBeInTheDocument();
    expect(within(c).getByLabelText("Tempo di prova trascorso")).toBeInTheDocument();
    expect(within(c).getByRole("link", { name: "Attiva l’abbonamento" })).toHaveAttribute("href", "/gestore/account/abbonamento");
    expect(screen.getAllByText("24 giorni rimanenti")).toHaveLength(1);
    cleanup();
    stubFetch(svc({}));
    renderApp(<GestoreHome />);
    await screen.findByRole("heading", { name: "Che variazione segniamo?" });
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText(/giorni rimanenti/)).toBeNull();
  });

  test("l'account ha la riga «Dati e sicurezza» verso /gestore/account/sicurezza", async () => {
    stubQueries({ [SHELL_QUERY]: false });
    stubFetch(svc({}));
    renderApp(<GestoreAccount />);
    expect(await screen.findByText("Email e telefono dell’account")).toBeInTheDocument();
    expect(screen.getByText("Dati e sicurezza").closest("a")).toHaveAttribute("href", "/gestore/account/sicurezza");
  });

  test("sotto 1024px la card non è nella sidebar", async () => {
    stubQueries({ [SHELL_QUERY]: false });
    stubFetch(svc({}));
    renderApp(<GestoreAccount />);
    expect(await screen.findByText("24 giorni rimanenti")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Il tuo abbonamento" })).toBeNull();
  });

  test("scaduta e pagamento non riuscito: stato di avviso", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubFetch(svc({ serviceState: "expired", daysRemaining: null }));
    renderApp(<GestoreAccount />);
    const c = await card();
    expect(c).toHaveAttribute("data-state", "alert");
    expect(within(c).getByText("Prova terminata")).toBeInTheDocument();
    cleanup();
    stubFetch(svc({ serviceState: "active", daysRemaining: null, billing: { available: true, subscription: { status: "past_due", currentPeriodEnd: "2027-02-12T10:00:00.000Z", cancelAtPeriodEnd: false } } }));
    renderApp(<GestoreAccount />);
    const d = await card();
    expect(d).toHaveAttribute("data-state", "alert");
    expect(within(d).getByText("Pagamento non riuscito")).toBeInTheDocument();
    expect(within(d).getByRole("link", { name: "Aggiorna il pagamento" })).toBeInTheDocument();
  });

  test("in configurazione la card non c'è; all'ultimo giorno «Ultimo giorno di prova»", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    const f = stubFetch(svc({ serviceState: "setup", daysRemaining: null }));
    renderApp(<GestoreAccount />);
    await waitFor(() => expect(calls(f, "/api/gestore/service-state").length).toBeGreaterThan(0));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole("region", { name: "Il tuo abbonamento" })).toBeNull();
    cleanup();
    stubFetch(svc({ serviceState: "ending", daysRemaining: 1 }));
    renderApp(<GestoreAccount />);
    expect(within(await card()).getByText("Ultimo giorno di prova")).toBeInTheDocument();
  });
});

describe("«Esci» nella sidebar (da 1024px)", () => {
  const h: Handler = (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState: "setup", changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: null, endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: null }, daysRemaining: null };
    if (url.includes("/api/chat/history")) return { messages: [], nextBefore: null };
    if (url.includes("/api/auth/logout")) return { ok: true };
    return undefined;
  };

  test("anche senza card del piano è in fondo alla navigazione ed esce subito, senza conferma", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    const f = stubFetch(h);
    renderApp(<GestoreAccount />);
    const nav = await screen.findByRole("navigation");
    const esci = await within(nav).findByRole("button", { name: "Esci" });
    expect(screen.queryByRole("region", { name: "Il tuo abbonamento" })).toBeNull();
    fireEvent.click(esci);
    await waitFor(() => expect(calls(f, "/api/auth/logout").length).toBe(1));
  });

  test("c'è anche sulla pagina della chat, che non ha la card del piano", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    stubFetch(h);
    renderApp(<GestoreHome />);
    const nav = await screen.findByRole("navigation");
    expect(within(nav).getByRole("button", { name: "Esci" })).toBeInTheDocument();
  });
});

describe("home: stato vuoto della chat", () => {
  const title = "Che variazione segniamo?";
  const message = { id: uuid(9), role: "user", text: "Il campo 2 è occupato", widgets: [], createdAt: "2026-01-01T10:00:00.000Z" };
  const handler = (history: unknown[], extra?: Handler): Handler => (url, init) => {
    const custom = extra?.(url, init);
    if (custom !== undefined) return custom;
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/chat/history")) return { messages: history, nextBefore: null };
    if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState: "active", changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: "2027-01-12T10:00:00.000Z", endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: null }, daysRemaining: null };
    if (url.includes("/api/gestore/checks")) return { checks: [] };
    return undefined;
  };

  test("chat vuota: occhiello, titolo e sottotitolo; niente «Il tuo segretario digitale»", async () => {
    stubFetch(handler([]));
    renderApp(<GestoreHome />);
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getByText("AL CALENDARIO PENSO IO")).toBeInTheDocument();
    expect(screen.getByText("Dimmi cosa è occupato, chiuso o disponibile. Ti chiedo conferma e aggiorno il calendario.")).toBeInTheDocument();
    expect(screen.queryByText("Il tuo segretario digitale")).toBeNull();
  });

  test("mentre la cronologia si carica la scheda della prova aspetta; c'è solo l'h1 nascosto", async () => {
    const fetchMock = stubFetch(
      handler([], (url) => {
        if (url.includes("/api/chat/history")) return new Promise<Response>(() => {});
        if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState: "trial", changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: "2027-01-12T10:00:00.000Z", endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: null }, daysRemaining: 24 };
        return undefined;
      }),
    );
    renderApp(<GestoreHome />);
    await waitFor(() => expect(calls(fetchMock, "/api/gestore/service-state").length).toBeGreaterThan(0));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText(/giorni rimanenti/)).toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([`Chat con ${testConfig().brand.agentName}`]);
  });

  test("sparisce appena il gestore invia un messaggio", async () => {
    stubFetch(handler([], (url, init) => (url.includes("/api/chat/messages") && init?.method === "POST" ? new Promise<Response>(() => {}) : undefined)));
    renderApp(<GestoreHome />);
    await screen.findByRole("heading", { name: title });
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "Campo 2 occupato" } });
    fireEvent.submit(box.closest("form")!);
    await waitFor(() => expect(screen.queryByRole("heading", { name: title })).toBeNull());
  });

  test("con messaggi in cronologia non c'è e resta l'h1 nascosto", async () => {
    stubFetch(handler([message]));
    renderApp(<GestoreHome />);
    expect(await screen.findByText("Il campo 2 è occupato")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([`Chat con ${testConfig().brand.agentName}`]);
  });

  test("a chat vuota c'è un solo h1, il titolo dello stato vuoto", async () => {
    stubFetch(handler([]));
    renderApp(<GestoreHome />);
    await screen.findByRole("heading", { name: title });
    const h1 = screen.getAllByRole("heading", { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0]).toHaveTextContent(title);
  });
});

describe("guardia di ruolo", () => {
  test("un giocatore che apre una route del gestore va alla propria home", async () => {
    stubFetch((url) => (url.includes("/api/me") ? me("player") : undefined));
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <MemoryRouter initialEntries={["/gestore/calendario"]}>
            <Routes>
              <Route element={<RequireAccess access="gestore" />}>
                <Route path="/gestore/calendario" element={<p>area gestore</p>} />
              </Route>
              <Route path="/prenota" element={<p>area giocatore</p>} />
            </Routes>
          </MemoryRouter>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("area giocatore")).toBeInTheDocument();
    expect(screen.queryByText("area gestore")).not.toBeInTheDocument();
  });
});

describe("notifiche: pagina e campanella", () => {
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0 };
  const feed = (checks: unknown[], bookings: unknown[]): Handler => (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/checks")) return { checks };
    if (url.includes("/api/gestore/bookings")) return { bookings };
    return undefined;
  };

  test("elenca verifiche e prenotazioni con i link al calendario", async () => {
    stubFetch(feed([check], [booking, { ...booking, id: uuid(8), status: "CANCELLED" }, { ...booking, id: uuid(9), origin: "manual" }, { ...booking, id: uuid(10), fieldName: "Campo 3", status: "CONFLICT" }]));
    renderApp(<GestoreNotifications />, { route: "/gestore/notifiche" });
    expect(await screen.findByText("Circolo · Campo 1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Circolo · Campo 1/ })).toHaveAttribute("href", `/gestore/calendario?verifica=${check.id}`);
    expect(screen.getByRole("link", { name: /Circolo · Campo 2/ })).toHaveAttribute("href", `/gestore/prenotazioni/${booking.id}`);
    expect(screen.getAllByRole("link", { name: /Circolo · Campo 2/ })).toHaveLength(1);
    expect(screen.getByRole("link", { name: /Circolo · Campo 3/ })).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(10)}`);
    expect(screen.getAllByText(/^\d{1,2} novembre · /).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Torna alla chat" })).toHaveAttribute("href", "/gestore");
  });

  const moveItem = (over: Record<string, unknown> = {}) => ({ id: uuid(40), bookingId: uuid(41), code: "CC-4", playerName: "Marco Rossi", structureId: uuid(2), structureName: "Circolo", fieldId: uuid(3), fieldName: "Campo 1", toFieldId: uuid(3), toFieldName: "Campo 1", fromStartAt: "2026-11-12T17:00:00.000Z", fromEndAt: "2026-11-12T18:30:00.000Z", toStartAt: "2026-11-12T19:00:00.000Z", toEndAt: "2026-11-12T20:30:00.000Z", priceCents: 6000, toPriceCents: 6000, note: null, expiresAt: "2026-11-14T12:00:00.000Z", ...over });
  const feedMoves = (moves: unknown[]): Handler => (url) => (url.includes("/api/gestore/move-requests") ? { moveRequests: moves, total: moves.length } : feed([], [])(url));

  test("«Richieste di spostamento» tra verifiche e prenotazioni: riga con orari vecchio → nuovo e link alla prenotazione", async () => {
    stubFetch((url) => (url.includes("/api/gestore/move-requests") ? { moveRequests: [moveItem(), moveItem({ id: uuid(42), bookingId: uuid(43), fieldName: "Campo 2", toFieldId: uuid(9), toFieldName: "Campo 4", toStartAt: "2026-11-13T19:00:00.000Z", toEndAt: "2026-11-13T20:30:00.000Z" })], total: 2 } : feed([check], [booking])(url)));
    renderApp(<GestoreNotifications />, { route: "/gestore/notifiche" });
    const section = await screen.findByRole("region", { name: "Richieste di spostamento" });
    const links = within(section).getAllByRole("link");
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(41)}`);
    // stesso giorno: la data a destra manca
    expect(links[0]!.textContent).toMatch(/Circolo · Campo 1/);
    expect(links[0]!.textContent).toMatch(/12 novembre · \d\d:\d\d–\d\d:\d\d → \d\d:\d\d–\d\d:\d\d$/);
    // giorno e campo diversi
    expect(links[1]!.textContent).toMatch(/12 novembre · \d\d:\d\d–\d\d:\d\d → 13 novembre · \d\d:\d\d–\d\d:\d\d · Campo 4$/);
    const order = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(order.indexOf("Richieste di spostamento")).toBeGreaterThan(order.indexOf("Verifiche disponibilità"));
    expect(order.indexOf("Richieste di spostamento")).toBeLessThan(order.indexOf("Prenotazioni effettuate"));
  });

  test("senza richieste la sezione non c'è", async () => {
    stubFetch(feedMoves([]));
    renderApp(<GestoreNotifications />, { route: "/gestore/notifiche" });
    expect(await screen.findByText("Nessuna verifica in attesa per questa struttura.")).toBeInTheDocument();
    expect(screen.queryByText("Richieste di spostamento")).toBeNull();
  });

  test("campanella: verifiche e richieste di spostamento si sommano", async () => {
    stubFetch((url) => (url.includes("/api/gestore/move-requests") ? { moveRequests: [moveItem()], total: 2 } : feed([check], [])(url)));
    renderApp(<Bell />);
    expect(await screen.findByTestId("bell-count")).toHaveTextContent("3");
    expect(screen.getByRole("link", { name: "Notifiche, 1 verifica e 2 richieste di spostamento in attesa" })).toBeInTheDocument();
  });

  test("campanella: solo richieste di spostamento", async () => {
    stubFetch((url) => (url.includes("/api/gestore/move-requests") ? { moveRequests: [moveItem()], total: 1 } : feed([], [])(url)));
    renderApp(<Bell />);
    expect(await screen.findByRole("link", { name: "Notifiche, 1 richiesta di spostamento in attesa" })).toBeInTheDocument();
  });

  test("una prenotazione già finita non compare tra le «Prenotazioni effettuate»", async () => {
    stubFetch(feed([], [booking, { ...booking, id: uuid(11), fieldName: "Campo 5", startAt: "2026-11-10T17:00:00.000Z", endAt: "2026-11-10T18:30:00.000Z" }]));
    renderApp(<GestoreNotifications />, { route: "/gestore/notifiche" });
    expect(await screen.findByRole("link", { name: /Circolo · Campo 2/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Circolo · Campo 5/ })).toBeNull();
  });

  test("senza verifiche né prenotazioni mostra i due stati vuoti", async () => {
    stubFetch(feed([], []));
    renderApp(<GestoreNotifications />, { route: "/gestore/notifiche" });
    expect(await screen.findByText("Nessuna verifica in attesa per questa struttura.")).toBeInTheDocument();
    expect(screen.getByText(/Nessuna nuova prenotazione/)).toBeInTheDocument();
  });

  test("campanella: il numero delle verifiche in attesa, link alle notifiche", async () => {
    stubFetch(feed([check], []));
    renderApp(<Bell />);
    expect(await screen.findByTestId("bell-count")).toHaveTextContent("1");
    expect(screen.queryByTestId("bell-dot")).toBeNull();
    expect(screen.getByRole("link", { name: "Notifiche, 1 verifica in attesa" })).toHaveAttribute("href", "/gestore/notifiche");
  });

  test("campanella: nessun numero senza verifiche, né se la richiesta fallisce", async () => {
    const f = stubFetch(feed([], []));
    const { unmount } = renderApp(<Bell />);
    await waitFor(() => expect(calls(f, "/api/gestore/checks")).toHaveLength(1));
    expect(screen.getByRole("link", { name: "Notifiche" })).toBeInTheDocument();
    expect(screen.queryByTestId("bell-count")).toBeNull();
    unmount();
    const g = stubFetch(() => undefined);
    renderApp(<Bell />);
    await waitFor(() => expect(calls(g, "/api/gestore/checks")).toHaveLength(1));
    expect(screen.queryByTestId("bell-count")).toBeNull();
  });

  test.each([
    [0, null, "Notifiche"],
    [1, "1", "Notifiche, 1 verifica in attesa"],
    [12, "12", "Notifiche, 12 verifiche in attesa"],
    [99, "99", "Notifiche, 99 verifiche in attesa"],
    [100, "99+", "Notifiche, 100 verifiche in attesa"],
    [120, "99+", "Notifiche, 120 verifiche in attesa"],
  ])("campanella con total %i: numero %s, nome «%s»", async (total, text, name) => {
    // l'elenco resta a 100: il numero è `total`
    stubFetch((url) => (url.includes("/api/gestore/checks") ? { checks: total ? [check] : [], total } : undefined));
    renderApp(<Bell />);
    const link = await screen.findByRole("link", { name });
    if (text === null) expect(screen.queryByTestId("bell-count")).toBeNull();
    else expect(screen.getByTestId("bell-count")).toHaveTextContent(text);
    // il numero è decorativo: il nome accessibile è quello del link
    if (text !== null) expect(screen.getByTestId("bell-count")).toHaveAttribute("aria-hidden", "true");
    expect(link).toHaveAttribute("href", "/gestore/notifiche");
  });

  test("campanella con un server vecchio (senza total): il numero è la lunghezza dell'elenco", async () => {
    stubFetch((url) => (url.includes("/api/gestore/checks") ? { checks: [check, { ...check, id: uuid(6) }] } : undefined));
    renderApp(<Bell />);
    expect(await screen.findByTestId("bell-count")).toHaveTextContent("2");
    expect(screen.getByRole("link", { name: "Notifiche, 2 verifiche in attesa" })).toBeInTheDocument();
  });
});

describe("campi della struttura", () => {
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: false };
  const field = { id: uuid(3), structureId: uuid(2), name: "Campo 1", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 6000, status: "active", photoUrl: null, preferred: false };

  test("la matita «Modifica campo» sostituisce il pulsante di testo e apre il dialog", async () => {
    stubFetch((url) => (url.includes("/api/me") ? me("gestore") : url.includes("/api/gestore/structure") ? { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } } : url.includes("/api/gestore/checks") ? { checks: [] } : undefined));
    renderApp(<GestoreFields />, { route: "/gestore/account/campi" });
    const pencil = await screen.findByRole("button", { name: "Modifica campo" });
    expect(pencil).toHaveTextContent("");
    expect(pencil.querySelector("svg.lucide-pencil")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button", { name: "Modifica" })).toBeNull();
    fireEvent.click(pencil);
    expect(await screen.findByRole("heading", { name: "Modifica campo" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("Campo 1")).toBeInTheDocument();
  });


  const fieldsApi = (opts: { fields?: unknown[]; uploadStatus?: number } = {}) =>
    stubFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.includes("/api/me")) return me("gestore");
      if (url.includes("/api/gestore/checks")) return { checks: [] };
      if (url.includes("/api/gestore/structure")) return { structure, fields: opts.fields ?? [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
      if (url.includes("/photo")) {
        if (method === "PUT" && opts.uploadStatus && opts.uploadStatus >= 400) return new Response(JSON.stringify({ error: "invalid_photo" }), { status: opts.uploadStatus });
        return { field: { ...field, id: uuid(9), photoUrl: method === "DELETE" ? null : "/api/fields/x/photo?v=1" } };
      }
      if (method === "POST" && url.includes("/api/gestore/fields")) return { field: { ...field, id: uuid(9), name: "Nuovo", preferred: true } };
      if (method === "PUT" && url.includes("/api/gestore/fields/")) return { field };
      return undefined;
    });
  const methodOf = (call: unknown[]) => (call[1] as RequestInit | undefined)?.method;
  const stubBlobUrls = () => {
    URL.createObjectURL = vi.fn(() => "blob:anteprima");
    URL.revokeObjectURL = vi.fn();
  };
  const photoFile = (type = "image/png", size = 10) => new File([new Uint8Array(size)], "campo", { type });
  const openNew = async () => {
    const add = await screen.findByRole("button", { name: "+ Aggiungi campo" });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
  };
  const fillNew = async () => {
    await openNew();
    fireEvent.change(await screen.findByLabelText("Nome del campo"), { target: { value: "Nuovo" } });
    fireEvent.change(screen.getByLabelText("Prezzo per 90 minuti (€)"), { target: { value: "60" } });
  };

  test("la riga mostra il visual del formato, la foto se c'è e il segno del preferito", async () => {
    fieldsApi({ fields: [{ ...field, preferred: true }, { ...field, id: uuid(4), name: "Campo 2", footballType: 7, photoUrl: "/api/fields/b/photo?v=1" }] });
    const { container } = renderApp(<GestoreFields />, { route: "/gestore/account/campi" });
    expect(await screen.findByText("5 vs 5")).toBeInTheDocument();
    expect(screen.queryByText("7 vs 7")).toBeNull();
    expect(screen.getAllByRole("img", { name: "Campo preferito" })).toHaveLength(1);
    expect(container.querySelector("img[src$='/api/fields/b/photo?v=1']")).not.toBeNull();
  });

  test("«Aggiungi campo»: titolo, «Annulla», foto: tipo e peso controllati, anteprima dal file", async () => {
    fieldsApi();
    stubBlobUrls();
    const { container } = renderApp(<GestoreFields />, { route: "/gestore/account/campi" });
    await openNew();
    expect(await screen.findByRole("heading", { name: "Aggiungi campo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Annulla" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salva campo" })).toBeInTheDocument();
    expect(screen.getByText("JPG, PNG o WebP · massimo 5 MB")).toBeInTheDocument();
    const input = screen.getByLabelText("Foto del campo");

    fireEvent.change(input, { target: { files: [photoFile("image/gif")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Formato non supportato. Usa JPG, PNG o WebP.");
    fireEvent.change(input, { target: { files: [photoFile("image/png", 5 * 1024 * 1024 + 1)] } });
    expect(screen.getByRole("alert")).toHaveTextContent("La foto supera i 5 MB.");
    expect(container.querySelector("dialog img")).toBeNull();

    fireEvent.change(input, { target: { files: [photoFile()] } });
    expect(container.querySelector("dialog img")).toHaveAttribute("src", "blob:anteprima");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Sostituisci foto" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rimuovi foto" }));
    expect(container.querySelector("dialog img")).toBeNull();
    expect(screen.getByRole("button", { name: "Carica foto" })).toBeInTheDocument();
  });

  test("il segnaposto dell'anteprima segue «Giocatori per squadra»", async () => {
    fieldsApi();
    renderApp(<GestoreFields />, { route: "/gestore/account/campi" });
    await openNew();
    const dialog = await screen.findByRole("dialog", { hidden: true });
    expect(within(dialog).getByText("5 vs 5")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Giocatori per squadra"), { target: { value: "8" } });
    expect(within(dialog).getByText("8 vs 8")).toBeInTheDocument();
    expect(screen.getByText("Campo preferito per il calcio a 8")).toBeInTheDocument();
  });

  test("salva: prima crea il campo (con «preferred»), poi carica la foto", async () => {
    const f = fieldsApi();
    stubBlobUrls();
    renderApp(<GestoreFields />, { route: "/gestore/account/campi" });
    await fillNew();
    fireEvent.click(screen.getByLabelText(/Campo preferito per il calcio a 5/));
    fireEvent.change(screen.getByLabelText("Foto del campo"), { target: { files: [photoFile()] } });
    fireEvent.click(screen.getByRole("button", { name: "Salva campo" }));
    await waitFor(() => expect(calls(f, "/photo")).toHaveLength(1));
    const post = f.mock.calls.find((c) => methodOf(c) === "POST")!;
    expect(bodyOf(post)).toMatchObject({ name: "Nuovo", price90Cents: 6000, preferred: true });
    expect(String(calls(f, "/photo")[0]![0])).toContain(`/api/gestore/fields/${uuid(9)}/photo`);
    expect((calls(f, "/photo")[0]![1] as RequestInit).body).toBeInstanceOf(FormData);
    expect(f.mock.calls.indexOf(post)).toBeLessThan(f.mock.calls.indexOf(calls(f, "/photo")[0]!));
  });

  test("upload fallito dopo la creazione: passa in modifica e il nuovo salvataggio non ricrea il campo", async () => {
    const f = fieldsApi({ uploadStatus: 400 });
    stubBlobUrls();
    renderApp(<GestoreFields />, { route: "/gestore/account/campi" });
    await fillNew();
    fireEvent.change(screen.getByLabelText("Foto del campo"), { target: { files: [photoFile()] } });
    fireEvent.click(screen.getByRole("button", { name: "Salva campo" }));
    expect(await screen.findByText("Formato non supportato. Usa JPG, PNG o WebP.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Modifica campo" })).toBeInTheDocument();
    const posts = () => f.mock.calls.filter((c) => methodOf(c) === "POST");
    expect(posts()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Salva campo" }));
    await waitFor(() => expect(calls(f, "/photo")).toHaveLength(2));
    expect(posts()).toHaveLength(1);
    expect(f.mock.calls.some((c) => String(c[0]).endsWith(`/api/gestore/fields/${uuid(9)}`) && methodOf(c) === "PUT")).toBe(true);
  });

  test("«Rimuovi foto» su un campo con foto: segnaposto e DELETE al salvataggio", async () => {
    const withPhoto = { ...field, photoUrl: "/api/fields/a/photo?v=1" };
    const f = fieldsApi({ fields: [withPhoto] });
    const { container } = renderApp(<GestoreFields />, { route: "/gestore/account/campi" });
    fireEvent.click(await screen.findByRole("button", { name: "Modifica campo" }));
    expect(container.querySelector("dialog img")).toHaveAttribute("src", expect.stringContaining("/api/fields/a/photo?v=1"));
    fireEvent.click(screen.getByRole("button", { name: "Rimuovi foto" }));
    expect(container.querySelector("dialog img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Salva campo" }));
    await waitFor(() => expect(f.mock.calls.some((c) => String(c[0]).includes("/photo") && methodOf(c) === "DELETE")).toBe(true));
  });
});


describe("segnalazione di variazione: «Altro» con motivo obbligatorio (Trello #79)", () => {
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [], timeline: [] };
  const route = `/gestore/prenotazioni/${booking.id}/variazione/annulla`;
  const handler = (b: unknown = booking, post?: Response): Handler => (url, init) => {
    if (url.includes("/api/me")) return me("gestore");
    if (init?.method === "POST" && url.includes("/conflict")) return post ?? { status: "applied", conflictId: uuid(9) };
    if (url.includes(`/api/gestore/bookings/${booking.id}`)) return { booking: b };
    return undefined;
  };

  test("nessuna scelta di partenza, ordine «Chiusura», «Prenotazione esterna», «Altro»; invio disabilitato finché non si sceglie", async () => {
    stubFetch(handler());
    renderApp(<GestoreConflictForm />, { route, path: "/gestore/prenotazioni/:id/variazione/annulla" });
    const radios = await screen.findAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["Chiusura", "Prenotazione esterna", "Altro"]);
    for (const r of radios) expect(r).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("La prenotazione viene annullata e il giocatore riceve il motivo. L'orario resta bloccato in calendario.")).toBeInTheDocument();
    expect(screen.getByText("Dettagli")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Annulla la prenotazione" })).toBeDisabled());
    fireEvent.click(screen.getByRole("radio", { name: "Prenotazione esterna" }));
    expect(screen.getByRole("button", { name: "Annulla la prenotazione" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Invia segnalazione" })).toBeNull();
  });

  test("«Altro»: il campo diventa «Motivo», senza testo (o sotto i 3 caratteri) l'errore è inline e nulla parte", async () => {
    const f = stubFetch(handler());
    renderApp(<GestoreConflictForm />, { route, path: "/gestore/prenotazioni/:id/variazione/annulla" });
    fireEvent.click(await screen.findByRole("radio", { name: "Altro" }));
    expect(screen.getByText("Motivo")).toBeInTheDocument();
    expect(screen.queryByText("Dettagli")).toBeNull();
    const send = screen.getByRole("button", { name: "Annulla la prenotazione" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    expect(await screen.findByText("Scrivi il motivo: lo leggerà il giocatore.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "ab" } });
    fireEvent.click(send);
    expect(screen.getByText("Scrivi il motivo: lo leggerà il giocatore.")).toBeInTheDocument();
    expect(calls(f, "/conflict")).toHaveLength(0);

    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: " Campo allagato " } });
    expect(screen.queryByText("Scrivi il motivo: lo leggerà il giocatore.")).toBeNull();
    fireEvent.click(send);
    await waitFor(() => expect(calls(f, "/conflict")).toHaveLength(1));
    expect(bodyOf(calls(f, "/conflict")[0]!)).toEqual({ reason: "other", details: "Campo allagato" });
  });

  test("«Chiusura»: il dettaglio resta facoltativo", async () => {
    const f = stubFetch(handler());
    renderApp(<GestoreConflictForm />, { route, path: "/gestore/prenotazioni/:id/variazione/annulla" });
    fireEvent.click(await screen.findByRole("radio", { name: "Chiusura" }));
    const send = screen.getByRole("button", { name: "Annulla la prenotazione" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(calls(f, "/conflict")).toHaveLength(1));
    expect(bodyOf(calls(f, "/conflict")[0]!)).toEqual({ reason: "closure" });
  });

  test("«Altro»: placeholder «Spiega cosa è successo»; 422 details_required dal server mostra l'errore inline finché il testo cambia", async () => {
    const f = stubFetch(handler(booking, new Response(JSON.stringify({ error: "details_required" }), { status: 422 })));
    renderApp(<GestoreConflictForm />, { route, path: "/gestore/prenotazioni/:id/variazione/annulla" });
    fireEvent.click(await screen.findByRole("radio", { name: "Altro" }));
    expect(screen.getByPlaceholderText("Spiega cosa è successo")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Altro motivo" } });
    const send = screen.getByRole("button", { name: "Annulla la prenotazione" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(calls(f, "/conflict")).toHaveLength(1));
    expect(await screen.findByText("Scrivi il motivo: lo leggerà il giocatore.")).toBeInTheDocument();
    expect(screen.queryByText("Qualcosa non ha funzionato. Riprova.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Torneo aziendale" } });
    expect(screen.queryByText("Scrivi il motivo: lo leggerà il giocatore.")).toBeNull();
  });

  test("problema segnalato: la cronologia dice «Problema segnalato · <motivo>», senza motivo solo «Problema segnalato»", async () => {
    const reported = (cf: { reasonCode: string | null; details: string | null }) => ({
      ...booking,
      status: "CONFLICT_REPORTED",
      conflicts: [{ id: uuid(9), status: "open", reason: cf.reasonCode, reportedAt: "2026-11-10T10:00:00.000Z", ...cf }],
      timeline: [{ type: "booking.conflict.reported", at: "2026-11-10T10:00:00.000Z" }],
    });
    for (const [cf, line] of [
      [{ reasonCode: "other", details: "Campo allagato" }, "Problema segnalato · Campo allagato"],
      [{ reasonCode: "already_busy", details: null }, "Problema segnalato · Prenotazione esterna"],
      [{ reasonCode: null, details: null }, "Problema segnalato"],
      [{ reasonCode: "other", details: null }, "Problema segnalato"],
    ] as const) {
      stubFetch(handler(reported(cf)));
      const { unmount } = renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
      expect(await screen.findByRole("heading", { name: "Problema segnalato" })).toBeInTheDocument();
      expect(screen.getAllByText(line)).toHaveLength(line === "Problema segnalato" ? 2 : 1); // senza motivo coincide con il titolo
      expect(screen.queryByText("Segnalazione da verificare")).toBeNull();
      unmount();
    }
  });

  test("annullata dalla struttura: la cronologia mostra «Problema segnalato · <motivo>»", async () => {
    stubFetch(handler({ ...booking, status: "CANCELLED", cancellation: { by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo allagato", fromClosure: false } }, timeline: [{ type: "booking.conflict.reported", at: "2026-11-10T10:00:00.000Z" }] }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByText("Problema segnalato · Campo allagato")).toBeInTheDocument();
  });

  test("prenotazione annullata: titolo «Prenotazione annullata» e riga del motivo", async () => {
    const cancelled = (cancellation: unknown) => ({ ...booking, status: "CANCELLED", cancellation });
    for (const [c, line] of [
      [{ by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo allagato", fromClosure: false } }, "Annullata dopo la tua segnalazione: Campo allagato"],
      [{ by: "system", reason: "conflict", structureReason: { code: "already_busy", details: null, fromClosure: false } }, "Annullata dopo la tua segnalazione: Prenotazione esterna"],
      [{ by: "system", reason: "conflict", structureReason: { code: "closure", details: null, fromClosure: false } }, "Annullata dopo la tua segnalazione: Chiusura"],
      [{ by: "player", reason: "replaced", structureReason: { code: "closure", details: null, fromClosure: true } }, "Sostituita con un'altra struttura"],
      [{ by: "player", reason: "player", structureReason: null }, "Annullata dal giocatore"],
    ] as const) {
      stubFetch(handler(cancelled(c)));
      const { unmount } = renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
      expect(await screen.findByRole("heading", { name: "Prenotazione annullata" })).toBeInTheDocument();
      expect(screen.getByText(line)).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Segnala variazione" })).toBeNull();
      unmount();
    }
  });
});

describe("avviso sulla prenotazione (Trello #79 S2)", () => {
  const methodOf = (call: unknown[]) => (call[1] as RequestInit | undefined)?.method;
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [] as unknown[], timeline: [] };
  const handler = (b: unknown = booking): Handler => (url, init) => {
    if (url.includes("/api/me")) return me("gestore");
    if (init?.method === "POST" && url.includes("/notes")) return { status: "applied", noteId: uuid(9) };
    if (init?.method === "DELETE" && url.includes("/notes/")) return { status: "applied" };
    if (url.includes(`/api/gestore/bookings/${booking.id}`)) return { booking: b };
    return undefined;
  };

  test("selettore «Che cosa è cambiato?»: due azioni secondary verso avviso e annullamento", async () => {
    stubFetch(handler());
    renderApp(<GestoreVariationChoice />, { route: `/gestore/prenotazioni/${booking.id}/variazione`, path: "/gestore/prenotazioni/:id/variazione" });
    expect(await screen.findByRole("heading", { name: "Che cosa è cambiato?" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Avvisa il giocatore" })).toHaveAttribute("href", `/gestore/prenotazioni/${booking.id}/variazione/avviso`);
    expect(screen.getByRole("link", { name: "Annulla la prenotazione" })).toHaveAttribute("href", `/gestore/prenotazioni/${booking.id}/variazione/annulla`);
    expect(screen.getAllByRole("link").filter((l) => l.getAttribute("href")?.includes("/variazione/"))).toHaveLength(2);
  });

  test("modulo avviso: invio disabilitato sotto i 3 caratteri, poi POST con il testo e toast", async () => {
    const f = stubFetch(handler());
    renderApp(<GestoreNoteForm />, { route: `/gestore/prenotazioni/${booking.id}/variazione/avviso`, path: "/gestore/prenotazioni/:id/variazione/avviso" });
    expect(await screen.findByRole("heading", { name: "Avvisa il giocatore" })).toBeInTheDocument();
    expect(screen.getByText("La prenotazione resta valida. Il giocatore riceve il messaggio.")).toBeInTheDocument();
    const area = screen.getByLabelText("Messaggio");
    expect(area).toHaveAttribute("maxlength", "300");
    expect(screen.getByPlaceholderText("Le docce oggi non funzionano, il campo è regolarmente disponibile.")).toBeInTheDocument();
    const send = screen.getByRole("button", { name: "Invia avviso" });
    expect(send).toBeDisabled();
    fireEvent.change(area, { target: { value: "ab" } });
    expect(send).toBeDisabled();
    fireEvent.change(area, { target: { value: " Docce guaste " } });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(calls(f, "/notes")).toHaveLength(1));
    expect(bodyOf(calls(f, "/notes")[0]!)).toEqual({ text: "Docce guaste" });
    expect(await screen.findByText("Avviso inviato.")).toBeInTheDocument();
  });

  test("dettaglio di una prenotazione già finita: niente «Segnala variazione»", async () => {
    stubFetch(handler({ ...booking, startAt: "2026-11-10T17:00:00.000Z", endAt: "2026-11-10T18:30:00.000Z" }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByText("Marco Rossi")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Segnala variazione" })).toBeNull();
  });

  test("dettaglio di una partita in corso (iniziata, non finita): «Segnala variazione» c'è ancora", async () => {
    stubFetch(handler({ ...booking, startAt: "2026-11-11T11:30:00.000Z", endAt: "2026-11-11T13:00:00.000Z" }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
  });

  test("dettaglio di una prenotazione già finita con avvisi: niente «Rimuovi»", async () => {
    const notes = [{ id: uuid(9), text: "Le docce non funzionano", createdAt: "2026-11-10T10:00:00.000Z" }];
    stubFetch(handler({ ...booking, notes, startAt: "2026-11-10T17:00:00.000Z", endAt: "2026-11-10T18:30:00.000Z" }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByText("Le docce non funzionano")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rimuovi" })).toBeNull();
  });

  test("dettaglio BOOKED: sezione «Avvisi inviati» con «Rimuovi»; senza avvisi la sezione non c'è", async () => {
    const notes = [{ id: uuid(9), text: "Le docce non funzionano", createdAt: "2026-11-10T10:00:00.000Z" }];
    const f = stubFetch(handler({ ...booking, notes }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByText("Avvisi inviati")).toBeInTheDocument();
    expect(screen.getByText("Le docce non funzionano")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rimuovi" }));
    await waitFor(() => expect(f.mock.calls.some((c) => String(c[0]).includes(`/notes/${uuid(9)}`) && methodOf(c) === "DELETE")).toBe(true));
  });

  test("dettaglio senza avvisi: nessuna sezione", async () => {
    stubFetch(handler());
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
    expect(screen.queryByText("Avvisi inviati")).toBeNull();
  });
  test("409 booking_not_active: toast dedicato; il nuovo invio riusa la stessa chiave e finisce con «Avviso inviato.», nessun falso errore", async () => {
    let n = 0;
    const keys: string[] = [];
    const f = stubFetch((url, init) => {
      if (init?.method === "POST" && url.includes("/notes")) {
        keys.push(String((init.headers as Record<string, string>)["Idempotency-Key"]));
        return ++n === 1 ? new Response(JSON.stringify({ error: "booking_not_active" }), { status: 409 }) : { status: "applied", noteId: uuid(9) };
      }
      return handler()(url, init);
    });
    renderApp(<GestoreNoteForm />, { route: `/gestore/prenotazioni/${booking.id}/variazione/avviso`, path: "/gestore/prenotazioni/:id/variazione/avviso" });
    fireEvent.change(await screen.findByLabelText("Messaggio"), { target: { value: "Docce guaste" } });
    const send = screen.getByRole("button", { name: "Invia avviso" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    expect(await screen.findByText("Questa prenotazione non è più attiva.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Invia avviso" }));
    await waitFor(() => expect(calls(f, "/notes")).toHaveLength(2));
    expect(keys[0]).toBe(keys[1]);
    expect(await screen.findByText("Avviso inviato.")).toBeInTheDocument();
  });

  test("avvisi visibili in ogni stato, «Rimuovi» solo con prenotazione BOOKED", async () => {
    const notes = [{ id: uuid(9), text: "Le docce non funzionano", createdAt: "2026-11-10T10:00:00.000Z" }];
    for (const status of ["CONFLICT_REPORTED", "CANCELLED"]) {
      stubFetch(handler({ ...booking, status, notes }));
      const { unmount } = renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
      expect(await screen.findByText("Avvisi inviati")).toBeInTheDocument();
      expect(screen.getByText("Le docce non funzionano")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Rimuovi" })).toBeNull();
      unmount();
    }
  });
});

describe("richiesta di spostamento del giocatore (Trello #79/#80 S6a)", () => {
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 1000, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [] as unknown[], timeline: [] };
  const request = { id: uuid(20), requestedBy: "player", status: "pending", toStartAt: "2026-11-11T19:00:00.000Z", toEndAt: "2026-11-11T20:30:00.000Z", toFieldId: uuid(3), toFieldName: "Campo 2", toPriceCents: 1000, note: null as string | null };
  const handler = (b: unknown, answer?: (init?: RequestInit) => unknown): Handler => (url, init) => {
    if (url.includes("/api/me")) return me("gestore");
    if (init?.method === "POST" && url.includes("/move-requests/")) return answer ? answer(init) : { status: "accepted" };
    if (url.includes(`/api/gestore/bookings/${booking.id}`)) return { booking: b };
    return undefined;
  };
  const show = () => renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: { ...testConfig(), features: { ...testConfig().features, moveRequests: true } } });

  test("banner «Il giocatore chiede di spostare a …» con «Accetta lo spostamento» e «Rifiuta»", async () => {
    stubFetch(handler({ ...booking, moveRequest: request }));
    show();
    expect(await screen.findByText(/^Il giocatore chiede di spostare a .+\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accetta lo spostamento" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rifiuta" })).toBeInTheDocument();
    expect(screen.queryByText(/Prezzo:/)).toBeNull();
  });

  test("flag spento: nessun banner né azioni", async () => {
    stubFetch(handler({ ...booking, moveRequest: request }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: { ...testConfig(), features: { ...testConfig().features, moveRequests: false } } });
    expect(await screen.findByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accetta lo spostamento" })).toBeNull();
  });

  test("senza richiesta: nessun banner", async () => {
    stubFetch(handler({ ...booking, moveRequest: null }));
    show();
    expect(await screen.findByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accetta lo spostamento" })).toBeNull();
  });

  test("messaggio del giocatore nel banner; la riga «Nuovo prezzo» solo se il prezzo cambia", async () => {
    stubFetch(handler({ ...booking, moveRequest: { ...request, toPriceCents: 1500, note: "Posso un'ora dopo?" } }));
    const { unmount } = show();
    const banner = await screen.findByText(/^Il giocatore chiede di spostare a /);
    expect(banner.textContent).toContain("Messaggio: Posso un'ora dopo?");
    expect(banner.textContent).toContain("Nuovo prezzo: € 15");
    unmount();
    stubFetch(handler({ ...booking, moveRequest: { ...request, note: "Posso un'ora dopo?" } }));
    show();
    expect((await screen.findByText(/^Il giocatore chiede di spostare a /)).textContent).not.toContain("Nuovo prezzo");
  });

  test("altro campo: il banner aggiunge « · <campo>»; stesso campo, niente", async () => {
    stubFetch(handler({ ...booking, moveRequest: { ...request, toFieldId: uuid(4), toFieldName: "Campo 4" } }));
    const { unmount } = show();
    expect((await screen.findByText(/^Il giocatore chiede di spostare a /)).textContent).toMatch(/\d\d:\d\d–\d\d:\d\d · Campo 4\./);
    unmount();
    stubFetch(handler({ ...booking, moveRequest: request }));
    show();
    expect((await screen.findByText(/^Il giocatore chiede di spostare a /)).textContent).not.toContain("Campo");
  });

  test("badge «Spostamento richiesto» per la richiesta del giocatore, «Spostamento proposto» per quella del gestore, nessuno senza richiesta", async () => {
    stubFetch(handler({ ...booking, moveRequest: request }));
    const a = show();
    expect(await screen.findByText("Spostamento richiesto")).toBeInTheDocument();
    a.unmount();
    stubFetch(handler({ ...booking, moveRequest: { ...request, requestedBy: "gestore", oldSlot: { outcome: "open", note: null } } }));
    const b = show();
    expect(await screen.findByText("Spostamento proposto")).toBeInTheDocument();
    expect(screen.queryByText("Spostamento richiesto")).toBeNull();
    b.unmount();
    stubFetch(handler({ ...booking, moveRequest: null }));
    show();
    await screen.findByRole("link", { name: "Segnala variazione" });
    expect(screen.queryByText(/^Spostamento (richiesto|proposto)$/)).toBeNull();
  });

  test("«Accetta lo spostamento»: POST answer accept con la chiave e toast", async () => {
    const f = stubFetch(handler({ ...booking, moveRequest: request }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Accetta lo spostamento" }));
    await waitFor(() => expect(calls(f, `/api/move-requests/${request.id}/answer`)).toHaveLength(1));
    const call = calls(f, `/api/move-requests/${request.id}/answer`)[0]!;
    expect(bodyOf(call)).toEqual({ answer: "accept" });
    expect((call[1] as RequestInit).headers).toMatchObject({ "Idempotency-Key": expect.any(String) });
    expect(await screen.findByText("Spostamento accettato.")).toBeInTheDocument();
  });

  test("«Rifiuta»: POST answer decline e toast", async () => {
    const f = stubFetch(handler({ ...booking, moveRequest: request }, () => ({ status: "declined" })));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Rifiuta" }));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "decline" });
    expect(await screen.findByText("Richiesta rifiutata.")).toBeInTheDocument();
  });

  test("accetta con l'orario non più libero: toast dedicato", async () => {
    stubFetch(handler({ ...booking, moveRequest: request }, () => new Response(JSON.stringify({ error: "not_available" }), { status: 409 })));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Accetta lo spostamento" }));
    expect(await screen.findByText("Quell'orario non è più libero.")).toBeInTheDocument();
  });
});

describe("calendario: il blocco di una richiesta di spostamento non si libera (Trello #79/#80 S6a)", () => {
  test("EventDetail con source move_hold: titolo «Spostamento in attesa», la nota con il codice, niente «Modifica evento» né «Gestisci disdetta»", async () => {
    const { GestoreEventDetail } = await import("./EventDetail");
    const field = { id: uuid(3), structureId: uuid(2), name: "Campo 2", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 8000, status: "active", photoUrl: null, preferred: false };
    const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", timezone: "Europe/Rome", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: 41, lng: 12, coordinatesVerified: true, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: true };
    const hold = { id: uuid(30), fieldId: uuid(3), startAt: "2026-11-11T19:00:00.000Z", endAt: "2026-11-11T20:30:00.000Z", kind: "busy", note: "Spostamento in attesa · #CC-1", source: "move_hold", bookingId: uuid(7), structureWide: false, wholeDay: false };
    stubFetch((url) => {
      if (url.includes("/api/me")) return me("gestore");
      if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
      if (url.includes("/api/gestore/calendar")) return { fieldId: uuid(3), structureId: uuid(2), timezone: "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots: [], externalEvents: [hold] };
      return undefined;
    });
    renderApp(<GestoreEventDetail />, { route: `/eventi/${hold.id}?campo=${uuid(3)}&giorno=2026-11-11`, path: "/eventi/:id" });
    expect(await screen.findByRole("heading", { name: "Spostamento in attesa" })).toBeInTheDocument();
    expect(screen.getByText("Spostamento in attesa · #CC-1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Modifica evento" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Gestisci disdetta" })).toBeNull();
    expect(screen.getByRole("link", { name: "Vai alla prenotazione" })).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(7)}`);
  });
});

describe("il gestore propone un altro orario (Trello #79/#80 S7)", () => {
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: false };
  const field = (n: number, over: Record<string, unknown> = {}) => ({ id: uuid(n), structureId: uuid(2), name: `Campo ${n}`, footballType: 5, environment: "outdoor", surface: null, price90Cents: 6000, status: "active", photoUrl: null, preferred: false, ...over });
  const FUTURE = new Date(Date.now() + 10 * 86_400_000);
  const startAt = new Date(FUTURE.getFullYear(), FUTURE.getMonth(), FUTURE.getDate(), 20, 0).toISOString();
  const endAt = new Date(new Date(startAt).getTime() + 90 * 60_000).toISOString();
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 3", startAt, endAt, priceCents: 6000, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [] as unknown[], moveRequest: null as unknown, timeline: [] };
  const mine = { id: uuid(20), requestedBy: "gestore", status: "pending", toStartAt: new Date(new Date(startAt).getTime() + 2 * 3600_000).toISOString(), toEndAt: new Date(new Date(startAt).getTime() + 3.5 * 3600_000).toISOString(), toFieldId: uuid(4), toFieldName: "Campo 4", toPriceCents: 7000, note: null };
  const config = (on = true) => ({ ...testConfig(), features: { ...testConfig().features, moveRequests: on } });
  const handler = (opts: { fields?: unknown[]; b?: unknown; post?: (init?: RequestInit) => unknown } = {}): Handler => (url, init) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/structure")) return { structure, fields: opts.fields ?? [field(3), field(4)], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    if (init?.method === "POST" && url.includes("/move-requests")) return opts.post ? opts.post(init) : { status: "requested", requestId: uuid(20) };
    if (url.includes(`/api/gestore/bookings/${booking.id}`)) return { booking: opts.b ?? booking };
    return undefined;
  };
  const route = `/gestore/prenotazioni/${booking.id}/variazione/sposta`;
  const showForm = (c = config()) => renderApp(<GestoreMoveForm />, { route, path: "/gestore/prenotazioni/:id/variazione/sposta", config: c });
  const setWhen = (day: string, time: string) => {
    fireEvent.change(screen.getByLabelText("Giorno"), { target: { value: day } });
    fireEvent.change(screen.getByLabelText("Ora"), { target: { value: time } });
  };
  const later = () => {
    const d = new Date(new Date(startAt).getTime() + 86_400_000);
    const p = (n: number) => String(n).padStart(2, "0");
    const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return { day, time: "18:30", iso: new Date(`${day}T18:30`).toISOString() };
  };

  /** Sceglie cosa succede all'orario attuale (nessuna scelta di partenza). */
  const pick = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
  const INFO_KEEP = "Se non scegli, dopo lo spostamento l'orario attuale torna «Da verificare». Con «Torna disponibile», AgenteProva potrà prenotare l'orario attuale subito dopo lo spostamento.";
  const INFO_CANCEL = "Se non scegli, dopo lo spostamento o l'annullamento l'orario attuale torna «Da verificare». Con «Torna disponibile», AgenteProva potrà prenotare l'orario attuale subito dopo lo spostamento o l'annullamento.";
  const NOTE_LABEL = "Nota sull'orario attuale";

  test("selettore con il flag acceso: tre azioni nell'ordine avviso, sposta, annulla", async () => {
    stubFetch(handler());
    renderApp(<GestoreVariationChoice />, { route: `/gestore/prenotazioni/${booking.id}/variazione`, path: "/gestore/prenotazioni/:id/variazione", config: config() });
    expect(await screen.findByRole("heading", { name: "Che cosa è cambiato?" })).toBeInTheDocument();
    const hrefs = screen.getAllByRole("link").map((l) => l.getAttribute("href")).filter((h) => h?.includes("/variazione/"));
    expect(hrefs).toEqual([`/gestore/prenotazioni/${booking.id}/variazione/avviso`, `/gestore/prenotazioni/${booking.id}/variazione/sposta`, `/gestore/prenotazioni/${booking.id}/variazione/annulla`]);
    expect(screen.getByRole("link", { name: "Proponi un altro orario" })).toBeInTheDocument();
  });

  test("selettore con il flag spento: nessuna voce «Proponi un altro orario»", async () => {
    stubFetch(handler());
    renderApp(<GestoreVariationChoice />, { route: `/gestore/prenotazioni/${booking.id}/variazione`, path: "/gestore/prenotazioni/:id/variazione", config: config(false) });
    expect(await screen.findByRole("link", { name: "Avvisa il giocatore" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Proponi un altro orario" })).toBeNull();
  });

  test("pagina: titolo, Giorno, Ora, Campo (solo campi attivi dello stesso formato), messaggio max 300, nota e «Invia richiesta»", async () => {
    stubFetch(handler({ fields: [field(3), field(4), field(5, { footballType: 7 }), field(6, { status: "disabled" })] }));
    showForm();
    expect(await screen.findByRole("heading", { name: "Proponi un altro orario" })).toBeInTheDocument();
    expect(screen.getByLabelText("Giorno")).toBeInTheDocument();
    expect(screen.getByLabelText("Ora")).toBeInTheDocument();
    expect(screen.getByLabelText("Messaggio per il giocatore")).toHaveAttribute("maxlength", "300");
    expect(screen.getByText("Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione viene annullata. Se non risponde, resta com'è.")).toBeInTheDocument();
    const group = await screen.findByRole("radiogroup", { name: "Campo" });
    expect(group.textContent).toContain("Campo 3");
    expect(group.textContent).toContain("Campo 4");
    expect(group.textContent).not.toContain("Campo 5");
    expect(group.textContent).not.toContain("Campo 6");
    expect(screen.getByRole("button", { name: "Invia richiesta" })).toBeDisabled();
  });

  test("un solo campo dello stesso formato: nessuna scelta del campo", async () => {
    const f = stubFetch(handler({ fields: [field(3), field(5, { footballType: 7 })] }));
    showForm();
    await screen.findByRole("heading", { name: "Proponi un altro orario" });
    await waitFor(() => expect(calls(f, "/api/gestore/structure").length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("radiogroup", { name: "Campo" })).toBeNull();
  });

  test("invio: POST con startAt, campo scelto e messaggio, chiave di idempotenza, toast", async () => {
    const f = stubFetch(handler());
    showForm();
    const w = later();
    await screen.findByRole("radiogroup", { name: "Campo" });
    setWhen(w.day, w.time);
    fireEvent.click(screen.getByRole("radio", { name: "Campo 4" }));
    pick("Occupato da terzi");
    fireEvent.change(screen.getByLabelText("Messaggio per il giocatore"), { target: { value: " Il campo serve alla scuola calcio " } });
    const send = screen.getByRole("button", { name: "Invia richiesta" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
    const call = postsTo(f, "/move-requests")[0]!;
    expect(String(call[0])).toContain(`/api/gestore/bookings/${booking.id}/move-requests`);
    expect(bodyOf(call)).toEqual({ startAt: w.iso, fieldId: uuid(4), note: "Il campo serve alla scuola calcio", onDecline: "cancel", oldSlot: { outcome: "busy" } });
    expect((call[1] as RequestInit).headers).toMatchObject({ "Idempotency-Key": expect.any(String) });
    expect(await screen.findByText("Richiesta inviata.")).toBeInTheDocument();
  });

  test("senza cambiare campo il corpo non porta fieldId", async () => {
    const f = stubFetch(handler());
    showForm();
    const w = later();
    await screen.findByRole("radiogroup", { name: "Campo" });
    setWhen(w.day, w.time);
    pick("Torna disponibile");
    const send = screen.getByRole("button", { name: "Invia richiesta" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
    expect(bodyOf(postsTo(f, "/move-requests")[0]!)).toEqual({ startAt: w.iso, onDecline: "cancel", oldSlot: { outcome: "open" } });
  });

  describe("orario attuale se il giocatore accetta (#103)", () => {
    const send = () => screen.getByRole("button", { name: "Invia richiesta" });
    const ready = async () => {
      const f = stubFetch(handler());
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      // questi test guardano la domanda di sempre (rifiuto: la prenotazione resta com'è)
      pick("La prenotazione resta com'è");
      return { f, w };
    };

    test("tre scelte sotto il campo e prima del messaggio, nessuna preselezionata, invio acceso (scelta facoltativa)", async () => {
      await ready();
      const group = screen.getByRole("radiogroup", { name: "Se il giocatore accetta, cosa succede all'orario attuale? (facoltativo)" });
      const radios = within(group).getAllByRole("radio");
      expect(radios.map((x) => x.textContent)).toEqual(["Occupato da terzi", "Chiuso", "Torna disponibile"]);
      for (const x of radios) expect(x).toHaveAttribute("aria-checked", "false");
      await waitFor(() => expect(send()).toBeEnabled());
      const fieldGroup = screen.getByRole("radiogroup", { name: "Campo" });
      const message = screen.getByLabelText("Messaggio per il giocatore");
      expect(fieldGroup.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(group.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByLabelText(NOTE_LABEL)).toBeNull();
    });

    test("prima di scegliere l'esito, con data e ora valide, «Ora» non mostra l'errore di data", async () => {
      await ready();
      expect(screen.queryByText("Scegli una data e un'ora future.")).toBeNull();
    });

    test("«Occupato da terzi»: nota facoltativa, nessun testo di aiuto; la nota va nel corpo", async () => {
      const { f, w } = await ready();
      pick("Occupato da terzi");
      expect(screen.getByLabelText(NOTE_LABEL)).toBeInTheDocument();
      expect(screen.queryByText("Può comparire come motivo ai giocatori che cercano questo orario.")).toBeNull();
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: " Torneo " } });
      fireEvent.click(send());
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      expect(bodyOf(postsTo(f, "/move-requests")[0]!)).toEqual({ startAt: w.iso, onDecline: "keep", oldSlot: { outcome: "busy", note: "Torneo" } });
    });

    test("«Chiuso»: nota obbligatoria con aiuto; senza nota «Scrivi una nota.» e nessuna richiesta; con la nota parte", async () => {
      const { f, w } = await ready();
      pick("Chiuso");
      expect(screen.getByLabelText("Motivo")).toHaveAttribute("aria-required", "true");
      expect(screen.getByText("Può comparire come motivo ai giocatori che cercano questo orario.")).toBeInTheDocument();
      expect(screen.queryByText("Scrivi un motivo.")).toBeNull();
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.click(send());
      expect(await screen.findByText("Scrivi un motivo.")).toBeInTheDocument();
      expect(postsTo(f, "/move-requests")).toHaveLength(0);
      fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Manutenzione" } });
      fireEvent.click(send());
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      expect(bodyOf(postsTo(f, "/move-requests")[0]!)).toEqual({ startAt: w.iso, onDecline: "keep", oldSlot: { outcome: "closed", note: "Manutenzione" } });
    });

    test("«Torna disponibile»: nota informativa, nessun campo nota, nessuna nota nel corpo anche se prima ne era scritta una", async () => {
      const { f, w } = await ready();
      pick("Chiuso");
      fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Manutenzione" } });
      pick("Torna disponibile");
      expect(screen.getByText(INFO_KEEP)).toBeInTheDocument();
      expect(screen.queryByLabelText(NOTE_LABEL)).toBeNull();
      expect(screen.queryByText("Può comparire come motivo ai giocatori che cercano questo orario.")).toBeNull();
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.click(send());
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      expect(bodyOf(postsTo(f, "/move-requests")[0]!)).toEqual({ startAt: w.iso, onDecline: "keep", oldSlot: { outcome: "open" } });
    });

    test("senza scelta sull'orario attuale il corpo non porta oldSlot", async () => {
      const f = stubFetch(handler());
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.click(send());
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      expect(bodyOf(postsTo(f, "/move-requests")[0]!)).toEqual({ startAt: w.iso, onDecline: "cancel" });
    });

    test("«Chiuso» toccato due volte: scelta tolta, campo «Motivo» sparito, nessun errore, corpo senza oldSlot", async () => {
      const f = stubFetch(handler());
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      pick("Chiuso");
      pick("Chiuso");
      expect(screen.getByRole("radio", { name: "Chiuso" })).toHaveAttribute("aria-checked", "false");
      expect(screen.queryByLabelText("Motivo")).toBeNull();
      expect(screen.queryByText("Scrivi un motivo.")).toBeNull();
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.click(send());
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      expect(bodyOf(postsTo(f, "/move-requests")[0]!)).toEqual({ startAt: w.iso, onDecline: "cancel" });
    });

    test("422 old_slot_note_required: lo stesso errore sulla nota", async () => {
      stubFetch(handler({ post: () => new Response(JSON.stringify({ error: "old_slot_note_required" }), { status: 422 }) }));
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      pick("Occupato da terzi");
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.click(send());
      // la nota non è obbligatoria con «Occupato da terzi»: l'errore compare solo per «Chiuso»
      pick("Chiuso");
      expect(await screen.findByText("Scrivi un motivo.")).toBeInTheDocument();
    });

    test("ogni cambio dell'esito cambia la chiave di idempotenza", async () => {
      const f = stubFetch(handler({ post: () => new Response(JSON.stringify({ error: "slot_not_free" }), { status: 409 }) }));
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      pick("Occupato da terzi");
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.click(send());
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      pick("Torna disponibile");
      await waitFor(() => expect(send()).toBeEnabled());
      fireEvent.click(send());
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(2));
      const keys = postsTo(f, "/move-requests").map((c) => ((c[1] as RequestInit).headers as Record<string, string>)["Idempotency-Key"]);
      expect(keys[0]).toBeTruthy();
      expect(keys[0]).not.toBe(keys[1]);
    });
  });

  test("errori inline: orario non libero, richiesta già in attesa, stesso orario", async () => {
    for (const [code, text] of [
      ["slot_not_free", "Quell'orario non è libero."],
      ["request_pending", "C'è già una richiesta in attesa."],
      ["same_slot", "È già l'orario della prenotazione."],
      ["start_not_aligned", "Scegli un orario alle :00 o alle :30."],
    ] as const) {
      stubFetch(handler({ post: () => new Response(JSON.stringify({ error: code }), { status: code === "same_slot" || code === "start_not_aligned" ? 422 : 409 }) }));
      const { unmount } = showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      pick("Torna disponibile");
      const send = screen.getByRole("button", { name: "Invia richiesta" });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      expect(await screen.findByText(text)).toBeInTheDocument();
      unmount();
    }
  });

  test("stesso orario e stesso campo: nessun errore all'apertura, errore dopo una modifica; invio sempre disabilitato", async () => {
    stubFetch(handler());
    showForm();
    await screen.findByRole("radiogroup", { name: "Campo" });
    expect(screen.getByText("Campo", { selector: "label" })).toBeInTheDocument();
    expect(screen.queryByText("È già l'orario della prenotazione.")).toBeNull();
    expect(screen.getByRole("button", { name: "Invia richiesta" })).toBeDisabled();
    const original = (screen.getByLabelText("Ora") as HTMLInputElement).value;
    fireEvent.change(screen.getByLabelText("Ora"), { target: { value: "23:00" } });
    fireEvent.change(screen.getByLabelText("Ora"), { target: { value: original } });
    expect(await screen.findByText("È già l'orario della prenotazione.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia richiesta" })).toBeDisabled();
  });

  test("flag spento: la pagina rimanda alla prenotazione", async () => {
    stubFetch(handler());
    showForm(config(false));
    expect(await screen.findByText("PAGINA PRENOTAZIONE")).toBeInTheDocument();
  });

  test("dettaglio: banner «Hai proposto … In attesa della risposta del giocatore.» e «Ritira la proposta» (POST cancel)", async () => {
    const f = stubFetch((url, init) => (init?.method === "POST" && url.includes("/move-requests/") ? { status: "cancelled" } : handler({ b: { ...booking, moveRequest: mine } })(url, init)));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config() });
    expect(await screen.findByText(/^Hai proposto .+\. In attesa della risposta del giocatore\.$/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accetta lo spostamento" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ritira la proposta" }));
    await waitFor(() => expect(calls(f, `/api/move-requests/${mine.id}/cancel`)).toHaveLength(1));
    expect(await screen.findByText("Proposta ritirata.")).toBeInTheDocument();
  });

  describe("se il giocatore rifiuta (#111)", () => {
    const cancelLabel = "La prenotazione viene annullata";
    const keepLabel = "La prenotazione resta com'è";
    const questionKeep = "Se il giocatore accetta, cosa succede all'orario attuale? (facoltativo)";
    const questionCancel = "Se il giocatore accetta o rifiuta, cosa succede all'orario attuale? (facoltativo)";
    const submit = async (f: ReturnType<typeof stubFetch>, w: ReturnType<typeof later>) => {
      const send = screen.getByRole("button", { name: "Invia richiesta" });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      return bodyOf(postsTo(f, "/move-requests")[0]!);
    };

    test("scelta dopo «Campo» e prima della domanda sull'orario attuale; «annullata» preselezionata, poi «resta com'è»", async () => {
      stubFetch(handler());
      showForm();
      await screen.findByRole("radiogroup", { name: "Campo" });
      const group = screen.getByRole("radiogroup", { name: "Se il giocatore rifiuta" });
      const radios = within(group).getAllByRole("radio");
      expect(radios.map((x) => [x.textContent, x.getAttribute("aria-checked")])).toEqual([[cancelLabel, "true"], [keepLabel, "false"]]);
      const fieldGroup = screen.getByRole("radiogroup", { name: "Campo" });
      const old = screen.getByRole("radiogroup", { name: questionCancel });
      expect(fieldGroup.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(group.compareDocumentPosition(old) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    test("annullata (predefinita): domanda, info del nuovo orario e corpo con onDecline cancel", async () => {
      const f = stubFetch(handler());
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      pick("Torna disponibile");
      expect(screen.getByText(INFO_CANCEL)).toBeInTheDocument();
      expect(screen.getByText("Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione viene annullata. Se non risponde, resta com'è.")).toBeInTheDocument();
      expect(await submit(f, w)).toEqual({ startAt: w.iso, onDecline: "cancel", oldSlot: { outcome: "open" } });
    });

    test("durante l'invio i radio (campo, scelta del rifiuto, esito del vecchio orario) sono disabilitati", async () => {
      const f = stubFetch(handler({ post: () => new Promise<Response>(() => {}) }));
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      pick("Torna disponibile");
      const radios = () => screen.getAllByRole("radio");
      expect(radios().every((r) => !r.hasAttribute("disabled") && r.getAttribute("aria-disabled") !== "true")).toBe(true);
      const send = screen.getByRole("button", { name: "Invia richiesta" });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      await waitFor(() => expect(postsTo(f, "/move-requests")).toHaveLength(1));
      await waitFor(() => expect(radios().every((r) => r.hasAttribute("disabled") || r.getAttribute("aria-disabled") === "true")).toBe(true));
      expect(radios().length).toBeGreaterThanOrEqual(6);
    });

    test("«resta com'è»: le etichette di sempre e il corpo con onDecline keep", async () => {
      const f = stubFetch(handler());
      showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
      pick(keepLabel);
      expect(screen.getByRole("radiogroup", { name: questionKeep })).toBeInTheDocument();
      expect(screen.queryByRole("radiogroup", { name: questionCancel })).toBeNull();
      pick("Torna disponibile");
      expect(screen.getByText(INFO_KEEP)).toBeInTheDocument();
      expect(screen.getByText("Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione resta com'è.")).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: keepLabel })).toHaveAttribute("aria-checked", "true");
      expect(await submit(f, w)).toEqual({ startAt: w.iso, onDecline: "keep", oldSlot: { outcome: "open" } });
    });

    test("dettaglio: riga «Se il giocatore rifiuta» e orario attuale con l'etichetta dell'annullamento; senza onDecline nessuna riga nuova", async () => {
      const oldSlot = { outcome: "open", note: null };
      stubFetch(handler({ b: { ...booking, moveRequest: { ...mine, oldSlot, onDecline: "cancel" } } }));
      const first = renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config() });
      expect(await screen.findByText("Prenotazione annullata")).toBeInTheDocument();
      expect(screen.getByText("Se il giocatore rifiuta")).toBeInTheDocument();
      expect(screen.getByText("Orario attuale, se il giocatore accetta o rifiuta")).toBeInTheDocument();
      first.unmount();
      stubFetch(handler({ b: { ...booking, moveRequest: { ...mine, oldSlot, onDecline: "keep" } } }));
      const second = renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config() });
      expect(await screen.findByText("Resta com'è")).toBeInTheDocument();
      expect(screen.getByText("Orario attuale, se il giocatore accetta")).toBeInTheDocument();
      second.unmount();
      stubFetch(handler({ b: { ...booking, moveRequest: { ...mine, oldSlot } } }));
      renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config() });
      expect(await screen.findByText("Orario attuale, se il giocatore accetta")).toBeInTheDocument();
      expect(screen.queryByText("Se il giocatore rifiuta")).toBeNull();
    });
  });

  test("dettaglio: riga «Orario attuale, se il giocatore accetta» per ogni esito, con la nota; nessuna riga se oldSlot è assente", async () => {
    const cases: Array<[{ outcome: string; note: string | null } | null, string, string | null]> = [
      [{ outcome: "busy", note: "Torneo" }, "Occupato da terzi", "Torneo"],
      [{ outcome: "closed", note: "Manutenzione" }, "Chiuso", "Manutenzione"],
      [{ outcome: "open", note: null }, "Torna disponibile", null],
    ];
    for (const [oldSlot, label, note] of cases) {
      stubFetch(handler({ b: { ...booking, moveRequest: { ...mine, oldSlot } } }));
      const { unmount } = renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config() });
      expect(await screen.findByText("Orario attuale, se il giocatore accetta")).toBeInTheDocument();
      expect(screen.getByText(label)).toBeInTheDocument();
      if (note) expect(screen.getByText(note)).toBeInTheDocument();
      unmount();
    }
    stubFetch(handler({ b: { ...booking, moveRequest: { ...mine, oldSlot: null } } }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config() });
    expect(await screen.findByRole("button", { name: "Ritira la proposta" })).toBeInTheDocument();
    expect(screen.queryByText("Orario attuale, se il giocatore accetta")).toBeNull();
  });

  test("dettaglio col flag spento: nessun banner della proposta", async () => {
    stubFetch(handler({ b: { ...booking, moveRequest: mine } }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config(false) });
    expect(await screen.findByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ritira la proposta" })).toBeNull();
  });
});

describe("nuovo avviso di struttura (Trello #63)", () => {
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: false };
  const field = { id: uuid(3), structureId: uuid(2), name: "Campo 1", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 6000, status: "active", photoUrl: null, preferred: false };
  const api = (alertDays: number, post?: () => unknown): Handler => (url, init) => {
    if (url.includes("/api/me")) return me("gestore");
    if (init?.method === "POST" && url.includes("/api/gestore/notices")) return post ? post() : { status: "applied", noticeId: uuid(9) };
    if (url.includes("/api/gestore/notices")) return { notices: [], alertDays };
    if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    return undefined;
  };
  const open = () => renderApp(<GestoreNoticeForm />, { route: "/gestore/account/avvisi/nuovo" });
  const info = "Lo vede chi cerca un campo e chi ha già prenotato. Resta visibile finché non lo rimuovi.";

  test("0 giorni: solo la frase base; 1: «prossime 24 ore»; 7: «prossimi 7 giorni»", async () => {
    for (const [days, extra] of [
      [0, ""],
      [1, " I giocatori con una partita nelle prossime 24 ore ricevono anche una notifica."],
      [7, " I giocatori con una partita nei prossimi 7 giorni ricevono anche una notifica."],
    ] as const) {
      stubFetch(api(days));
      const { unmount } = open();
      expect(await screen.findByText(info + extra)).toBeInTheDocument();
      unmount();
    }
  });

  test("la frase non compare prima che le impostazioni siano arrivate", async () => {
    stubFetch((url, init) => (url.includes("/api/gestore/notices") && !init?.method ? new Promise<Response>(() => {}) : api(7)(url, init)));
    open();
    expect(await screen.findByRole("heading", { name: "Nuovo avviso" })).toBeInTheDocument();
    expect(screen.queryByText(/Lo vede chi cerca/)).toBeNull();
  });

  test("«Solo per un periodo»: Dal/Al obbligatori e l'avviso parte con startsAt/endsAt", async () => {
    const f = stubFetch(api(7));
    open();
    fireEvent.change(await screen.findByLabelText("Avviso"), { target: { value: "Docce guaste" } });
    const send = screen.getByRole("button", { name: "Pubblica avviso" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(screen.getByRole("checkbox", { name: "Solo per un periodo" }));
    expect(send).toBeDisabled();
    expect(await screen.findByText(/Sparisce da solo quando il periodo finisce/)).toBeInTheDocument();
    expect(screen.getByText(/ricevono anche una notifica/)).toHaveTextContent("I giocatori con una partita in quel periodo");
    const from = screen.getByLabelText("Dal") as HTMLInputElement;
    fireEvent.change(from, { target: { value: "2030-12-17T14:00" } });
    fireEvent.change(screen.getByLabelText("Al"), { target: { value: "2030-12-17T13:00" } });
    expect(screen.getByText("La fine deve essere dopo l'inizio.")).toBeInTheDocument();
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Al"), { target: { value: "2030-12-17T15:30" } });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(calls(f, "/api/gestore/notices").some((c) => (c[1] as RequestInit | undefined)?.method === "POST")).toBe(true));
    const post = calls(f, "/api/gestore/notices").find((c) => (c[1] as RequestInit | undefined)?.method === "POST")!;
    const body = JSON.parse(String((post[1] as RequestInit).body));
    expect(body.startsAt).toBe(new Date("2030-12-17T14:00").toISOString());
    expect(body.endsAt).toBe(new Date("2030-12-17T15:30").toISOString());
  });

  test("«Solo per un periodo»: una fine già passata si segnala subito e non si pubblica", async () => {
    const f = stubFetch(api(7));
    open();
    fireEvent.change(await screen.findByLabelText("Avviso"), { target: { value: "Docce guaste" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Solo per un periodo" }));
    fireEvent.change(screen.getByLabelText("Dal"), { target: { value: "2020-01-10T14:00" } });
    fireEvent.change(screen.getByLabelText("Al"), { target: { value: "2020-01-10T15:30" } });
    expect(screen.getByText("Questo periodo è già finito.")).toBeInTheDocument();
    const send = screen.getByRole("button", { name: "Pubblica avviso" });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(calls(f, "/api/gestore/notices").filter((c) => (c[1] as RequestInit | undefined)?.method === "POST")).toHaveLength(0);
  });

  test("campo non più esistente: toast dedicato", async () => {
    const f = stubFetch(api(0, () => new Response(JSON.stringify({ error: "field_not_found" }), { status: 400 })));
    open();
    fireEvent.change(await screen.findByLabelText("Avviso"), { target: { value: "3 luci su 4 spente" } });
    const send = screen.getByRole("button", { name: "Pubblica avviso" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    expect(await screen.findByText("Questo campo non esiste più.")).toBeInTheDocument();
    expect(calls(f, "/api/gestore/notices").filter((c) => (c[1] as RequestInit | undefined)?.method === "POST")).toHaveLength(1);
  });
});

describe("chiusura della struttura (Trello #82)", () => {
  // alle 06:00 locali: le fasce di 07:00–09:00Z non sono ancora finite
  beforeEach(() => vi.setSystemTime(new Date("2026-11-11T05:00:00.000Z")));
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", timezone: "Europe/Rome", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: 41, lng: 12, coordinatesVerified: true, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: true };
  const field = { id: uuid(3), structureId: uuid(2), name: "Campo 1", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 8000, status: "active", photoUrl: null, preferred: false };
  const eventAt = (day: string, over: Record<string, unknown> = {}) => ({ id: uuid(30), fieldId: uuid(3), startAt: `${day}T07:00:00.000Z`, endAt: `${day}T09:00:00.000Z`, kind: "closed", note: "Ferie", source: "gestore", structureWide: false, wholeDay: false, ...over });
  type Ev = ReturnType<typeof eventAt>;

  /** Due fasce da un'ora (08:00 e 09:00, ora locale) per ogni giorno della finestra richiesta. */
  const calendarFor = (url: string, events: Ev[] = [], closedEvent?: Ev, cells: Record<string, { state: string; ids?: string[]; booking?: string; moveHold?: { bookingId: string; requestedBy: string }; movePending?: string }> = {}, hours: ReadonlyArray<readonly [string, string]> = [["07", "08"], ["08", "09"]]) => {
    const q = new URL(url, "http://x").searchParams;
    const slots = [];
    for (let d = new Date(`${q.get("from")}T00:00:00Z`); d <= new Date(`${q.get("to")}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) {
      const day = d.toISOString().slice(0, 10);
      // ogni ora della fixture sono due celle da mezz'ora con lo stesso esito (Trello #123)
      for (const [a, b] of hours) {
        const closed = closedEvent && closedEvent.startAt.slice(0, 10) === day && closedEvent.startAt.slice(11, 13) === a;
        const custom = cells[`${day}T${a}`];
        for (const [x, y] of [[`${a}:00`, `${a}:30`], [`${a}:30`, `${b}:00`]]) {
          slots.push({ startAt: `${day}T${x}:00.000Z`, endAt: `${day}T${y}:00.000Z`, state: custom?.state ?? (closed ? "CLOSED" : "VERIFIED_FREE"), symbol: "", labelKey: "", checking: false, externalEventIds: custom?.ids ?? (closed ? [closedEvent.id] : []), ...(custom?.booking ? { bookingId: custom.booking } : {}), ...(custom?.moveHold ? { moveHold: custom.moveHold } : {}), ...(custom?.movePending ? { movePending: custom.movePending } : {}) });
        }
      }
    }
    return { fieldId: uuid(3), structureId: uuid(2), timezone: "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots, externalEvents: events };
  };
  const booking9 = { id: uuid(9), code: "CC-9", fieldName: "Campo 1", startAt: "2026-11-11T18:00:00.000Z", endAt: "2026-11-11T19:30:00.000Z" };

  const handler = (opts: { events?: Ev[] | (() => Ev[]); closed?: Ev; bookings?: unknown[]; cancelled?: string[]; extra?: Handler; preview?: () => unknown; closePost?: () => unknown; reopenPost?: () => unknown; cells?: Record<string, { state: string; ids?: string[]; booking?: string; moveHold?: { bookingId: string; requestedBy: string }; movePending?: string }>; hours?: ReadonlyArray<readonly [string, string]> } = {}): Handler => (url, init) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    if (url.includes("/api/gestore/calendar")) return calendarFor(url, typeof opts.events === "function" ? opts.events() : opts.events, opts.closed, opts.cells, opts.hours);
    if (url.endsWith("/closures/preview")) return opts.preview ? opts.preview() : { bookings: opts.bookings ?? [] };
    if (url.endsWith("/closures/reopen")) return opts.reopenPost ? opts.reopenPost() : { status: "applied" };
    if (init?.method === "POST" && url.endsWith("/closures")) return opts.closePost ? opts.closePost() : { status: "applied", conflictBookingIds: opts.cancelled ?? [] };
    return opts.extra?.(url, init);
  };
  const closurePost = (f: ReturnType<typeof stubFetch>) => f.mock.calls.find(([u, i]) => String(u).endsWith("/closures") && (i as RequestInit).method === "POST")!;
  const week = `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-11`;
  const dayHead = (name: string) => screen.findByRole("button", { name: `${name}: tutto il giorno` });

  test("il Calendario è sempre la settimana (lun–dom) del giorno scelto: niente selettore Giorno/Settimana, i passi sono di 7 giorni", async () => {
    const f = stubFetch(handler());
    // un vecchio `vista` nell'indirizzo (link già consegnati) non cambia nulla
    renderApp(<GestoreCalendar />, { route: `${week}&vista=settimana` });
    expect(await dayHead("Lunedì 9 novembre")).toBeInTheDocument();
    expect(await dayHead("Domenica 15 novembre")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Giorno" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Settimana" })).toBeNull();
    expect(screen.getByText(/9 nov.* – 15 nov/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
    expect(await dayHead("Lunedì 16 novembre")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Precedente" }));
    fireEvent.click(screen.getByRole("button", { name: "Precedente" }));
    expect(await dayHead("Lunedì 2 novembre")).toBeInTheDocument();
    expect(f).toHaveBeenCalled();
  });

  test("tocco sull'intestazione del giorno → «Segna chiuso» attivo; i giorni passati non si selezionano", async () => {
    stubFetch(handler());
    renderApp(<GestoreCalendar />, { route: week });
    // senza selezione la barra non c'è
    await dayHead("Lunedì 9 novembre");
    expect(screen.queryByRole("region", { name: "Selezione" })).toBeNull();
    const past = await dayHead("Lunedì 9 novembre");
    expect(past).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(past);
    expect(screen.queryByText("1 giorno intero selezionato")).toBeNull();
    const today = await dayHead("Mercoledì 11 novembre");
    fireEvent.click(today);
    expect(today).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 giorno intero selezionato")).toBeInTheDocument();
    // con il giorno intero resta solo la riga dei giorni, nella barra
    expect(within(screen.getByRole("region", { name: "Selezione" })).getByText("1 giorno intero selezionato")).toBeInTheDocument();
    expect(screen.queryByText(/^Selezione: /)).toBeNull();
    // finché un giorno scelto è in vista, il suggerimento è quello per escludere gli slot
    expect(screen.getByText("Tocca una mezz'ora di un giorno selezionato per escluderla. «Segna disponibile» vale solo per questo campo. Con «Segna chiuso» scegli se chiudere solo questo campo o tutta la struttura.")).toBeInTheDocument();
    expect(screen.queryByText(/oppure tocca un giorno per selezionarlo tutto/)).toBeNull();
    expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Annulla selezione" }));
    // senza selezione la barra sparisce
    expect(screen.queryByRole("region", { name: "Selezione" })).toBeNull();
    expect(today).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Segna chiuso" })).toBeNull();
  });

  test("il dialogo mostra righe, nota, anteprima e avviso; conferma → POST con intervallo, motivo e Idempotency-Key; toast con il numero", async () => {
    const f = stubFetch(handler({ bookings: [booking9], cancelled: [booking9.id] }));
    renderApp(<GestoreCalendar />, { route: week });
    fireEvent.click(await dayHead("Mercoledì 11 novembre"));
    fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
    const dialog = await screen.findByRole("dialog");
    const d = within(dialog);
    expect(d.getByText("Chiudi la struttura")).toBeInTheDocument();
    expect(d.getByText("Mercoledì 11 novembre")).toBeInTheDocument();
    expect(d.getByText("Tutto il giorno")).toBeInTheDocument();
    expect(d.getByText("Vale per tutti i campi della struttura.")).toBeInTheDocument();
    expect(d.getByLabelText("Motivo (facoltativo)")).toHaveAttribute("placeholder", "Ferie");
    expect(d.getByText("Prenotazioni da annullare")).toBeInTheDocument();
    expect(await d.findByText("#CC-9 · Campo 1")).toBeInTheDocument();
    expect(d.getByText("Mercoledì 11 novembre · 19:00–20:30")).toBeInTheDocument();
    expect(d.getByText("Questa prenotazione viene annullata e il giocatore è avvisato. Legge il motivo «Chiusura», oppure quello che scrivi qui sopra.")).toBeInTheDocument();
    expect(bodyOf(calls(f, "/closures/preview")[0]!)).toEqual({ structureId: uuid(2), ranges: [{ from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T09:00:00.000Z" }] });
    fireEvent.change(d.getByLabelText("Motivo (facoltativo)"), { target: { value: "Ferie" } });
    // il motivo non rifà l'anteprima
    expect(calls(f, "/closures/preview")).toHaveLength(1);
    fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
    expect(await screen.findByText("Struttura chiusa. 1 prenotazione annullata.")).toBeInTheDocument();
    // né a ogni tasto né alla conferma: una sola lettura dell'anteprima dall'apertura alla POST
    expect(calls(f, "/closures/preview")).toHaveLength(1);
    const post = closurePost(f);
    expect(bodyOf(post)).toEqual({ structureId: uuid(2), ranges: [{ from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T09:00:00.000Z" }], note: "Ferie" });
    expect(new Headers((post[1] as RequestInit).headers).get("idempotency-key")).toBeTruthy();
    // chiusa la chiusura, la selezione è vuota: niente barra
    expect(screen.queryByRole("button", { name: "Segna chiuso" })).toBeNull();
  });

  test("anteprima in errore: «Conferma chiusura» disabilitato", async () => {
    const base = handler();
    stubFetch((url, init) => (url.endsWith("/closures/preview") ? new Response(JSON.stringify({ error: "boom" }), { status: 500 }) : base(url, init)));
    renderApp(<GestoreCalendar />, { route: week });
    fireEvent.click(await dayHead("Mercoledì 11 novembre"));
    fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
    expect(await screen.findByText("Non riesco a leggere le prenotazioni in questi orari. Riprova.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Conferma chiusura" })).toBeDisabled();
  });

  test("anteprima vuota: messaggio e conferma attiva", async () => {
    stubFetch(handler());
    renderApp(<GestoreCalendar />, { route: week });
    fireEvent.click(await dayHead("Mercoledì 11 novembre"));
    fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
    expect(await screen.findByText("Nessuna prenotazione in questi orari.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled();
  });

  describe("campo o struttura (Trello #118)", () => {
    const field2 = { ...field, id: uuid(4), name: "Campo 2" };
    const disabledField = { ...field, id: uuid(5), name: "Campo 3", status: "disabled" };
    /** Struttura con più campi (o con un campo attivo e uno disattivato). */
    const withFields = (fields: unknown[], opts: Parameters<typeof handler>[0] = {}) => {
      const base = handler(opts);
      return stubFetch((url, init) => (url.includes("/api/gestore/structure") ? { structure, fields, callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } } : base(url, init)));
    };
    const day = { from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T09:00:00.000Z" };

    test("più campi attivi: la scelta c'è, «Solo Campo 1» è predefinita, titolo e riga seguono; anteprima con fieldId", async () => {
      const f = withFields([field, field2]);
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      expect(d.getByText("Chiudi il campo")).toBeInTheDocument();
      expect(d.getByText("Che cosa chiudi?")).toBeInTheDocument();
      const group = d.getByRole("radiogroup", { name: "Che cosa chiudi?" });
      expect(within(group).getByRole("radio", { name: "Solo Campo 1" })).toHaveAttribute("aria-checked", "true");
      expect(within(group).getByRole("radio", { name: "Tutta la struttura" })).toHaveAttribute("aria-checked", "false");
      expect(d.getByText("Vale solo per Campo 1. Gli altri campi non cambiano.")).toBeInTheDocument();
      expect(d.queryByText("Vale per tutti i campi della struttura.")).toBeNull();
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(bodyOf(calls(f, "/closures/preview")[0]!)).toEqual({ structureId: uuid(2), fieldId: uuid(3), ranges: [day] });
    });

    test("«Tutta la struttura»: titolo e riga di prima, anteprima riletta senza fieldId, POST senza fieldId; tornando al campo l'anteprima riporta fieldId", async () => {
      const f = withFields([field, field2]);
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("radio", { name: "Tutta la struttura" }));
      expect(d.getByRole("radio", { name: "Tutta la struttura" })).toHaveAttribute("aria-checked", "true");
      expect(d.getByText("Chiudi la struttura")).toBeInTheDocument();
      expect(d.getByText("Vale per tutti i campi della struttura.")).toBeInTheDocument();
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(2));
      expect(bodyOf(calls(f, "/closures/preview")[1]!)).toEqual({ structureId: uuid(2), ranges: [day] });
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      expect(await screen.findByText("Struttura chiusa.")).toBeInTheDocument();
      expect(bodyOf(closurePost(f))).toEqual({ structureId: uuid(2), ranges: [day], note: "" });
    });

    test("tornando a «Solo Campo 1» l'anteprima riporta fieldId", async () => {
      const f = withFields([field, field2]);
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("radio", { name: "Tutta la struttura" }));
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(2));
      fireEvent.click(d.getByRole("radio", { name: "Solo Campo 1" }));
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(3));
      expect(bodyOf(calls(f, "/closures/preview")[2]!)).toMatchObject({ fieldId: uuid(3) });
    });

    test("la scelta spegne la conferma finché l'anteprima nuova non è arrivata", async () => {
      let previews = 0;
      let release!: () => void;
      const second = new Promise<Response>((res) => (release = () => res(new Response(JSON.stringify({ bookings: [] }), { status: 200 }))));
      const f = withFields([field, field2], { preview: () => (++previews === 1 ? { bookings: [] } : (second as unknown)) });
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
      fireEvent.click(d.getByRole("radio", { name: "Tutta la struttura" }));
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(2));
      expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeDisabled();
      release();
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
    });

    test.each([
      [[], "Campo chiuso."],
      [[booking9.id], "Campo chiuso. 1 prenotazione annullata."],
      [[booking9.id, uuid(10)], "Campo chiuso. 2 prenotazioni annullate."],
    ])("«Solo Campo 1»: la POST porta fieldId e il toast è quello del campo (%j)", async (cancelled, toastText) => {
      const f = withFields([field, field2], { cancelled });
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      expect(await screen.findByText(toastText)).toBeInTheDocument();
      expect(bodyOf(closurePost(f))).toEqual({ structureId: uuid(2), fieldId: uuid(3), ranges: [day], note: "" });
    });

    test("cambiare scelta dopo un'anteprima cambiata toglie l'avviso e dà una nuova Idempotency-Key", async () => {
      let posts = 0;
      const f = withFields([field, field2], { closePost: () => (++posts === 1 ? new Response(JSON.stringify({ error: "preview_changed" }), { status: 409 }) : { status: "applied", conflictBookingIds: [] }) });
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      expect(await d.findByRole("alert")).toHaveTextContent(CHANGED);
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
      fireEvent.click(d.getByRole("radio", { name: "Tutta la struttura" }));
      expect(d.queryByRole("alert")).toBeNull();
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      const [first, again] = closurePosts(f);
      expect(idemOf(first!)).not.toEqual(idemOf(again!));
    });

    test("un campo attivo e uno disattivato: nessuna scelta, dialogo di sempre, niente fieldId", async () => {
      const f = withFields([field, disabledField]);
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      expect(d.getByText("Chiudi la struttura")).toBeInTheDocument();
      expect(d.queryByRole("radiogroup")).toBeNull();
      expect(d.queryByText("Che cosa chiudi?")).toBeNull();
      expect(d.getByText("Vale per tutti i campi della struttura.")).toBeInTheDocument();
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(bodyOf(calls(f, "/closures/preview")[0]!)).toEqual({ structureId: uuid(2), ranges: [day] });
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f))).not.toHaveProperty("fieldId");
    });

    test("il campo in vista è disattivato, con due campi attivi: nessuna scelta, anteprima e POST senza fieldId", async () => {
      const f = withFields([field, field2, disabledField]);
      renderApp(<GestoreCalendar />, { route: `/gestore/calendario?campo=${uuid(5)}&giorno=2026-11-11` });
      const d = await openClosure();
      expect(d.getByText("Chiudi la struttura")).toBeInTheDocument();
      expect(d.queryByRole("radiogroup")).toBeNull();
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(bodyOf(calls(f, "/closures/preview")[0]!)).toEqual({ structureId: uuid(2), ranges: [day] });
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f))).not.toHaveProperty("fieldId");
    });

    test("con la POST in corso le due scelte sono spente", async () => {
      let finish!: (r: Response) => void;
      const f = withFields([field, field2], { closePost: () => new Promise<Response>((res) => (finish = res)) });
      renderApp(<GestoreCalendar />, { route: week });
      const d = await openClosure();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await waitFor(() => expect(d.getByRole("radio", { name: "Tutta la struttura" })).toBeDisabled());
      expect(d.getByRole("radio", { name: "Solo Campo 1" })).toBeDisabled();
      fireEvent.click(d.getByRole("radio", { name: "Tutta la struttura" }));
      expect(d.getByRole("radio", { name: "Solo Campo 1" })).toHaveAttribute("aria-checked", "true");
      expect(calls(f, "/closures/preview")).toHaveLength(1);
      finish(new Response(JSON.stringify({ status: "applied", conflictBookingIds: [] }), { status: 200 }));
      expect(await screen.findByText("Campo chiuso.")).toBeInTheDocument();
    });
  });

  const CHANGED = "Le prenotazioni sono cambiate. Controlla l'elenco e conferma di nuovo.";
  const openClosure = async () => {
    fireEvent.click(await dayHead("Mercoledì 11 novembre"));
    fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
    return within(await screen.findByRole("dialog"));
  };
  const idemOf = (call: unknown[]) => new Headers((call[1] as RequestInit).headers).get("idempotency-key");
  const closurePosts = (f: ReturnType<typeof stubFetch>) => f.mock.calls.filter(([u, i]) => String(u).endsWith("/closures") && (i as RequestInit).method === "POST");

  test("#103: l'anteprima porta un token e la POST lo rimanda; senza token (server vecchio) la POST non ha la chiave", async () => {
    const f = stubFetch(handler({ preview: () => ({ bookings: [booking9], previewToken: "t1" }), cancelled: [booking9.id] }));
    renderApp(<GestoreCalendar />, { route: week });
    let d = await openClosure();
    await d.findByText("#CC-9 · Campo 1");
    fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
    await screen.findByText("Struttura chiusa. 1 prenotazione annullata.");
    expect(bodyOf(closurePost(f))).toMatchObject({ previewToken: "t1" });

    vi.unstubAllGlobals();
    const old = stubFetch(handler());
    cleanup();
    renderApp(<GestoreCalendar />, { route: week });
    d = await openClosure();
    await d.findByText("Nessuna prenotazione in questi orari.");
    fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
    await screen.findByText("Struttura chiusa.");
    expect(bodyOf(closurePost(old))).not.toHaveProperty("previewToken");
  });

  test.each(["preview_changed", "preview_required"])("#103: la POST risponde 409 %s: il dialog resta, l'avviso sotto il titolo, anteprima riletta, conferma spenta durante la lettura, nuovo token e nuova Idempotency-Key", async (code) => {
    let previews = 0;
    let release!: () => void;
    const second = new Promise<Response>((res) => (release = () => res(new Response(JSON.stringify({ bookings: [booking9, { ...booking9, id: uuid(10), code: "CC-10" }], previewToken: "t2" }), { status: 200 }))));
    let posts = 0;
    const f = stubFetch(
      handler({
        preview: () => (++previews === 1 ? { bookings: [booking9], previewToken: "t1" } : (second as unknown)),
        closePost: () => (++posts === 1 ? new Response(JSON.stringify({ error: code }), { status: 409 }) : { status: "applied", conflictBookingIds: [booking9.id, uuid(10)] }),
      }),
    );
    renderApp(<GestoreCalendar />, { route: week });
    const d = await openClosure();
    await d.findByText("#CC-9 · Campo 1");
    fireEvent.change(d.getByLabelText("Motivo (facoltativo)"), { target: { value: "Ferie" } });
    fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
    expect(await d.findByRole("alert")).toHaveTextContent(CHANGED);
    // l'avviso sta sotto il titolo, prima dell'elenco; il dialog e la nota restano
    const title = d.getByRole("heading", { name: "Prenotazioni da annullare" });
    expect(title.compareDocumentPosition(d.getByRole("alert")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(d.getByLabelText("Motivo (facoltativo)")).toHaveValue("Ferie");
    await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(2));
    expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeDisabled();
    release();
    await d.findByText("#CC-10 · Campo 1");
    expect(d.getByRole("alert")).toHaveTextContent(CHANGED);
    await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
    fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
    await screen.findByText("Struttura chiusa. 2 prenotazioni annullate.");
    const [first, again] = closurePosts(f);
    expect(bodyOf(first!)).toMatchObject({ previewToken: "t1" });
    expect(bodyOf(again!)).toMatchObject({ previewToken: "t2", note: "Ferie" });
    expect(idemOf(first!)).toBeTruthy();
    expect(idemOf(again!)).toBeTruthy();
    expect(idemOf(again!)).not.toBe(idemOf(first!));
  });

  test("#103: la POST risponde 500: toast «Qualcosa non ha funzionato.», nessun avviso, nessuna nuova anteprima, la stessa chiave", async () => {
    let posts = 0;
    const f = stubFetch(handler({ preview: () => ({ bookings: [booking9], previewToken: "t1" }), closePost: () => (++posts === 1 ? new Response(JSON.stringify({ error: "boom" }), { status: 500 }) : { status: "applied", conflictBookingIds: [] }) }));
    renderApp(<GestoreCalendar />, { route: week });
    const d = await openClosure();
    await d.findByText("#CC-9 · Campo 1");
    fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
    expect(await screen.findByText("Qualcosa non ha funzionato. Riprova.")).toBeInTheDocument();
    expect(d.queryByRole("alert")).toBeNull();
    expect(calls(f, "/closures/preview")).toHaveLength(1);
    await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
    fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
    await screen.findByText("Struttura chiusa.");
    const [first, again] = closurePosts(f);
    expect(idemOf(again!)).toBe(idemOf(first!));
  });

  test("più di cinque prenotazioni: cinque righe e «e altre 2»", async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...booking9, id: uuid(40 + i), code: `CC-${i}` }));
    stubFetch(handler({ bookings: many }));
    renderApp(<GestoreCalendar />, { route: week });
    fireEvent.click(await dayHead("Mercoledì 11 novembre"));
    fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
    expect(await screen.findByText("e altre 2")).toBeInTheDocument();
    expect(screen.getAllByText(/^#CC-/)).toHaveLength(5);
    expect(screen.getByText("Queste prenotazioni vengono annullate e i giocatori sono avvisati. Leggono il motivo «Chiusura», oppure quello che scrivi qui sopra.")).toBeInTheDocument();
  });

  test("giorni in due settimane diverse finiscono nello stesso POST; giorni di fila in una riga sola", async () => {
    const f = stubFetch(handler({ cancelled: [booking9.id, uuid(41)] }));
    renderApp(<GestoreCalendar />, { route: week });
    fireEvent.click(await dayHead("Mercoledì 11 novembre"));
    fireEvent.click(await dayHead("Giovedì 12 novembre"));
    fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
    const next = await dayHead("Lunedì 16 novembre");
    // finché la nuova settimana non è caricata i giorni non hanno fasce e il pulsante è spento
    await waitFor(() => expect(next).toHaveAttribute("aria-disabled", "false"));
    fireEvent.click(next);
    expect(screen.getByText("3 giorni interi selezionati")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("11 novembre – 12 novembre")).toBeInTheDocument();
    expect(within(dialog).getByText("2 giorni · tutto il giorno")).toBeInTheDocument();
    expect(within(dialog).getByText("Lunedì 16 novembre")).toBeInTheDocument();
    await within(dialog).findByText("Nessuna prenotazione in questi orari.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Conferma chiusura" }));
    expect(await screen.findByText("Struttura chiusa. 2 prenotazioni annullate.")).toBeInTheDocument();
    expect(bodyOf(closurePost(f)).ranges.map((r: { from: string }) => r.from.slice(0, 10))).toEqual(["2026-11-11", "2026-11-12", "2026-11-16"]);
  });

  test("cella chiusa di tutta la struttura: si seleziona (tiene «×» e l'anello), «Segna disponibile» è attivo e non c'è «Riapri»; «Segna chiuso» no", async () => {
    const ev = eventAt("2026-11-12", { structureWide: true, wholeDay: true });
    stubFetch(handler({ events: [ev], closed: ev }));
    renderApp(<GestoreCalendar />, { route: week });
    const cell = await screen.findByRole("button", { name: /Gio 12 08:00.* Chiuso/ });
    expect(screen.queryByRole("button", { name: "Riapri" })).toBeNull();
    expect(screen.queryByText("Per riaprire seleziona gli slot chiusi o i giorni chiusi.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Segna disponibile" })).toBeNull();
    fireEvent.click(cell);
    expect(cell).toHaveAttribute("aria-pressed", "true");
    expect(cell).toHaveTextContent("×");
    // la chiusura è un blocco solo: un tratto continuo con i suoi orari
    expect(screen.getByText("Gio 12 · 08:00–09:00")).toBeInTheDocument();
    // una cella chiusa non si chiude di nuovo; si può segnare aperta
    expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
    // «Visualizza» porta al dettaglio della chiusura, da cui si riapre
    expect(screen.getByRole("link", { name: "Visualizza" })).toHaveAttribute("href", expect.stringContaining(`/gestore/eventi/${ev.id}`));
  });

  test("cella chiusa di un solo campo → dettaglio «Campo chiuso» → «Rendi disponibile il campo» → DELETE → Calendario con toast «Campo di nuovo disponibile»", async () => {
    const { GestoreEventDetail } = await import("./EventDetail");
    const ev = eventAt("2026-11-12", { note: "Manutenzione del fondo" });
    let deleted = false;
    const f = stubFetch(handler({ events: () => (deleted ? [] : [ev]), closed: ev, extra: (url, init) => (init?.method === "DELETE" && url.includes("/external-events/") ? ((deleted = true), { status: "applied" }) : undefined) }));
    renderApp(
      <Routes>
        <Route path="/gestore/eventi/:id" element={<GestoreEventDetail />} />
        <Route path="*" element={<GestoreCalendar />} />
      </Routes>,
      { route: week },
    );
    // un tocco seleziona e basta: il dettaglio si apre da «Visualizza»
    fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00.* Chiuso/ }));
    fireEvent.click(await screen.findByRole("link", { name: "Visualizza" }));
    expect(await screen.findByRole("heading", { name: "Campo chiuso" })).toBeInTheDocument();
    expect(screen.getByText("Motivo")).toBeInTheDocument();
    expect(screen.getByText("Manutenzione del fondo")).toBeInTheDocument();
    expect(screen.getByText("Chiuso")).toBeInTheDocument();
    expect(screen.getByText("Le operazioni riguardano solo questo campo.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Modifica chiusura" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rendi disponibile il campo" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Rendere disponibile il campo?")).toBeInTheDocument();
    expect(within(dialog).getByText("Le prenotazioni annullate non tornano: i giocatori sono già stati avvisati.")).toBeInTheDocument();
    expect(within(dialog).getByText(OPEN_WARNING)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Rendi disponibile il campo" }));
    expect(await screen.findByText("Campo di nuovo disponibile")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Calendario" })).toBeInTheDocument();
    const dels = calls(f, `/api/gestore/external-events/${ev.id}`).filter(([, i]) => (i as RequestInit).method === "DELETE");
    expect(dels).toHaveLength(1);
    expect(String(dels[0]![0]).endsWith("?open=1")).toBe(true);
  });

  test("dal Calendario il dettaglio si apre con campo e giorno, e il link di ritorno riporta al Calendario", async () => {
    const { GestoreEventDetail } = await import("./EventDetail");
    const Where = () => <output data-testid="where">{useLocation().pathname + useLocation().search}</output>;
    const ev = eventAt("2026-11-12", { note: "Manutenzione del fondo" });
    stubFetch(handler({ events: [ev], closed: ev }));
    renderApp(
      <>
        <Routes>
          <Route path="/gestore/eventi/:id" element={<GestoreEventDetail />} />
          <Route path="*" element={<GestoreCalendar />} />
        </Routes>
        <Where />
      </>,
      { route: week },
    );
    fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00.* Chiuso/ }));
    fireEvent.click(await screen.findByRole("link", { name: "Visualizza" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(`/gestore/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`));
    expect(await screen.findByRole("link", { name: "Torna al calendario" })).toHaveAttribute("href", `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-12`);
  });

  describe("dettaglio dell'evento esterno", () => {
    const showEvent = async (ev: Ev) => {
      const { GestoreEventDetail } = await import("./EventDetail");
      const f = stubFetch(handler({ events: [ev], extra: (url, init) => (init?.method === "PATCH" && url.includes("/external-events/") ? { status: "applied" } : undefined) }));
      renderApp(<GestoreEventDetail />, { route: `/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`, path: "/eventi/:id" });
      return f;
    };

    test("«Annulla» nel riquadro della disdetta lo chiude senza chiamare l'API", async () => {
      const f = await showEvent(eventAt("2026-11-12", { kind: "busy", source: "gestore" }));
      fireEvent.click(await screen.findByRole("button", { name: "Gestisci disdetta" }));
      const before = f.mock.calls.length;
      expect(screen.queryByRole("button", { name: "È un altro evento" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
      expect(screen.queryByRole("button", { name: "Libera questo evento" })).toBeNull();
      expect(screen.getByRole("button", { name: "Gestisci disdetta" })).toBeInTheDocument();
      expect(f.mock.calls.length).toBe(before);
    });

    test("#103: «Gestisci disdetta» avvisa che gli slot liberati diventano disponibili; DELETE con ?open=1; toast «Campo di nuovo disponibile» se ne apre qualcuno, «Evento liberato» se no", async () => {
      const { GestoreEventDetail } = await import("./EventDetail");
      for (const [opened, title] of [[2, "Campo di nuovo disponibile"], [0, "Evento liberato"], [undefined, "Evento liberato"]] as const) {
        const ev = eventAt("2026-11-12", { kind: "busy", source: "gestore" });
        const f = stubFetch(handler({ events: [ev], extra: (url, init) => (init?.method === "DELETE" && url.includes("/external-events/") ? { status: "applied", ...(opened === undefined ? {} : { openedSlots: opened }) } : undefined) }));
        const { unmount } = renderApp(<GestoreEventDetail />, { route: `/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`, path: "/eventi/:id" });
        fireEvent.click(await screen.findByRole("button", { name: "Gestisci disdetta" }));
        expect(screen.getByText(OPEN_WARNING)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Libera questo evento" }));
        expect(await screen.findByText(title)).toBeInTheDocument();
        const del = calls(f, `/api/gestore/external-events/${ev.id}`).find(([, i]) => (i as RequestInit).method === "DELETE")!;
        expect(String(del[0]).endsWith(`/api/gestore/external-events/${ev.id}?open=1`)).toBe(true);
        unmount();
        vi.unstubAllGlobals();
      }
    });

    test("#103: la modifica invia sempre open: true; l'avviso compare solo se l'intervallo si accorcia (inizio dopo o fine prima), non se si allunga né se cambia solo la nota", async () => {
      const ev = eventAt("2026-11-12", { kind: "busy", source: "gestore", note: "Torneo" });
      const f = await showEvent(ev);
      fireEvent.click(await screen.findByRole("button", { name: "Modifica evento" }));
      const dialog = within(await screen.findByRole("dialog"));
      const shift = (iso: string, min: number) => isoToLocal(new Date(Date.parse(iso) + min * 60_000).toISOString());
      expect(dialog.queryByText(OPEN_WARNING)).toBeNull();
      // solo la nota
      fireEvent.change(dialog.getByLabelText("Nota"), { target: { value: "Torneo lungo" } });
      expect(dialog.queryByText(OPEN_WARNING)).toBeNull();
      // più lungo
      fireEvent.change(dialog.getByLabelText("Alle"), { target: { value: shift(ev.endAt, 30) } });
      fireEvent.change(dialog.getByLabelText("Dalle"), { target: { value: shift(ev.startAt, -30) } });
      expect(dialog.queryByText(OPEN_WARNING)).toBeNull();
      // fine prima
      fireEvent.change(dialog.getByLabelText("Alle"), { target: { value: shift(ev.endAt, -30) } });
      expect(dialog.getByText(OPEN_WARNING)).toBeInTheDocument();
      // inizio dopo
      fireEvent.change(dialog.getByLabelText("Alle"), { target: { value: shift(ev.endAt, 30) } });
      expect(dialog.queryByText(OPEN_WARNING)).toBeNull();
      fireEvent.change(dialog.getByLabelText("Dalle"), { target: { value: shift(ev.startAt, 30) } });
      expect(dialog.getByText(OPEN_WARNING)).toBeInTheDocument();
      fireEvent.click(dialog.getByRole("button", { name: "Salva" }));
      const patches = () => calls(f, `/api/gestore/external-events/${ev.id}`).filter(([, i]) => (i as RequestInit).method === "PATCH");
      await waitFor(() => expect(patches()).toHaveLength(1));
      expect(bodyOf(patches()[0]!)).toMatchObject({ open: true, ifUnbooked: true, note: "Torneo lungo" });
    });

    test("origine «Risposta a una verifica»; la nota che il server ha azzerato non si mostra (busy)", async () => {
      await showEvent(eventAt("2026-11-12", { kind: "busy", source: "check_no", note: null }));
      expect(await screen.findByRole("heading", { name: "Evento esterno" })).toBeInTheDocument();
      expect(screen.getByText("Risposta a una verifica")).toBeInTheDocument();
      expect(screen.queryByText("Chi")).toBeNull();
      expect(screen.queryByText("Motivo")).toBeNull();
      expect(screen.getByText("Prenotato · Esterno")).toBeInTheDocument();
    });

    test("origine «Annullamento di una prenotazione»: la nota resta testo del gestore", async () => {
      await showEvent(eventAt("2026-11-12", { kind: "busy", source: "conflict_report", note: "maintenance" }));
      expect(await screen.findByText("Annullamento di una prenotazione")).toBeInTheDocument();
      expect(screen.getByText("Chi")).toBeInTheDocument();
      expect(screen.getByText("maintenance")).toBeInTheDocument();
    });

    test("check_no con la nota già pulita dal server («Manutenzione»): si mostra com'è", async () => {
      await showEvent(eventAt("2026-11-12", { kind: "busy", source: "check_no", note: "Manutenzione" }));
      expect(await screen.findByText("Manutenzione")).toBeInTheDocument();
      expect(screen.getByText("Chi")).toBeInTheDocument();
    });

    test("chiusura di tutta la struttura: titolo, giorno intero, «Chiusura» senza motivo, riapri la struttura", async () => {
      await showEvent(eventAt("2026-11-12", { structureWide: true, wholeDay: true, note: null }));
      expect(await screen.findByRole("heading", { name: "Struttura chiusa" })).toBeInTheDocument();
      expect(screen.getByText("12 novembre · tutto il giorno")).toBeInTheDocument();
      expect(screen.getByText("Chiusura")).toBeInTheDocument();
      expect(screen.getByText("Vale per tutti i campi.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Rendi disponibile la struttura" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Rendi disponibile solo questo campo" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Modifica chiusura" })).toBeNull();
    });

    test("chiusura di più giorni: «24 dicembre – 26 dicembre · tutto il giorno» e «Rendi disponibile la struttura» invia l'intervallo dell'evento", async () => {
      const ev = eventAt("2026-12-24", { structureWide: true, wholeDay: true, endAt: "2026-12-26T09:00:00.000Z" });
      const f = await showEvent(ev);
      expect(await screen.findByText("24 dicembre – 26 dicembre · tutto il giorno")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Rendi disponibile la struttura" }));
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByText("24 dicembre – 26 dicembre")).toBeInTheDocument();
      expect(d.getByText("3 giorni · tutto il giorno")).toBeInTheDocument();
      expect(d.getByText("Ferie")).toBeInTheDocument();
      expect(d.getByText(OPEN_WARNING)).toBeInTheDocument();
      fireEvent.click(d.getByRole("button", { name: "Rendi disponibile la struttura" }));
      await waitFor(() => expect(calls(f, "/closures/reopen")).toHaveLength(1));
      expect(bodyOf(calls(f, "/closures/reopen")[0]!)).toEqual({ structureId: uuid(2), ranges: [{ from: ev.startAt, to: ev.endAt }], open: true });
    });

    test("la modifica invia sempre la nota: stringa vuota se cancellata", async () => {
      const ev = eventAt("2026-11-12", { note: "Ferie" });
      const f = await showEvent(ev);
      fireEvent.click(await screen.findByRole("button", { name: "Modifica chiusura" }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("Le prenotazioni dentro il nuovo orario vengono annullate: il giocatore legge il motivo.")).toBeInTheDocument();
      const reason = within(dialog).getByLabelText("Motivo");
      expect(reason).toHaveValue("Ferie");
      fireEvent.change(reason, { target: { value: "" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));
      const patches = () => calls(f, `/api/gestore/external-events/${ev.id}`).filter(([, i]) => (i as RequestInit).method === "PATCH");
      await waitFor(() => expect(patches()).toHaveLength(1));
      expect(bodyOf(patches()[0]!)).toHaveProperty("note", "");
      expect(bodyOf(patches()[0]!)).toHaveProperty("ifUnbooked", true);
      expect(bodyOf(patches()[0]!)).toHaveProperty("open", true);
    });

    test("#103: la modifica che cade su una prenotazione (409 slot_booked): testo nel dialog, valori e dialog restano, calendario riletto", async () => {
      const { GestoreEventDetail } = await import("./EventDetail");
      const ev = eventAt("2026-11-12", { kind: "busy", source: "gestore", note: "Torneo" });
      let patched = 0;
      let finish!: () => void;
      const second = new Promise<Response>((res) => (finish = () => res(new Response(JSON.stringify({ status: "applied", eventId: uuid(61) }), { status: 200 }))));
      const f = stubFetch(handler({ events: [ev], extra: (url, init) => (init?.method === "PATCH" && url.includes("/external-events/") ? (patched++ === 0 ? new Response(JSON.stringify({ error: "slot_booked" }), { status: 409 }) : second) : undefined) }));
      renderApp(<GestoreEventDetail />, { route: `/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`, path: "/eventi/:id" });
      fireEvent.click(await screen.findByRole("button", { name: "Modifica evento" }));
      const dialog = within(await screen.findByRole("dialog"));
      fireEvent.change(dialog.getByLabelText("Alle"), { target: { value: "2026-11-12T12:30" } });
      fireEvent.change(dialog.getByLabelText("Nota"), { target: { value: "Torneo lungo" } });
      const before = calls(f, "/api/gestore/calendar").length;
      fireEvent.click(dialog.getByRole("button", { name: "Salva" }));
      expect(await dialog.findByRole("alert")).toHaveTextContent("In questo orario c'è una prenotazione. Controlla il calendario.");
      expect(screen.queryByText("Qualcosa non ha funzionato. Riprova.")).toBeNull();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(dialog.getByLabelText("Alle")).toHaveValue("2026-11-12T12:30");
      expect(dialog.getByLabelText("Nota")).toHaveValue("Torneo lungo");
      await waitFor(() => expect(calls(f, "/api/gestore/calendar").length).toBeGreaterThan(before));
      // un altro tentativo con orari accorciati parte e il testo sparisce
      fireEvent.change(dialog.getByLabelText("Alle"), { target: { value: "2026-11-12T10:30" } });
      fireEvent.click(dialog.getByRole("button", { name: "Salva" }));
      await waitFor(() => expect(patched).toBe(2));
      // the text goes away as soon as the new attempt starts, not only when the dialog closes
      expect(dialog.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      finish();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    test("#103: la modifica con un 500 resta il toast generico, senza il testo della prenotazione", async () => {
      const { GestoreEventDetail } = await import("./EventDetail");
      const ev = eventAt("2026-11-12", { kind: "busy", source: "gestore", note: "Torneo" });
      stubFetch(handler({ events: [ev], extra: (url, init) => (init?.method === "PATCH" && url.includes("/external-events/") ? new Response(JSON.stringify({ error: "boom" }), { status: 500 }) : undefined) }));
      renderApp(<GestoreEventDetail />, { route: `/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`, path: "/eventi/:id" });
      fireEvent.click(await screen.findByRole("button", { name: "Modifica evento" }));
      const dialog = within(await screen.findByRole("dialog"));
      fireEvent.click(dialog.getByRole("button", { name: "Salva" }));
      expect(await screen.findByText("Qualcosa non ha funzionato. Riprova.")).toBeInTheDocument();
      expect(dialog.queryByRole("alert")).toBeNull();
    });
  });

  describe("chiusura: idempotenza, anteprima e selezioni", () => {
    const openDialog = async () => {
      fireEvent.click(await dayHead("Mercoledì 11 novembre"));
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      return within(await screen.findByRole("dialog"));
    };
    const keyOf = (c: unknown[]) => new Headers((c[1] as RequestInit).headers).get("idempotency-key");
    const posts = (f: ReturnType<typeof stubFetch>) => f.mock.calls.filter(([u, i]) => String(u).endsWith("/closures") && (i as RequestInit).method === "POST");

    test("stessa chiave nel retry dopo un errore, chiave nuova riaprendo il dialogo", async () => {
      let n = 0;
      const f = stubFetch(handler({ closePost: () => (n++ === 0 ? new Response(JSON.stringify({ error: "boom" }), { status: 500 }) : { status: "applied", conflictBookingIds: [] }) }));
      renderApp(<GestoreCalendar />, { route: week });
      let d = await openDialog();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      expect(await screen.findByText("Qualcosa non ha funzionato. Riprova.")).toBeInTheDocument();
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await waitFor(() => expect(posts(f)).toHaveLength(2));
      expect(keyOf(posts(f)[0]!)).toBe(keyOf(posts(f)[1]!));
      expect(await screen.findByText("Struttura chiusa.")).toBeInTheDocument();
      // dialogo nuovo, chiave nuova
      d = await openDialog();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await waitFor(() => expect(posts(f)).toHaveLength(3));
      expect(keyOf(posts(f)[2]!)).not.toBe(keyOf(posts(f)[0]!));
    });

    test("anteprima in cache: riaprendo il dialogo «Conferma chiusura» resta spento finché non arriva la risposta fresca", async () => {
      let n = 0;
      let release: (r: Response) => void = () => undefined;
      stubFetch(handler({ preview: () => (n++ === 0 ? { bookings: [] } : new Promise<Response>((res) => (release = res))) }));
      renderApp(<GestoreCalendar />, { route: week });
      let d = await openDialog();
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled();
      fireEvent.click(d.getByRole("button", { name: "Annulla" }));
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      d = within(await screen.findByRole("dialog"));
      expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeDisabled();
      expect(d.getByRole("status")).toHaveTextContent("Caricamento…");
      await act(async () => release(new Response(JSON.stringify({ bookings: [] }), { status: 200 })));
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled());
    });

    test("scegliere un giorno toglie i suoi slot dalla selezione; gli slot di altri giorni restano e vanno nella POST con il giorno intero", async () => {
      const f = stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: week });
      await clickHour("Gio 12 08:00–09:00 Disponibile");
      await clickHour("Ven 13 08:00–09:00 Disponibile");
      expect(screen.getByText("Selezione: 2 h")).toBeInTheDocument();
      fireEvent.click(await dayHead("Giovedì 12 novembre"));
      // il giorno intero più la mezz'ora del venerdì (le due ore del giovedì sono nel giorno)
      expect(screen.getByText("1 giorno intero selezionato")).toBeInTheDocument();
      // dentro il giorno intero la cella non entra nella selezione delle celle: un tocco la esclude dal giorno, un altro la rimette
      const cell = screen.getByRole("button", { name: "Gio 12 08:00–08:30 Disponibile" });
      expect(cell).toHaveAttribute("aria-disabled", "false");
      fireEvent.click(cell);
      expect(cell).toHaveAttribute("aria-pressed", "false");
      // giorno parziale: si conta la durata, le mezz'ore rimaste nel giovedì (3 h 30 min: 4 celle meno 1 → 1 h 30 min + ...) più quelle del venerdì
      expect(screen.getByText(/^Selezione: /)).toBeInTheDocument();
      expect(screen.queryByText(/giorno intero|giorni interi/)).toBeNull();
      fireEvent.click(cell);
      expect(cell).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("1 giorno intero selezionato")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      // il giorno intero più la fascia di un altro giorno
      expect(bodyOf(closurePost(f)).ranges).toEqual([
        { from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T09:00:00.000Z" },
        { from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T08:00:00.000Z" },
      ]);
    });

    test("cambiando struttura i giorni selezionati si azzerano", async () => {
      const structure2 = { ...structure, id: uuid(12), name: "Altro circolo" };
      const field2 = { ...field, id: uuid(13), structureId: uuid(12), name: "Campo B" };
      const base = handler();
      stubFetch((url, init) => {
        if (url.includes("/api/me")) return { ...me("gestore"), structures: [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "trial" }, { id: uuid(12), name: "Altro circolo", status: "active", serviceState: "trial" }] };
        if (url.includes("/api/gestore/structure")) {
          const second = new URL(url, "http://x").searchParams.get("structureId") === uuid(12);
          return { structure: second ? structure2 : structure, fields: [second ? field2 : field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
        }
        return base(url, init);
      });
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Mercoledì 11 novembre"));
      expect(screen.getByText("1 giorno intero selezionato")).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Campo"), { target: { value: uuid(13) } });
      await waitFor(() => expect(screen.queryByText("1 giorno intero selezionato")).toBeNull());
      expect(screen.queryByRole("button", { name: "Segna chiuso" })).toBeNull();
    });

    test("nessun limite: giorni a mesi di distanza e molti giorni insieme si possono chiudere", async () => {
      stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Mercoledì 11 novembre"));
      for (let i = 0; i < 10; i++) fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
      const far = await dayHead("Lunedì 18 gennaio");
      await waitFor(() => expect(far).toHaveAttribute("aria-disabled", "false"));
      fireEvent.click(far);
      expect(screen.getByText("2 giorni interi selezionati")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
      expect(screen.queryByText(/Una chiusura copre al massimo/)).toBeNull();
    });
  });

  test("bookingCalendarHref: il giorno d'inizio è quello della struttura, anche vicino a mezzanotte; Europe/Rome se la struttura non c'è", () => {
    const b = { fieldId: uuid(3), startAt: "2026-11-12T23:30:00.000Z" };
    const st = (timezone: string) => [{ structure: { timezone }, fields: [{ id: uuid(3) }] }];
    expect(bookingCalendarHref(b, st("Europe/Rome"))).toBe(`/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-13`);
    expect(bookingCalendarHref(b, st("America/New_York"))).toBe(`/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-12`);
    expect(bookingCalendarHref(b, [])).toBe(`/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-13`);
    expect(bookingCalendarHref(b, [{ structure: { timezone: "America/New_York" }, fields: [{ id: uuid(99) }] }])).toBe(`/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-13`);
  });

  test("detailHref: funzione pura sugli eventi caricati, con campo e giorno del Calendario", () => {
    const ev = (id: string, over: Record<string, unknown> = {}) => eventAt("2026-11-12", { id, ...over });
    const events = [ev(uuid(31)), ev(uuid(32), { kind: "busy", source: "move_hold" }), ev(uuid(33), { kind: "busy" })] as Parameters<typeof detailHref>[2];
    const slot = (over: Record<string, unknown>) => ({ startAt: "", endAt: "", state: "", symbol: "", labelKey: "", checking: false, externalEventIds: [] as string[], ...over }) as unknown as Parameters<typeof detailHref>[0];
    const ctx = { fieldId: uuid(3), day: "2026-11-12" };
    const to = (id: string) => `/gestore/eventi/${id}?campo=${uuid(3)}&giorno=2026-11-12`;
    expect(detailHref(slot({ externalEventIds: [uuid(32), uuid(31)] }), "closed", events, ctx)).toBe(to(uuid(31)));
    expect(detailHref(slot({ externalEventIds: [uuid(32), uuid(33)] }), "external", events, ctx)).toBe(to(uuid(33)));
    expect(detailHref(slot({ externalEventIds: [uuid(32)] }), "external", events, ctx)).toBe(to(uuid(32)));
    expect(detailHref(slot({ externalEventIds: [uuid(32)] }), "closed", events, ctx)).toBeNull();
    expect(detailHref(slot({ externalEventIds: [uuid(32)], moveHold: { bookingId: uuid(9), requestedBy: "player" } }), "move", events, ctx)).toBe(`/gestore/prenotazioni/${uuid(9)}`);
    expect(detailHref(slot({ bookingId: uuid(9) }), "service", events, ctx)).toBe(`/gestore/prenotazioni/${uuid(9)}`);
    expect(detailHref(slot({ bookingId: uuid(9) }), "conflict", events, ctx)).toBe(`/gestore/prenotazioni/${uuid(9)}`);
    expect(detailHref(slot({ bookingId: uuid(9) }), "open", events, ctx)).toBeNull();
    expect(detailHref(slot({}), "service", events, ctx)).toBeNull();
  });

  describe("slot occupati: selezione, «Visualizza» e chiusura", () => {
    const booked = { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) } };
    const thu = (hh: string) => screen.findByRole("button", { name: new RegExp(`Gio 12 ${hh}`) });
    const dayThu = `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-12`;
    const visualizza = () => screen.queryByRole("link", { name: "Visualizza" });
    const closeBtn = () => screen.getByRole("button", { name: "Segna chiuso" });

    test("un tocco su uno slot prenotato o esterno seleziona e non cambia pagina", async () => {
      const ev = eventAt("2026-11-12", { kind: "busy", source: "gestore" });
      stubFetch(handler({ events: [ev], cells: { ...booked, "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [ev.id] } } }));
      renderApp(<GestoreCalendar />, { route: week });
      const a = await thu("08:00");
      const b = await thu("09:00");
      fireEvent.click(a);
      fireEvent.click(b);
      expect(screen.queryByText("PAGINA PRENOTAZIONE")).toBeNull();
      expect(a).toHaveAttribute("aria-pressed", "true");
      expect(b).toHaveAttribute("aria-pressed", "true");
      expect(a.querySelector("svg")).toBeNull();
      // due blocchi contigui: un tratto solo
      expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
    });

    test("più slot della stessa prenotazione o dello stesso evento: «Visualizza» porta alla stessa pagina", async () => {
      const ev = eventAt("2026-11-12", { id: uuid(32), kind: "busy", source: "gestore" });
      const closed = eventAt("2026-11-12", { id: uuid(35) });
      const cases: Array<[Record<string, { state: string; ids?: string[]; booking?: string }>, string]> = [
        [{ "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } }, `/gestore/prenotazioni/${uuid(9)}`],
        [{ "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [ev.id] }, "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [ev.id] } }, `/gestore/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`],
        [{ "2026-11-12T07": { state: "CLOSED", ids: [closed.id] }, "2026-11-12T08": { state: "CLOSED", ids: [closed.id] } }, `/gestore/eventi/${closed.id}?campo=${uuid(3)}&giorno=2026-11-12`],
      ];
      for (const [cells, href] of cases) {
        {
          stubFetch(handler({ events: [ev, closed], cells }));
          const { unmount } = renderApp(<GestoreCalendar />, { route: week });
          const name = (hh: string) => new RegExp(`Gio 12 ${hh}`);
          fireEvent.click(await screen.findByRole("button", { name: name("08:00") }));
          // una prenotazione o un evento si sceglie per intero con un tocco solo; un secondo tocco lo toglierebbe
          expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
          expect(visualizza()).toHaveAttribute("href", href);
          unmount();
        }
      }
    });

    test("un evento su due giorni, toccando prima lo slot di venerdì: «giorno» è quello del primo slot in ordine di orario (giovedì)", async () => {
      const ev = eventAt("2026-11-12", { id: uuid(32), kind: "busy", source: "gestore", endAt: "2026-11-13T09:00:00.000Z" });
      stubFetch(handler({ events: [ev], cells: { "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [ev.id] }, "2026-11-13T07": { state: "EXTERNAL_BUSY", ids: [ev.id] } } }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await screen.findByRole("button", { name: /Ven 13 08:00/ }));
      expect(await thu("08:00")).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("Selezione: 2 h")).toBeInTheDocument();
      expect(visualizza()).toHaveAttribute("href", `/gestore/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`);
    });

    test("due eventi esterni diversi: nessun link", async () => {
      const e1 = eventAt("2026-11-12", { id: uuid(32), kind: "busy", source: "gestore" });
      const e2 = eventAt("2026-11-12", { id: uuid(36), kind: "busy", source: "gestore" });
      stubFetch(handler({ events: [e1, e2], cells: { "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [e1.id] }, "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [e2.id] } } }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await thu("08:00"));
      expect(visualizza()).not.toBeNull();
      fireEvent.click(await thu("09:00"));
      expect(visualizza()).toBeNull();
    });

    test("una prenotazione e il suo blocco di spostamento: «Visualizza» porta alla prenotazione", async () => {
      const hold = eventAt("2026-11-12", { id: uuid(33), kind: "busy", source: "move_hold", bookingId: uuid(9), startAt: "2026-11-12T08:00:00.000Z" });
      stubFetch(handler({ events: [hold], cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [hold.id], moveHold: { bookingId: uuid(9), requestedBy: "gestore" } } } }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await thu("08:00"));
      fireEvent.click(await thu("09:00"));
      expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
      expect(visualizza()).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(9)}`);
    });

    test("una prenotazione su più mezz'ore è un blocco solo: si sceglie e si toglie per intero; «Visualizza» porta alla prenotazione", async () => {
      stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } } }));
      renderApp(<GestoreCalendar />, { route: week });
      const a = await thu("08:00");
      expect(a).toHaveAccessibleName(expect.stringContaining("08:00–10:00"));
      expect(screen.queryByRole("button", { name: /Gio 12 09:00/ })).toBeNull();
      fireEvent.click(a);
      expect(a).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
      expect(visualizza()).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(9)}`);
      fireEvent.click(a);
      expect(a).toHaveAttribute("aria-pressed", "false");
    });

    test("trascinando dall'ultima mezz'ora di una prenotazione verso la cella dopo si sceglie la prenotazione intera, e la barra lo dice una volta sola", async () => {
      stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } }, hours: [["07", "08"], ["08", "09"], ["09", "10"]] }));
      renderApp(<GestoreCalendar />, { route: week });
      const a = await thu("08:00");
      const after = await thu("10:00");
      // jsdom non ha geometria: ogni giorno è alto quanto le sue righe da 30px e parte a y = 100
      const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.dataset.day === undefined) return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 } as DOMRect;
        const rows = Number(this.parentElement!.parentElement!.style.getPropertyValue("--rows"));
        const left = [...document.querySelectorAll("[data-day]")].indexOf(this) * 110;
        return { left, right: left + 100, top: 100, bottom: 100 + rows * 30, width: 100, height: rows * 30, x: left, y: 100 } as DOMRect;
      });
      const rowOf = (el: HTMLElement) => Number(/^(\d+)/.exec(el.style.gridRow)![1]);
      // giovedì è la quarta colonna
      const at = (el: HTMLElement) => ({ x: 3 * 110 + 50, y: 100 + (rowOf(el) - 0.5) * 30 });
      const fire = (type: string, target: Element | Window, pos: { x: number; y: number }) => {
        const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: pos.x, clientY: pos.y, button: 0 });
        Object.defineProperties(e, { pointerType: { value: "mouse" }, pointerId: { value: 1 }, isPrimary: { value: true } });
        fireEvent(target, e);
      };
      fire("pointerdown", a, at(a));
      fire("pointermove", window, at(after));
      // a metà gesto la selezione vera non c'è ancora: niente barra
      expect(screen.queryByText(/^Gio 12 · /)).toBeNull();
      fire("pointerup", window, at(after));
      expect(a).toHaveAttribute("aria-pressed", "true");
      expect(after).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("Gio 12 · 08:00–10:30")).toBeInTheDocument();
      rectSpy.mockRestore();
    });

    test("le celle di un evento esterno, di una chiusura o di uno spostamento in attesa si scelgono e si tolgono per intero", async () => {
      const ev = eventAt("2026-11-12", { id: uuid(32), kind: "busy", source: "gestore" });
      const closed = eventAt("2026-11-12", { id: uuid(35) });
      const hold = eventAt("2026-11-12", { id: uuid(33), kind: "busy", source: "move_hold", bookingId: uuid(9) });
      const cases: Array<Record<string, { state: string; ids?: string[]; moveHold?: { bookingId: string; requestedBy: string } }>> = [
        { "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [ev.id] }, "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [ev.id] } },
        { "2026-11-12T07": { state: "CLOSED", ids: [closed.id] }, "2026-11-12T08": { state: "CLOSED", ids: [closed.id] } },
        {
          "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [hold.id], moveHold: { bookingId: uuid(9), requestedBy: "gestore" } },
          "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [hold.id], moveHold: { bookingId: uuid(9), requestedBy: "gestore" } },
        },
      ];
      for (const cells of cases) {
        stubFetch(handler({ events: [ev, closed, hold], cells }));
        const { unmount } = renderApp(<GestoreCalendar />, { route: week });
        const a = await thu("08:00");
        // le celle contigue di uno stesso evento sono un blocco solo
        const b = a;
        fireEvent.click(a);
        expect(a).toHaveAttribute("aria-pressed", "true");
        expect(b).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
        fireEvent.click(b);
        expect(a).toHaveAttribute("aria-pressed", "false");
        expect(b).toHaveAttribute("aria-pressed", "false");
        unmount();
      }
    });

    test("la prenotazione non porta con sé il suo blocco di spostamento", async () => {
      const hold = eventAt("2026-11-12", { id: uuid(33), kind: "busy", source: "move_hold", bookingId: uuid(9), startAt: "2026-11-12T08:00:00.000Z" });
      stubFetch(handler({ events: [hold], cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [hold.id], moveHold: { bookingId: uuid(9), requestedBy: "gestore" } } } }));
      renderApp(<GestoreCalendar />, { route: week });
      const a = await thu("08:00");
      const b = await thu("09:00");
      fireEvent.click(a);
      expect(a).toHaveAttribute("aria-pressed", "true");
      expect(b).toHaveAttribute("aria-pressed", "false");
      expect(screen.getByText("Gio 12 · 08:00–09:00")).toBeInTheDocument();
    });

    test("«Segna chiuso» toccando una cella di una prenotazione su due fasce separate: partono entrambi gli intervalli", async () => {
      const f = stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T09": { state: "BOOKED", booking: uuid(9) } }, hours: [["07", "08"], ["08", "09"], ["09", "10"]] }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await thu("08:00"));
      expect(screen.getByText("Selezione: 2 h")).toBeInTheDocument();
      fireEvent.click(closeBtn());
      await screen.findByRole("dialog");
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(1));
      expect(bodyOf(calls(f, "/closures/preview")[0]!).ranges).toEqual([
        { from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" },
        { from: "2026-11-12T09:00:00.000Z", to: "2026-11-12T10:00:00.000Z" },
      ]);
    });

    test("prenotazione e segnalazione di conflitto con lo stesso codice si scelgono insieme", async () => {
      stubFetch(handler({ cells: { "2026-11-12T07": { state: "CONFLICT_REPORTED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } } }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await thu("09:00"));
      expect(await thu("08:00")).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
    });

    test("prenotazione in corso (una cella finita, una viva): un tocco le sceglie entrambe, «Segna chiuso» invia solo la viva", async () => {
      vi.setSystemTime(new Date("2026-11-12T08:30:00.000Z"));
      const f = stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } } }));
      renderApp(<GestoreCalendar />, { route: dayThu });
      // una prenotazione è un blocco solo, in parte finito (fino alle 09:30) e in parte vivo
      const blk = await screen.findByRole("button", { name: /Gio 12 08:00–10:00/ });
      fireEvent.click(blk);
      expect(blk).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
      fireEvent.click(closeBtn());
      await screen.findByRole("dialog");
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(1));
      // solo la mezz'ora ancora viva
      expect(bodyOf(calls(f, "/closures/preview")[0]!).ranges).toEqual([{ from: "2026-11-12T08:30:00.000Z", to: "2026-11-12T09:00:00.000Z" }]);
    });

    test("aggiornamento dei dati: la prenotazione che ora ha due celle le mostra scelte entrambe", async () => {
      let cells: Record<string, { state: string; booking?: string }> = { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "UNKNOWN" } };
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      stubFetch((url, init) => handler({ cells })(url, init));
      renderApp(<GestoreCalendar />, { route: week, qc });
      fireEvent.click(await thu("08:00"));
      expect(screen.getByText("Gio 12 · 08:00–09:00")).toBeInTheDocument();
      cells = { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } };
      await act(async () => { await qc.invalidateQueries(); });
      // la prenotazione ora copre due ore: un blocco solo, scelto per intero
      await waitFor(() => expect(screen.getByRole("button", { name: /Gio 12 08:00–10:00/ })).toHaveAttribute("aria-pressed", "true"));
      expect(screen.getByText("Gio 12 · 08:00–10:00")).toBeInTheDocument();
    });

    test("selezioni miste: prenotazione e slot aperto, due prenotazioni diverse, prenotazione ed esterno: nessun link", async () => {
      const ev = eventAt("2026-11-12", { id: uuid(32), kind: "busy", source: "gestore" });
      stubFetch(handler({ events: [ev], cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(10) }, "2026-11-12T09": { state: "EXTERNAL_BUSY", ids: [ev.id] } }, hours: [["07", "08"], ["08", "09"], ["09", "10"], ["10", "11"]] }));
      renderApp(<GestoreCalendar />, { route: week });
      const a = await thu("08:00");
      const b = await thu("09:00");
      const c = await thu("10:00");
      const open = await screen.findByRole("button", { name: /Gio 12 11:00–11:30 Disponibile/ });
      // prenotazione + slot aperto
      fireEvent.click(a);
      expect(visualizza()).not.toBeNull();
      fireEvent.click(open);
      expect(visualizza()).toBeNull();
      fireEvent.click(open);
      // due prenotazioni diverse
      fireEvent.click(b);
      expect(visualizza()).toBeNull();
      fireEvent.click(b);
      // prenotazione + esterno
      fireEvent.click(c);
      expect(visualizza()).toBeNull();
    });

    test("un solo slot: il link giusto per ogni stato", async () => {
      const ownClosed = eventAt("2026-11-12", { id: uuid(31) });
      const ext = eventAt("2026-11-12", { id: uuid(32), kind: "busy", source: "gestore" });
      const hold = eventAt("2026-11-12", { id: uuid(33), kind: "busy", source: "move_hold" });
      const cases: Array<[string, Record<string, { state: string; ids?: string[]; booking?: string; moveHold?: { bookingId: string; requestedBy: string }; movePending?: string }>, string]> = [
        ["service", { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) } }, `/gestore/prenotazioni/${uuid(9)}`],
        ["conflict", { "2026-11-12T07": { state: "CONFLICT_REPORTED", booking: uuid(9) } }, `/gestore/prenotazioni/${uuid(9)}`],
        ["external", { "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [hold.id, ext.id] } }, `/gestore/eventi/${ext.id}?campo=${uuid(3)}&giorno=2026-11-12`],
        // solo un blocco di spostamento: il link va al blocco
        ["external move_hold", { "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [hold.id] } }, `/gestore/eventi/${hold.id}?campo=${uuid(3)}&giorno=2026-11-12`],
        ["closed", { "2026-11-12T07": { state: "CLOSED", ids: [hold.id, ownClosed.id] } }, `/gestore/eventi/${ownClosed.id}?campo=${uuid(3)}&giorno=2026-11-12`],
      ];
      for (const [, cells, href] of cases) {
        {
          stubFetch(handler({ events: [ownClosed, ext, hold], cells }));
          const { unmount } = renderApp(<GestoreCalendar />, { route: week });
          fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
          expect(visualizza()).toHaveAttribute("href", href);
          unmount();
        }
      }
    });

    test("blocco di spostamento: cella «⇄ Spostamento in attesa», selezionabile, «Visualizza» porta alla prenotazione", async () => {
      const hold = eventAt("2026-11-12", { id: uuid(33), kind: "busy", source: "move_hold", bookingId: uuid(9) });
      stubFetch(handler({ events: [hold], cells: { "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [hold.id], moveHold: { bookingId: uuid(9), requestedBy: "gestore" } }, "2026-11-12T08": { state: "EXTERNAL_BUSY", ids: [uuid(34)] } } }));
      renderApp(<GestoreCalendar />, { route: week });
      const cell = await thu("08:00");
      expect(cell).toHaveAccessibleName("Gio 12 08:00–09:00 Spostamento in attesa");
      expect(cell.textContent).toContain("⇄");
      // l'esterno vero resta «↗ Esterno»
      expect((await thu("09:00")).textContent).toContain("↗");
      fireEvent.click(cell);
      expect(cell).toHaveAttribute("aria-pressed", "true");
      expect(cell.querySelector("svg")).toBeNull();
      expect(visualizza()).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(9)}`);
    });

    test("prenotata con uno spostamento in sospeso: «⇄» al posto di «●» e il testo nell'etichetta, secondo chi l'ha chiesto", async () => {
      stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9), movePending: "player" }, "2026-11-12T08": { state: "BOOKED", booking: uuid(10), movePending: "gestore" }, "2026-11-13T07": { state: "BOOKED", booking: uuid(11) } } }));
      renderApp(<GestoreCalendar />, { route: week });
      const a = await thu("08:00");
      expect(a.textContent).toContain("⇄");
      expect(a).toHaveAccessibleName("Gio 12 08:00–09:00 ServizioProva · Spostamento richiesto");
      const b = await thu("09:00");
      expect(b.textContent).toContain("⇄");
      expect(b).toHaveAccessibleName("Gio 12 09:00–10:00 ServizioProva · Spostamento proposto");
      const plain = await screen.findByRole("button", { name: /Ven 13 08:00/ });
      expect(plain.textContent).toContain("●");
      expect(plain).toHaveAccessibleName("Ven 13 08:00–09:00 ServizioProva");
    });

    test("nessun link per da verificare, verificato e affidato, né con due slot o con un giorno intero", async () => {
      stubFetch(handler({ cells: { "2026-11-12T08": { state: "UNKNOWN" }, ...booked, "2026-11-13T07": { state: "DELEGATED_FREE" } } }));
      renderApp(<GestoreCalendar />, { route: week });
      const unknown = await thu("09:00");
      fireEvent.click(unknown);
      expect(visualizza()).toBeNull();
      fireEvent.click(unknown);
      // l'affidato non finito si seleziona (per «Segna chiuso») ma non ha un dettaglio
      const deleg = await screen.findByRole("button", { name: /Ven 13 08:00/ });
      fireEvent.click(deleg);
      expect(deleg).toHaveAttribute("aria-pressed", "true");
      expect(visualizza()).toBeNull();
      fireEvent.click(deleg);
      fireEvent.click(await screen.findByRole("button", { name: /Mer 11 08:00–08:30 Disponibile/ }));
      expect(visualizza()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Annulla selezione" }));
      // prenotato + un altro slot: due selezionati, niente link
      fireEvent.click(await thu("08:00"));
      expect(visualizza()).not.toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: /Mer 11 08:00–08:30 Disponibile/ }));
      expect(visualizza()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Annulla selezione" }));
      // uno slot prenotato più un giorno intero: niente link
      fireEvent.click(await thu("08:00"));
      fireEvent.click(await dayHead("Mercoledì 11 novembre"));
      expect(visualizza()).toBeNull();
    });

    test("se un aggiornamento libera lo slot il link sparisce e la selezione resta", async () => {
      let cells: Record<string, { state: string; booking?: string }> = booked;
      stubFetch((u, i) => handler({ cells })(u, i));
      renderApp(<GestoreCalendar />, { route: week });
      const cell = await thu("08:00");
      fireEvent.click(cell);
      expect(visualizza()).not.toBeNull();
      cells = {};
      await act(async () => { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
      await waitFor(() => expect(visualizza()).toBeNull());
      expect(screen.getByRole("button", { name: /Gio 12 08:00–08:30 Disponibile/ })).toHaveAttribute("aria-pressed", "true");
    });

    test("uno slot prenotato: «Segna chiuso» apre il dialogo con l'intervallo e la prenotazione; si conferma solo con l'anteprima arrivata", async () => {
      let answer!: (r: Response) => void;
      const pending = new Promise<Response>((res) => (answer = res));
      const f = stubFetch(handler({ cells: booked, preview: () => pending }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await thu("08:00"));
      expect(closeBtn()).toBeEnabled();
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByText("08:00–09:00")).toBeInTheDocument();
      // anteprima in corso: non si può confermare
      expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeDisabled();
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(1));
      expect(bodyOf(calls(f, "/closures/preview")[0]!).ranges).toEqual([{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" }]);
      await act(async () => answer(new Response(JSON.stringify({ bookings: [booking9] }), { status: 200 })));
      expect(await d.findByText("#CC-9 · Campo 1")).toBeInTheDocument();
      expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeEnabled();
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" }]);
    });

    test("anteprima in errore su uno slot prenotato: la conferma resta disattivata", async () => {
      stubFetch(handler({ cells: booked, preview: () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }) }));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      expect(await d.findByText("Non riesco a leggere le prenotazioni in questi orari. Riprova.")).toBeInTheDocument();
      expect(d.getByRole("button", { name: "Conferma chiusura" })).toBeDisabled();
    });

    test("slot prenotato e già finito: «Segna chiuso» disattivato, «Visualizza» presente", async () => {
      vi.setSystemTime(new Date("2026-11-12T08:30:00.000Z"));
      stubFetch(handler({ cells: booked }));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      expect(closeBtn()).toBeDisabled();
      expect(visualizza()).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(9)}`);
    });

    test("uno slot finito mentre era selezionato non arriva al dialogo di chiusura", async () => {
      vi.setSystemTime(new Date("2026-11-12T06:30:00.000Z"));
      const f = stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(10) } } }));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      fireEvent.click(screen.getByRole("button", { name: /Gio 12 09:00/ }));
      expect(closeBtn()).toBeEnabled();
      // il tempo passa senza altri aggiornamenti: la prima fascia finisce, il pulsante è ancora quello di prima
      vi.setSystemTime(new Date("2026-11-12T08:30:00.000Z"));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      // la prima prenotazione è finita; della seconda resta viva la mezz'ora dopo le 09:30
      expect(d.getByText("09:30–10:00")).toBeInTheDocument();
      expect(d.queryByText("08:00–10:00")).toBeNull();
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(1));
      expect(bodyOf(calls(f, "/closures/preview")[0]!).ranges).toEqual([{ from: "2026-11-12T08:30:00.000Z", to: "2026-11-12T09:00:00.000Z" }]);
    });

    test("l'unico slot selezionato finisce prima del tocco su «Segna chiuso»: nessun dialogo", async () => {
      vi.setSystemTime(new Date("2026-11-12T06:30:00.000Z"));
      const f = stubFetch(handler({ cells: booked }));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      vi.setSystemTime(new Date("2026-11-12T08:30:00.000Z"));
      fireEvent.click(closeBtn());
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(calls(f, "/closures/preview")).toHaveLength(0);
      // il tocco a vuoto non lascia niente in sospeso: scegliendo uno slot ancora vivo il dialogo non compare da solo
      expect(closeBtn()).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: /Gio 12 09:30/ }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(closeBtn()).toBeEnabled();
      expect(calls(f, "/closures/preview")).toHaveLength(0);
    });

    const refetch = () => act(async () => { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
    const calendarCalls = (f: ReturnType<typeof stubFetch>) => calls(f, "/api/gestore/calendar").length;
    const confirmBtn = (d: ReturnType<typeof within>) => d.getByRole("button", { name: "Conferma chiusura" });

    test("dialogo di chiusura aperto: un aggiornamento che libera lo slot non lo cambia né lo nasconde, e la POST invia gli stessi intervalli", async () => {
      let cells: Record<string, { state: string; booking?: string }> = booked;
      // dopo l'aggiornamento la fascia scelta non c'è più nei dati
      let hours: ReadonlyArray<readonly [string, string]> = [["07", "08"], ["08", "09"]];
      const f = stubFetch((u, i) => handler({ cells, hours })(u, i));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      const before = calendarCalls(f);
      hours = [["08", "09"]];
      await refetch();
      await waitFor(() => expect(calendarCalls(f)).toBeGreaterThan(before));
      await waitFor(() => expect(screen.queryByRole("button", { name: /Gio 12 08:00/ })).toBeNull());
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(d.getByText("08:00–09:00")).toBeInTheDocument();
      await waitFor(() => expect(confirmBtn(d)).toBeEnabled());
      fireEvent.click(confirmBtn(d));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" }]);
    });

    test("un aggiornamento durante la POST lascia il dialogo bloccato; finisce con una sola richiesta e il toast di conferma", async () => {
      let cells: Record<string, { state: string; booking?: string }> = booked;
      // dopo l'aggiornamento la fascia scelta non c'è più nei dati
      let hours: ReadonlyArray<readonly [string, string]> = [["07", "08"], ["08", "09"]];
      let finish!: (r: Response) => void;
      const f = stubFetch((u, i) => handler({ cells, hours, closePost: () => new Promise<Response>((res) => (finish = res)) })(u, i));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(confirmBtn(d));
      await waitFor(() => expect(f.mock.calls.filter(([u, i]) => String(u).endsWith("/closures") && (i as RequestInit).method === "POST")).toHaveLength(1));
      const before = calendarCalls(f);
      hours = [["08", "09"]];
      await refetch();
      await waitFor(() => expect(calendarCalls(f)).toBeGreaterThan(before));
      await waitFor(() => expect(screen.queryByRole("button", { name: /Gio 12 08:00/ })).toBeNull());
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(confirmBtn(d)).toBeDisabled();
      expect(d.getByRole("button", { name: "Chiudi" })).toBeDisabled();
      await act(async () => finish(new Response(JSON.stringify({ status: "applied", conflictBookingIds: [] }), { status: 200 })));
      expect(await screen.findByText("Struttura chiusa.")).toBeInTheDocument();
      expect(f.mock.calls.filter(([u, i]) => String(u).endsWith("/closures") && (i as RequestInit).method === "POST")).toHaveLength(1);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    test("chiuso il dialogo e scelto altro, non si riapre da solo", async () => {
      stubFetch(handler({ cells: booked }));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      fireEvent.click(d.getByRole("button", { name: "Annulla" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Annulla selezione" }));
      fireEvent.click(screen.getByRole("button", { name: /Gio 12 09:00/ }));
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("un'anteprima nuova per una prenotazione arrivata a dialogo aperto (realtime): conferma spenta finché non è riletta, la prenotazione è elencata", async () => {
      let bookings: unknown[] = [];
      let release: (r: Response) => void = () => undefined;
      let hold = false;
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const f = stubFetch(handler({ cells: booked, preview: () => (hold ? new Promise<Response>((res) => (release = res)) : { bookings }) }));
      renderApp(<GestoreCalendar />, { route: dayThu, qc });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00/ }));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(confirmBtn(d)).toBeEnabled();
      hold = true;
      act(() => applyRealtimeEvent(qc, { type: "booking.committed" }));
      await waitFor(() => expect(calls(f, "/closures/preview")).toHaveLength(2));
      expect(confirmBtn(d)).toBeDisabled();
      await act(async () => release(new Response(JSON.stringify({ bookings: [booking9] }), { status: 200 })));
      expect(await d.findByText("#CC-9 · Campo 1")).toBeInTheDocument();
      expect(confirmBtn(d)).toBeEnabled();
      // la POST non rilegge l'anteprima
      fireEvent.click(confirmBtn(d));
      await screen.findByText("Struttura chiusa.");
      expect(calls(f, "/closures/preview")).toHaveLength(2);
    });

    test("chiuso su un solo campo: «Segna chiuso» e «Segna disponibile» attivi; chiuso per tutta la struttura: solo «Segna disponibile»", async () => {
      const own = eventAt("2026-11-12", { id: uuid(31) });
      stubFetch(handler({ events: [own], closed: own }));
      const first = renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00.* Chiuso/ }));
      expect(closeBtn()).toBeEnabled();
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Riapri" })).toBeNull();
      expect(visualizza()).not.toBeNull();
      first.unmount();
      const wideEv = eventAt("2026-11-12", { id: uuid(34), structureWide: true });
      stubFetch(handler({ events: [wideEv], closed: wideEv }));
      renderApp(<GestoreCalendar />, { route: dayThu });
      fireEvent.click(await screen.findByRole("button", { name: /Gio 12 08:00.* Chiuso/ }));
      expect(closeBtn()).toBeDisabled();
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(visualizza()).not.toBeNull();
    });

    test("selezione mista, verificato + prenotato adiacenti: «Registra occupazione esterna» usa solo il verificato, «Segna chiuso» invia l'intervallo unito", async () => {
      const f = stubFetch(handler({ cells: booked }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await thu("08:00"));
      fireEvent.click(await thu("09:00"));
      expect(screen.getByText("Gio 12 · 08:00–09:30")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Registra occupazione esterna" }));
      const ext = within(await screen.findByRole("dialog"));
      expect(ext.getByText("09:00–09:30")).toBeInTheDocument();
      expect(ext.queryByText("08:00–09:30")).toBeNull();
      fireEvent.click(ext.getByRole("button", { name: "Chiudi" }));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(d.getByText("08:00–09:30")).toBeInTheDocument();
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:30:00.000Z" }]);
    });

    test("un giorno intero e uno slot occupato di un altro giorno: due intervalli", async () => {
      const f = stubFetch(handler({ cells: { "2026-11-11T07": { state: "BOOKED", booking: uuid(9) } } }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Venerdì 13 novembre"));
      fireEvent.click(await screen.findByRole("button", { name: /Mer 11 08:00/ }));
      fireEvent.click(closeBtn());
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([
        { from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T08:00:00.000Z" },
        { from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T09:00:00.000Z" },
      ]);
    });
  });

  describe("chiusura e riapertura: selezione nella settimana", () => {
    const day = `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-11`;
    const wide = (d: string, over: Record<string, unknown> = {}) => eventAt(d, { structureWide: true, wholeDay: false, ...over });

    test("l'intestazione della colonna del giorno chiude il giorno; le celle sono nominate con il giorno", async () => {
      const f = stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: day });
      const head = await dayHead("Mercoledì 11 novembre");
      expect(head).toHaveTextContent("Mer 11");
      expect(screen.getByRole("button", { name: "Mer 11 08:00–08:30 Disponibile" })).toBeInTheDocument();
      fireEvent.click(head);
      expect(head).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByText("Tutto il giorno")).toBeInTheDocument();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T09:00:00.000Z" }]);
    });

    test("fascia singola e giorno intero di un'altra data vanno nella stessa POST", async () => {
      const f = stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Venerdì 13 novembre"));
      await clickHour("Mer 11 08:00–09:00 Disponibile");
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByText("Mercoledì 11 novembre")).toBeInTheDocument();
      expect(d.getByText("08:00–09:00")).toBeInTheDocument();
      expect(d.getByText("Venerdì 13 novembre")).toBeInTheDocument();
      expect(d.getByText("Tutto il giorno")).toBeInTheDocument();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([
        { from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T08:00:00.000Z" },
        { from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T09:00:00.000Z" },
      ]);
    });

    test("fasce contigue dello stesso giorno si uniscono in un solo intervallo", async () => {
      const f = stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: day });
      await clickHour("Mer 11 08:00–09:00 Disponibile");
      await clickHour("Mer 11 09:00–10:00 Disponibile");
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(d.getByText("08:00–10:00")).toBeInTheDocument();
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T09:00:00.000Z" }]);
    });

    test("due celle adiacenti abilitano «Segna chiuso» e la POST ha un solo intervallo unito", async () => {
      const f = stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: week });
      await clickHour("Gio 12 08:00–09:00 Disponibile");
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
      await clickHour("Gio 12 09:00–10:00 Disponibile");
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      expect(d.getByText("08:00–10:00")).toBeInTheDocument();
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T09:00:00.000Z" }]);
    });

    test("un giorno intero e una fascia di un altro giorno vanno nella stessa POST", async () => {
      const f = stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: week });
      await clickHour("Gio 12 08:00–09:00 Disponibile");
      fireEvent.click(await dayHead("Venerdì 13 novembre"));
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      expect(d.getAllByText(/novembre/)).toHaveLength(2);
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([
        { from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" },
        { from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T09:00:00.000Z" },
      ]);
    });

    test("DELEGATED_FREE dal server vale «Disponibile»: si seleziona, «Segna disponibile» è spento, si chiude e si può occupare", async () => {
      const cells = { "2026-11-12T07": { state: "DELEGATED_FREE" } };
      const f = stubFetch(handler({ cells }));
      renderApp(<GestoreCalendar />, { route: week });
      const cell = await screen.findByRole("button", { name: "Gio 12 08:00–08:30 Disponibile" });
      fireEvent.click(cell);
      expect(cell).toHaveAttribute("aria-pressed", "true");
      // già aperta: non c'è niente da aprire
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Registra occupazione esterna" })).toBeEnabled();
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T07:30:00.000Z" }]);
    });

    test("l'occupazione esterna prende le fasce da verificare e aperte, in un intervallo se contigue", async () => {
      const cells = { "2026-11-12T07": { state: "DELEGATED_FREE" } };
      const f = stubFetch(handler({ cells, extra: (url, init) => (init?.method === "POST" && url.endsWith("/external-events/batch") ? { status: "applied", eventIds: [uuid(60)], conflictBookingIds: [] } : undefined) }));
      renderApp(<GestoreCalendar />, { route: week });
      await clickHour("Gio 12 08:00–09:00 Disponibile");
      await clickHour("Gio 12 09:00–10:00 Disponibile");
      fireEvent.click(screen.getByRole("button", { name: "Registra occupazione esterna" }));
      const d = within(await screen.findByRole("dialog"));
      fireEvent.click(d.getByRole("button", { name: "Conferma occupazione esterna" }));
      await waitFor(() => expect(calls(f, "/api/gestore/external-events").filter(([, i]) => (i as RequestInit | undefined)?.method === "POST")).toHaveLength(1));
      const post = calls(f, "/api/gestore/external-events").find(([, i]) => (i as RequestInit | undefined)?.method === "POST")!;
      expect(bodyOf(post)).toEqual({ fieldId: uuid(3), ranges: [{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T09:00:00.000Z" }], ifUnbooked: true });
    });

    const BOOKED = "Uno di questi orari è stato appena prenotato. Controlla il calendario.";
    const batchPosts = (f: ReturnType<typeof stubFetch>) => f.mock.calls.filter(([u, i]) => String(u).endsWith("/external-events/batch") && (i as RequestInit).method === "POST");
    const pickTwo = async () => {
      await clickHour("Gio 12 08:00–09:00 Disponibile");
      await clickHour("Ven 13 08:00–09:00 Disponibile");
      fireEvent.click(screen.getByRole("button", { name: "Registra occupazione esterna" }));
      return within(await screen.findByRole("dialog"));
    };

    test("#103: due slot non contigui: una sola POST sul batch con tutti gli intervalli, ifUnbooked e Idempotency-Key; nessuna POST su /external-events", async () => {
      const f = stubFetch(handler({ extra: (url, init) => (init?.method === "POST" && url.endsWith("/external-events/batch") ? { status: "applied", eventIds: [uuid(60), uuid(61)], conflictBookingIds: [] } : undefined) }));
      renderApp(<GestoreCalendar />, { route: week });
      const d = await pickTwo();
      fireEvent.click(d.getByRole("button", { name: "Conferma occupazione esterna" }));
      await waitFor(() => expect(batchPosts(f)).toHaveLength(1));
      expect(bodyOf(batchPosts(f)[0]!)).toEqual({
        fieldId: uuid(3),
        ranges: [{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" }, { from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T08:00:00.000Z" }],
        ifUnbooked: true,
      });
      expect(new Headers((batchPosts(f)[0]![1] as RequestInit).headers).get("idempotency-key")).toBeTruthy();
      expect(f.mock.calls.filter(([u, i]) => String(u).endsWith("/external-events") && (i as RequestInit).method === "POST")).toHaveLength(0);
    });

    test("#103: il batch risponde 409 slot_booked: toast, dialog chiuso, calendario riletto, la selezione resta", async () => {
      const f = stubFetch(handler({ extra: (url, init) => (init?.method === "POST" && url.endsWith("/external-events/batch") ? new Response(JSON.stringify({ error: "slot_booked" }), { status: 409 }) : undefined) }));
      renderApp(<GestoreCalendar />, { route: week });
      const d = await pickTwo();
      const before = calls(f, "/api/gestore/calendar").length;
      fireEvent.click(d.getByRole("button", { name: "Conferma occupazione esterna" }));
      expect(await screen.findByText(BOOKED)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(calls(f, "/api/gestore/calendar").length).toBeGreaterThan(before));
      expect(screen.getByText("Selezione: 2 h")).toBeInTheDocument();
    });

    test("#103: il batch risponde 500: toast generico e il dialog resta aperto", async () => {
      stubFetch(handler({ extra: (url, init) => (init?.method === "POST" && url.endsWith("/external-events/batch") ? new Response(JSON.stringify({ error: "boom" }), { status: 500 }) : undefined) }));
      renderApp(<GestoreCalendar />, { route: week });
      const d = await pickTwo();
      fireEvent.click(d.getByRole("button", { name: "Conferma occupazione esterna" }));
      expect(await screen.findByText("Qualcosa non ha funzionato. Riprova.")).toBeInTheDocument();
      expect(screen.queryByText(BOOKED)).toBeNull();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    test("selezione mista: «Segna chiuso» e «Segna disponibile» agiscono ciascuno sulla propria parte; l'occupazione esterna solo sulle fasce da verificare o aperte", async () => {
      const ev = wide("2026-11-11");
      const f = stubFetch(handler({ events: [ev], closed: ev, extra: (url, init) => (init?.method === "POST" && url.endsWith("/external-events/batch") ? { status: "applied", eventIds: [uuid(60)], conflictBookingIds: [] } : undefined) }));
      renderApp(<GestoreCalendar />, { route: day });
      fireEvent.click(await screen.findByRole("button", { name: /Mer 11 08:00.* Chiuso/ }));
      // solo una fascia chiusa: si può segnare aperta, non chiudere né occupare
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeDisabled();
      // la selezione è un evento solo: «Visualizza» prende il posto di «Registra occupazione esterna» (che sarebbe spento)
      expect(screen.queryByRole("button", { name: "Registra occupazione esterna" })).toBeNull();
      expect(screen.getByRole("link", { name: "Visualizza" })).toBeInTheDocument();
      await clickHour("Mer 11 09:00–10:00 Disponibile");
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Registra occupazione esterna" })).toBeEnabled();
      // il dialogo di chiusura elenca solo la fascia aperta
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      let d = within(await screen.findByRole("dialog"));
      expect(d.getByText("09:00–10:00")).toBeInTheDocument();
      expect(d.queryByText("08:00–09:00")).toBeNull();
      fireEvent.click(d.getByRole("button", { name: "Annulla" }));
      // l'occupazione esterna prende solo la fascia aperta
      fireEvent.click(screen.getByRole("button", { name: "Registra occupazione esterna" }));
      d = within(await screen.findByRole("dialog"));
      fireEvent.click(d.getByRole("button", { name: "Conferma occupazione esterna" }));
      await waitFor(() => expect(calls(f, "/api/gestore/external-events").filter(([, i]) => (i as RequestInit | undefined)?.method === "POST")).toHaveLength(1));
      const post = calls(f, "/api/gestore/external-events").find(([, i]) => (i as RequestInit | undefined)?.method === "POST")!;
      expect(bodyOf(post)).toEqual({ fieldId: uuid(3), ranges: [{ from: "2026-11-11T08:00:00.000Z", to: "2026-11-11T09:00:00.000Z" }], ifUnbooked: true });
    });

    test("giorno con una parte chiusa scelto dall'intestazione: «Segna chiuso» e «Segna disponibile» attivi, nessun «Riapri»; «Segna chiuso» invia l'intero giorno", async () => {
      const ev = wide("2026-11-12");
      const f = stubFetch(handler({ events: [ev], closed: ev }));
      renderApp(<GestoreCalendar />, { route: week });
      const head = await dayHead("Giovedì 12 novembre");
      fireEvent.click(head);
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Riapri" })).toBeNull();
      const fullDay = { from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T09:00:00.000Z" };
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([fullDay]);
    });

    test("giorno chiuso per un solo campo: «Segna disponibile» e «Segna chiuso» restano attivi (la struttura si può chiudere)", async () => {
      const cells = { "2026-11-12T07": { state: "CLOSED", ids: [uuid(30)] }, "2026-11-12T08": { state: "CLOSED", ids: [uuid(30)] } };
      stubFetch(handler({ events: [eventAt("2026-11-12", { endAt: "2026-11-12T09:00:00.000Z" })], cells }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Giovedì 12 novembre"));
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
    });

    test("giorno già chiuso per tutta la struttura: «Segna chiuso» spento, «Segna disponibile» attivo; anche cambiando settimana (vale il valore salvato)", async () => {
      const cells = { "2026-11-12T07": { state: "CLOSED", ids: [uuid(30)] }, "2026-11-12T08": { state: "CLOSED", ids: [uuid(30)] } };
      stubFetch(handler({ events: [wide("2026-11-12")], cells }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Giovedì 12 novembre"));
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
      await dayHead("Giovedì 19 novembre");
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeDisabled();
    });

    test("selezione mista: il dialogo elenca solo il giorno che cambia, e solo quello va nella POST", async () => {
      const cells = { "2026-11-12T07": { state: "CLOSED", ids: [uuid(30)] }, "2026-11-12T08": { state: "CLOSED", ids: [uuid(30)] } };
      const f = stubFetch(handler({ events: [wide("2026-11-12")], cells }));
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Giovedì 12 novembre"));
      fireEvent.click(await dayHead("Venerdì 13 novembre"));
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByText("Venerdì 13 novembre")).toBeInTheDocument();
      expect(d.queryByText("Giovedì 12 novembre")).toBeNull();
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T09:00:00.000Z" }]);
    });

    test("indicatori di riga: giorno «11 NOV», serie dello stesso mese «11–12 NOV», serie a cavallo di due mesi «30 NOV – 1 DIC», fascia l'ora d'inizio (mai «×»)", async () => {
      stubFetch(handler());
      const { unmount } = renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Mercoledì 11 novembre"));
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      let d = within(await screen.findByRole("dialog"));
      expect(d.getByText("11 NOV")).toBeInTheDocument();
      expect(d.queryByText("×")).toBeNull();
      fireEvent.click(d.getByRole("button", { name: "Annulla" }));
      fireEvent.click(await dayHead("Giovedì 12 novembre"));
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      d = within(await screen.findByRole("dialog"));
      expect(d.getByText("11–12 NOV")).toBeInTheDocument();
      unmount();

      stubFetch(handler());
      const month = renderApp(<GestoreCalendar />, { route: `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-30` });
      fireEvent.click(await dayHead("Lunedì 30 novembre"));
      fireEvent.click(await dayHead("Martedì 1 dicembre"));
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      d = within(await screen.findByRole("dialog"));
      expect(d.getByText("30 NOV – 1 DIC")).toBeInTheDocument();
      month.unmount();

      stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: day });
      await clickHour("Mer 11 08:00–09:00 Disponibile");
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      d = within(await screen.findByRole("dialog"));
      expect(d.getByText("08:00–09:00")).toBeInTheDocument();
      expect(d.getAllByText("08:00").length).toBeGreaterThan(0);
    });

    test("cambiando campo i giorni scelti restano: «Segna disponibile» segue il campo mostrato, «Segna chiuso» no", async () => {
      const ev = eventAt("2026-11-12", { endAt: "2026-11-12T09:00:00.000Z" });
      const cells = { "2026-11-12T07": { state: "CLOSED", ids: [ev.id] }, "2026-11-12T08": { state: "CLOSED", ids: [ev.id] } };
      const field2 = { ...field, id: uuid(13), name: "Campo B" };
      const base = handler({ events: [ev], cells });
      stubFetch((url, init) => {
        if (url.includes("/api/gestore/structure")) return { structure, fields: [field, field2], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
        // il campo B è tutto libero
        if (url.includes("/api/gestore/calendar") && url.includes(`fieldId=${uuid(13)}`)) return { ...calendarFor(url), fieldId: uuid(13) };
        return base(url, init);
      });
      renderApp(<GestoreCalendar />, { route: week });
      fireEvent.click(await dayHead("Giovedì 12 novembre"));
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
      fireEvent.change(screen.getByLabelText("Campo"), { target: { value: uuid(13) } });
      await waitFor(() => expect(screen.getByRole("button", { name: /Gio 12 08:00–08:30 Disponibile/ })).toBeInTheDocument());
      expect(screen.getByText("1 giorno intero selezionato")).toBeInTheDocument();
      // il campo B è tutto aperto: niente da aprire
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeEnabled();
    });

    test("«duplicate»: toast «Il calendario è già aggiornato.» chiudendo", async () => {
      const ev = wide("2026-11-12");
      stubFetch(handler({ events: [ev], closed: ev, closePost: () => ({ status: "duplicate", conflictBookingIds: [] }), reopenPost: () => ({ status: "duplicate" }) }));
      renderApp(<GestoreCalendar />, { route: week });
      const head = await dayHead("Giovedì 12 novembre");
      fireEvent.click(head);
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      expect(await screen.findByText("Il calendario è già aggiornato.")).toBeInTheDocument();
      expect(screen.queryByText("Struttura chiusa.")).toBeNull();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    test("evento chiuso su più giorni senza essere un giorno intero (dati vecchi): il dettaglio dice entrambi i giorni", async () => {
      const { GestoreEventDetail } = await import("./EventDetail");
      const ev = eventAt("2026-11-12", { endAt: "2026-11-13T09:00:00.000Z" });
      stubFetch(handler({ events: [ev] }));
      renderApp(<GestoreEventDetail />, { route: `/eventi/${ev.id}?campo=${uuid(3)}&giorno=2026-11-12`, path: "/eventi/:id" });
      expect(await screen.findByText("12 novembre · 08:00 – 13 novembre · 10:00")).toBeInTheDocument();
    });

    test("intervalli già finiti non si inviano né si contano", async () => {
      vi.setSystemTime(new Date("2026-11-11T08:30:00.000Z"));
      const ev = wide("2026-11-11");
      const f = stubFetch(handler({ events: [ev], closed: ev }));
      renderApp(<GestoreCalendar />, { route: day });
      // la fascia chiusa è finita: si seleziona (per «Visualizza») ma né «Segna disponibile» né «Segna chiuso» la prendono
      const closedCell = await screen.findByRole("button", { name: /Mer 11 08:00.* Chiuso/ });
      fireEvent.click(closedCell);
      expect(closedCell).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Segna chiuso" })).toBeDisabled();
      expect(screen.getByText("Mer 11 · 08:00–09:00")).toBeInTheDocument();
      // una mezz'ora finita e una no: solo la seconda va nella POST
      await clickHour("Mer 11 09:00–10:00 Disponibile");
      fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
      const d = within(await screen.findByRole("dialog"));
      await d.findByText("Nessuna prenotazione in questi orari.");
      fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
      await screen.findByText("Struttura chiusa.");
      expect(bodyOf(closurePost(f)).ranges).toEqual([{ from: "2026-11-11T08:30:00.000Z", to: "2026-11-11T09:00:00.000Z" }]);
    });

    describe("giorno parziale (slot esclusi da un giorno selezionato)", () => {
      const ranges = (f: ReturnType<typeof stubFetch>) => bodyOf(closurePost(f)).ranges;
      const confirmClose = async () => {
        fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
        const d = within(await screen.findByRole("dialog"));
        await d.findByText("Nessuna prenotazione in questi orari.");
        return d;
      };

      test("escludere uno slot: intestazione «mixed», durata delle mezz'ore rimaste, suggerimento sostituito; la POST invia le fasce rimaste", async () => {
        const f = stubFetch(handler());
        renderApp(<GestoreCalendar />, { route: week });
        const head = await dayHead("Giovedì 12 novembre");
        fireEvent.click(head);
        expect(screen.getByText("1 giorno intero selezionato")).toBeInTheDocument();
        await clickHour("Gio 12 08:00–09:00 Disponibile");
        expect(head).toHaveAttribute("aria-pressed", "mixed");
        // restano le due mezz'ore delle 09:00
        expect(screen.getByText("Selezione: 1 h")).toBeInTheDocument();
        expect(screen.queryByText("1 giorno intero selezionato")).toBeNull();
        expect(screen.getByText("Tocca una mezz'ora di un giorno selezionato per escluderla. «Segna disponibile» vale solo per questo campo. Con «Segna chiuso» scegli se chiudere solo questo campo o tutta la struttura.")).toBeInTheDocument();
        expect(screen.queryByText(/oppure tocca un giorno per selezionarlo tutto/)).toBeNull();
        const cell = screen.getByRole("button", { name: "Gio 12 08:00–08:30 Disponibile" });
        expect(cell).toHaveAttribute("aria-pressed", "false");
        const d = await confirmClose();
        // una fascia come tutte le altre: niente «Tutto il giorno», niente cenno agli slot esclusi
        expect(d.getByText("Giovedì 12 novembre")).toBeInTheDocument();
        expect(d.getByText("09:00–10:00")).toBeInTheDocument();
        expect(d.queryByText("Tutto il giorno")).toBeNull();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([{ from: "2026-11-12T08:00:00.000Z", to: "2026-11-12T09:00:00.000Z" }]);
      });

      test("escludere una cella prenotata: non apre il dettaglio e la POST non la contiene", async () => {
        const f = stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) } } }));
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Giovedì 12 novembre"));
        const booked = screen.getByRole("button", { name: /Gio 12 08:00/ });
        expect(booked).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(booked);
        // la pagina della prenotazione non si apre: la cella è solo fuori dal giorno
        expect(screen.queryByText("PAGINA PRENOTAZIONE")).toBeNull();
        expect(booked).toHaveAttribute("aria-pressed", "false");
        const d = await confirmClose();
        expect(d.getByText("09:00–10:00")).toBeInTheDocument();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([{ from: "2026-11-12T08:00:00.000Z", to: "2026-11-12T09:00:00.000Z" }]);
      });

      test("escludere una cella di una prenotazione esclude tutte le sue celle del giorno; un secondo tocco le rimette", async () => {
        stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } }, hours: [["07", "08"], ["08", "09"], ["09", "10"]] }));
        renderApp(<GestoreCalendar />, { route: week });
        const head = await dayHead("Giovedì 12 novembre");
        fireEvent.click(head);
        // la prenotazione è un blocco solo, su tutte le sue celle del giorno
        const a = screen.getByRole("button", { name: /Gio 12 08:00–10:00/ });
        expect(a).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(a);
        expect(a).toHaveAttribute("aria-pressed", "false");
        expect(head).toHaveAttribute("aria-pressed", "mixed");
        expect(screen.getByText("Selezione: 1 h")).toBeInTheDocument();
        fireEvent.click(a);
        expect(a).toHaveAttribute("aria-pressed", "true");
        expect(head).toHaveAttribute("aria-pressed", "true");
      });

      test("giorno con la prenotazione come unico contenuto vivo: escluderla toglie il giorno dalla selezione", async () => {
        stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } } }));
        renderApp(<GestoreCalendar />, { route: week });
        const head = await dayHead("Giovedì 12 novembre");
        fireEvent.click(head);
        fireEvent.click(screen.getByRole("button", { name: /Gio 12 08:00/ }));
        expect(head).toHaveAttribute("aria-pressed", "false");
        expect(screen.queryByText(/giorno intero|giorni interi/)).toBeNull();
      });

      test("prenotazione in corso dentro un giorno selezionato: escluderla toglie solo la parte viva, la finita resta com'è", async () => {
        vi.setSystemTime(new Date("2026-11-12T08:30:00.000Z"));
        stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T08": { state: "BOOKED", booking: uuid(9) } }, hours: [["07", "08"], ["08", "09"], ["09", "10"]] }));
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Giovedì 12 novembre"));
        // un blocco solo: la parte finita non conta, la parte viva (dopo le 09:30) esce dal giorno
        const blk = screen.getByRole("button", { name: /Gio 12 08:00–10:00/ });
        expect(blk).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(blk);
        expect(blk).toHaveAttribute("aria-pressed", "false");
        expect(screen.getByText("Selezione: 1 h")).toBeInTheDocument();
      });

      test("prenotazione esclusa dal giorno: «Segna chiuso» non ha nessuno dei suoi due intervalli", async () => {
        const f = stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-12T09": { state: "BOOKED", booking: uuid(9) } }, hours: [["07", "08"], ["08", "09"], ["09", "10"]] }));
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Giovedì 12 novembre"));
        fireEvent.click(screen.getByRole("button", { name: /Gio 12 08:00/ }));
        const d = await confirmClose();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([{ from: "2026-11-12T08:00:00.000Z", to: "2026-11-12T09:00:00.000Z" }]);
      });

      test("la cella prenotata lasciata dentro il giorno sta nella fascia: l'anteprima la elenca", async () => {
        const f = stubFetch(handler({ cells: { "2026-11-12T07": { state: "BOOKED" } }, bookings: [booking9] }));
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Giovedì 12 novembre"));
        // si esclude l'altra cella: la fascia rimasta è quella con la prenotazione
        await clickHour("Gio 12 09:00–10:00 Disponibile");
        fireEvent.click(screen.getByRole("button", { name: "Segna chiuso" }));
        const d = within(await screen.findByRole("dialog"));
        expect(await d.findByText(/CC-9/)).toBeInTheDocument();
        const preview = f.mock.calls.find(([u]) => String(u).endsWith("/closures/preview"))!;
        expect(bodyOf(preview).ranges).toEqual([{ from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" }]);
      });

      test("tocco sull'intestazione «mixed»: giorno intero di nuovo; un secondo tocco lo toglie", async () => {
        stubFetch(handler());
        renderApp(<GestoreCalendar />, { route: week });
        const head = await dayHead("Giovedì 12 novembre");
        fireEvent.click(head);
        const cell = screen.getByRole("button", { name: "Gio 12 08:00–08:30 Disponibile" });
        fireEvent.click(cell);
        expect(head).toHaveAttribute("aria-pressed", "mixed");
        fireEvent.click(head);
        expect(head).toHaveAttribute("aria-pressed", "true");
        expect(cell).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByText("1 giorno intero selezionato")).toBeInTheDocument();
        fireEvent.click(head);
        expect(head).toHaveAttribute("aria-pressed", "false");
        expect(screen.queryByText("1 giorno intero selezionato")).toBeNull();
      });

      test("escluse tutte le fasce, il giorno esce dalla selezione", async () => {
        stubFetch(handler());
        renderApp(<GestoreCalendar />, { route: week });
        const head = await dayHead("Giovedì 12 novembre");
        fireEvent.click(head);
        await clickHour("Gio 12 08:00–09:00 Disponibile");
        expect(head).toHaveAttribute("aria-pressed", "mixed");
        await clickHour("Gio 12 09:00–10:00 Disponibile");
        expect(head).toHaveAttribute("aria-pressed", "false");
        expect(screen.queryByText(/giorno intero|giorni interi/)).toBeNull();
        expect(screen.queryByRole("button", { name: "Segna chiuso" })).toBeNull();
      });

      test("le esclusioni sopravvivono al cambio di settimana; gli slot rimasti si contano anche fuori vista", async () => {
        const f = stubFetch(handler());
        renderApp(<GestoreCalendar />, { route: week });
        const head = await dayHead("Giovedì 12 novembre");
        fireEvent.click(head);
        await clickHour("Gio 12 08:00–09:00 Disponibile");
        fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
        await screen.findByRole("button", { name: "Gio 19 08:00–08:30 Disponibile" });
        expect(screen.getByText("Selezione: 1 h")).toBeInTheDocument();
        // fuori vista torna il suggerimento della vista
        expect(screen.getByText("Tocca le mezz'ore da selezionare, oppure un giorno per selezionarlo tutto. Per selezionarne più insieme, tieni premuto e trascina. «Segna disponibile» vale solo per questo campo. Con «Segna chiuso» scegli se chiudere solo questo campo o tutta la struttura.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Precedente" }));
        expect(await dayHead("Giovedì 12 novembre")).toHaveAttribute("aria-pressed", "mixed");
        expect(screen.getByRole("button", { name: "Gio 12 08:00–08:30 Disponibile" })).toHaveAttribute("aria-pressed", "false");
        const d = await confirmClose();
        expect(d.getByText("09:00–10:00")).toBeInTheDocument();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([{ from: "2026-11-12T08:00:00.000Z", to: "2026-11-12T09:00:00.000Z" }]);
      });

      test("con «adesso» dentro una fascia, la mezz'ora in corso parte dal suo inizio: non da «adesso»", async () => {
        vi.setSystemTime(new Date("2026-11-11T07:30:00.000Z"));
        const f = stubFetch(handler());
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Mercoledì 11 novembre"));
        await clickHour("Mer 11 09:00–10:00 Disponibile");
        const d = await confirmClose();
        // la prima mezz'ora è finita; la seconda (07:30–08:00 UTC) parte dal suo inizio
        expect(d.getByText("08:30–09:00")).toBeInTheDocument();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([{ from: "2026-11-11T07:30:00.000Z", to: "2026-11-11T08:00:00.000Z" }]);
      });

      const three = [["07", "08"], ["08", "09"], ["09", "10"]] as const;

      test("tre fasce, la prima già finita: si salta la finita e la mezz'ora in corso parte dal suo inizio", async () => {
        vi.setSystemTime(new Date("2026-11-11T08:30:00.000Z"));
        const f = stubFetch(handler({ hours: three }));
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Mercoledì 11 novembre"));
        await clickHour("Mer 11 10:00–11:00 Disponibile");
        const d = await confirmClose();
        expect(d.getByText("09:30–10:00")).toBeInTheDocument();
        expect(d.queryByText("08:00–09:00")).toBeNull();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([{ from: "2026-11-11T08:30:00.000Z", to: "2026-11-11T09:00:00.000Z" }]);
      });

      test("escludere una fascia in mezzo dà due fasce", async () => {
        const f = stubFetch(handler({ hours: three }));
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Giovedì 12 novembre"));
        await clickHour("Gio 12 09:00–10:00 Disponibile");
        const d = await confirmClose();
        expect(d.getByText("08:00–09:00")).toBeInTheDocument();
        expect(d.getByText("10:00–11:00")).toBeInTheDocument();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([
          { from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" },
          { from: "2026-11-12T09:00:00.000Z", to: "2026-11-12T10:00:00.000Z" },
        ]);
      });

      test("intero + parziale + interi di fila: i due interi adiacenti si uniscono, il parziale resta a parte", async () => {
        const f = stubFetch(handler());
        renderApp(<GestoreCalendar />, { route: week });
        for (const n of ["Mercoledì 11 novembre", "Giovedì 12 novembre", "Venerdì 13 novembre", "Sabato 14 novembre"]) fireEvent.click(await dayHead(n));
        await clickHour("Gio 12 08:00–09:00 Disponibile");
        const d = await confirmClose();
        expect(d.getByText("Mercoledì 11 novembre")).toBeInTheDocument();
        expect(d.getByText("Giovedì 12 novembre")).toBeInTheDocument();
        expect(d.getByText("09:00–10:00")).toBeInTheDocument();
        expect(d.getByText("13 novembre – 14 novembre")).toBeInTheDocument();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([
          { from: "2026-11-11T07:00:00.000Z", to: "2026-11-11T09:00:00.000Z" },
          { from: "2026-11-12T08:00:00.000Z", to: "2026-11-12T09:00:00.000Z" },
          { from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T09:00:00.000Z" },
          { from: "2026-11-14T07:00:00.000Z", to: "2026-11-14T09:00:00.000Z" },
        ]);
      });

      test("giorno parziale fuori vista: «Segna chiuso» dalla settimana dopo mostra le sue fasce e le invia", async () => {
        const f = stubFetch(handler({ hours: three }));
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Giovedì 12 novembre"));
        await clickHour("Gio 12 09:00–10:00 Disponibile");
        fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
        await screen.findByRole("button", { name: "Gio 19 08:00–08:30 Disponibile" });
        const d = await confirmClose();
        expect(d.getAllByText("Giovedì 12 novembre")).toHaveLength(2);
        expect(d.getByText("08:00–09:00")).toBeInTheDocument();
        expect(d.getByText("10:00–11:00")).toBeInTheDocument();
        expect(d.queryByText("Tutto il giorno")).toBeNull();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([
          { from: "2026-11-12T07:00:00.000Z", to: "2026-11-12T08:00:00.000Z" },
          { from: "2026-11-12T09:00:00.000Z", to: "2026-11-12T10:00:00.000Z" },
        ]);
      });

      test("un giorno parziale interrompe l'unione dei giorni di fila", async () => {
        const f = stubFetch(handler());
        renderApp(<GestoreCalendar />, { route: week });
        fireEvent.click(await dayHead("Giovedì 12 novembre"));
        fireEvent.click(await dayHead("Venerdì 13 novembre"));
        await clickHour("Gio 12 08:00–09:00 Disponibile");
        expect(screen.getByText("Selezione: 3 h")).toBeInTheDocument();
        const d = await confirmClose();
        expect(d.getByText("Giovedì 12 novembre")).toBeInTheDocument();
        expect(d.getByText("09:00–10:00")).toBeInTheDocument();
        expect(d.getByText("Venerdì 13 novembre")).toBeInTheDocument();
        expect(d.getByText("Tutto il giorno")).toBeInTheDocument();
        expect(d.queryByText(/12 novembre –/)).toBeNull();
        fireEvent.click(d.getByRole("button", { name: "Conferma chiusura" }));
        await screen.findByText("Struttura chiusa.");
        expect(ranges(f)).toEqual([
          { from: "2026-11-12T08:00:00.000Z", to: "2026-11-12T09:00:00.000Z" },
          { from: "2026-11-13T07:00:00.000Z", to: "2026-11-13T09:00:00.000Z" },
        ]);
      });

      test("«Segna disponibile» con un giorno parziale: attivo solo se tra le fasce rimaste c'è qualcosa da aprire", async () => {
        const ev = eventAt("2026-11-12", { structureWide: true, wholeDay: false, endAt: "2026-11-12T08:00:00.000Z" });
        stubFetch(handler({ events: [ev], closed: ev }));
        renderApp(<GestoreCalendar />, { route: week });
        const head = await dayHead("Giovedì 12 novembre");
        fireEvent.click(head);
        expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
        // si esclude la fascia chiusa: nelle rimaste c'è solo uno slot già aperto
        fireEvent.click(screen.getByRole("button", { name: /Gio 12 08:00.* Chiuso/ }));
        expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeDisabled();
        // si rimette dentro e si esclude l'altra: resta la fascia chiusa
        fireEvent.click(screen.getByRole("button", { name: /Gio 12 08:00.* Chiuso/ }));
        await clickHour("Gio 12 09:00–10:00 Disponibile");
        expect(screen.getByRole("button", { name: "Segna disponibile" })).toBeEnabled();
      });
    });

    test("giorno finito: l'intestazione non si può usare", async () => {
      vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z"));
      stubFetch(handler());
      renderApp(<GestoreCalendar />, { route: week });
      const head = await dayHead("Mercoledì 11 novembre");
      await waitFor(() => expect(head).toHaveAttribute("aria-disabled", "true"));
      fireEvent.click(head);
      expect(head).toHaveAttribute("aria-pressed", "false");
      expect(screen.queryByRole("button", { name: "Segna chiuso" })).toBeNull();
    });
  });

  test("prenotazione annullata da una chiusura: «Annullata per chiusura: Ferie» e cronologia «Chiusura · Ferie»", async () => {
    const b = { id: uuid(7), code: "CC-1", status: "CANCELLED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], notes: [], timeline: [{ type: "booking.conflict.reported", at: "2026-11-10T10:00:00.000Z" }] };
    for (const [details, line, tl] of [["Ferie", "Annullata per chiusura: Ferie", "Chiusura · Ferie"], [null, "Annullata per chiusura", "Chiusura"]] as const) {
      stubFetch((url) => (url.includes("/api/me") ? me("gestore") : url.includes(`/api/gestore/bookings/${b.id}`) ? { booking: { ...b, cancellation: { by: "system", reason: "conflict", structureReason: { code: "closure", details, fromClosure: true } } } } : undefined));
      const { unmount } = renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${b.id}`, path: "/dettaglio/:id" });
      expect(await screen.findByText(line)).toBeInTheDocument();
      expect(screen.getAllByText(tl).length).toBeGreaterThan(0);
      unmount();
    }
  });

  test("«Chiusura» segnalata dal gestore (fromClosure falso): resta «Annullata dopo la tua segnalazione», non il testo della chiusura", async () => {
    const b = { id: uuid(7), code: "CC-1", status: "CANCELLED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], notes: [], timeline: [{ type: "booking.conflict.reported", at: "2026-11-10T10:00:00.000Z" }] };
    stubFetch((url) => (url.includes("/api/me") ? me("gestore") : url.includes(`/api/gestore/bookings/${b.id}`) ? { booking: { ...b, cancellation: { by: "system", reason: "conflict", structureReason: { code: "closure", details: null, fromClosure: false } } } } : undefined));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${b.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByText("Annullata dopo la tua segnalazione: Chiusura")).toBeInTheDocument();
    expect(screen.queryByText("Annullata per chiusura")).toBeNull();
  });
  describe("«Segna disponibile» (Trello #103)", () => {
    const day = `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-11`;
    // «07» è l'ora piena, «07:30» la mezz'ora (UTC)
    const iso = (d: string, h: string) => `${d}T${h.includes(":") ? h : `${h}:00`}:00.000Z`;
    /** Intervalli [inizio, fine] di «Segna disponibile»: uno per tratto continuo di mezz'ore dello stesso giorno. */
    const spec = (...ranges: Array<[string, string]>) => ({ kind: "multi", structureId: uuid(2), slots: ranges.map(([startAt, endAt]) => ({ fieldId: uuid(3), startAt, endAt })), overwrite: true });
    const pv = (over: Record<string, unknown> = {}) => ({ included: 1, excluded: 0, slots: [], previewToken: "tok-1", bookings: 0, ...over });
    const created = (over: Record<string, unknown> = {}) => ({ delegationId: uuid(9), status: "applied", preview: pv(), cancelledBookingIds: [], ...over });
    type Opts = { cells?: Record<string, { state: string; ids?: string[]; booking?: string; moveHold?: { bookingId: string; requestedBy: string }; movePending?: string }>; events?: Ev[]; preview?: () => unknown; post?: (init?: RequestInit) => unknown; hours?: ReadonlyArray<readonly [string, string]> };
    const api = (o: Opts = {}): Handler =>
      handler({
        cells: o.cells,
        events: o.events,
        hours: o.hours,
        extra: (url, init) => {
          if (init?.method === "POST" && url.endsWith("/api/gestore/delegations/preview")) return o.preview ? o.preview() : pv();
          if (init?.method === "POST" && url.endsWith("/api/gestore/delegations")) return o.post ? o.post(init) : created();
          return undefined;
        },
      });
    const previews = (f: ReturnType<typeof stubFetch>) => f.mock.calls.filter(([u]) => String(u).endsWith("/delegations/preview"));
    const posts = (f: ReturnType<typeof stubFetch>) => f.mock.calls.filter(([u, i]) => String(u).endsWith("/api/gestore/delegations") && (i as RequestInit).method === "POST");
    const keyOf = (c: unknown[]) => ((c[1] as RequestInit).headers as Record<string, string>)["Idempotency-Key"];
    const err = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });
    const open = () => screen.getByRole("button", { name: "Segna disponibile" });
    const GENERIC = "Qualcosa non ha funzionato. Riprova.";
    const unknown = { "2026-11-11T07": { state: "UNKNOWN" }, "2026-11-11T08": { state: "UNKNOWN" } };
    const cell = (hh: string) => screen.findByRole("button", { name: new RegExp(`Mer 11 ${hh}`) });
    const pickOne = async (hh = "08:00") => fireEvent.click(await cell(hh));

    test("senza prenotazioni apre subito, senza dialogo: anteprima con overwrite, poi POST con il codice e la chiave; toast «Orari segnati disponibili»; selezione svuotata", async () => {
      const f = stubFetch(api({ cells: unknown }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      expect(await screen.findByText("Orari segnati disponibili")).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      // una sola mezz'ora si manda così com'è, senza avvisi
      expect(bodyOf(previews(f)[0]!)).toEqual(spec([iso("2026-11-11", "07"), iso("2026-11-11", "07:30")]));
      expect(posts(f)).toHaveLength(1);
      expect(bodyOf(posts(f)[0]!)).toEqual({ ...spec([iso("2026-11-11", "07"), iso("2026-11-11", "07:30")]), previewToken: "tok-1" });
      expect(keyOf(posts(f)[0]!)).toBeTruthy();
      expect(screen.getByRole("button", { name: /Mer 11 08:00/ })).toHaveAttribute("aria-pressed", "false");
    });

    test("prenotazione su due ore, toccata una volta: la selezione prende tutto il blocco, «Segna disponibile» lo invia come un intervallo solo e il dialogo parla di prenotazioni", async () => {
      const f = stubFetch(api({ cells: { "2026-11-11T07": { state: "BOOKED", booking: uuid(9) }, "2026-11-11T08": { state: "BOOKED", booking: uuid(9) } }, preview: () => pv({ bookings: 1 }) }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne("08:00");
      fireEvent.click(open());
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByRole("alert")).toHaveTextContent("Sei sicuro? Ci sono dei campi prenotati negli orari selezionati.");
      // il client manda le celle della prenotazione come un intervallo solo; le prenotazioni le conta il server (qui solo il mock risponde «1»)
      expect(bodyOf(previews(f)[0]!)).toEqual(spec([iso("2026-11-11", "07"), iso("2026-11-11", "09")]));
    });

    test("più orari: «Orari segnati disponibili»", async () => {
      stubFetch(api({ cells: unknown, preview: () => pv({ included: 2 }), post: () => created({ preview: pv({ included: 2 }) }) }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne("08:00");
      await pickOne("09:00");
      fireEvent.click(open());
      expect(await screen.findByText("Orari segnati disponibili")).toBeInTheDocument();
    });

    test("il focus torna su «Segna disponibile» dopo «Annulla»; dopo un'apertura (diretta o dal dialogo) va al titolo del Calendario", async () => {
      const title = () => screen.getByRole("heading", { level: 1 });
      stubFetch(api({ cells: unknown, preview: () => pv({ bookings: 1 }) }));
      const first = renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Annulla" }));
      await waitFor(() => expect(document.activeElement).toBe(open()));
      fireEvent.click(open());
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Conferma disponibilità" }));
      await screen.findByText(/Orari segnati disponibili/);
      await waitFor(() => expect(document.activeElement).toBe(title()));
      first.unmount();
      vi.unstubAllGlobals();
      stubFetch(api({ cells: unknown }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      await screen.findByText("Orari segnati disponibili");
      await waitFor(() => expect(document.activeElement).toBe(title()));
    });

    test("con prenotazioni: dialogo con la sola frase di conferma, nessun elenco; «Annulla» non scrive e tiene la selezione", async () => {
      const f = stubFetch(api({ cells: unknown, preview: () => pv({ bookings: 2 }) }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByRole("heading", { name: "Segna disponibile" })).toBeInTheDocument();
      expect(d.getByRole("alert")).toHaveTextContent("Sei sicuro? Ci sono dei campi prenotati negli orari selezionati.");
      expect(d.queryByText(/slot da segnare|Vale solo per|può prenotarl/)).toBeNull();
      expect(posts(f)).toHaveLength(0);
      fireEvent.click(d.getByRole("button", { name: "Annulla" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(posts(f)).toHaveLength(0);
      expect(screen.getByRole("button", { name: /Mer 11 08:00/ })).toHaveAttribute("aria-pressed", "true");
    });

    test("con prenotazioni: «Conferma disponibilità» manda il codice e il toast dice quante sono annullate (plurale e singolare)", async () => {
      for (const [ids, text] of [
        [[uuid(41), uuid(42)], "Orari segnati disponibili. 2 prenotazioni annullate."],
        [[uuid(41)], "Orari segnati disponibili. 1 prenotazione annullata."],
      ] as const) {
        const f = stubFetch(api({ cells: unknown, preview: () => pv({ included: 2, bookings: ids.length, previewToken: "tok-b" }), post: () => created({ preview: pv({ included: 2 }), cancelledBookingIds: ids }) }));
        const { unmount } = renderApp(<GestoreCalendar />, { route: day });
        await pickOne("08:00");
        await pickOne("09:00");
        fireEvent.click(open());
        fireEvent.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Conferma disponibilità" }));
        expect(await screen.findByText(text)).toBeInTheDocument();
        expect(bodyOf(posts(f)[0]!)).toEqual({ ...spec([iso("2026-11-11", "07"), iso("2026-11-11", "07:30")], [iso("2026-11-11", "08"), iso("2026-11-11", "08:30")]), previewToken: "tok-b" });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        unmount();
        vi.unstubAllGlobals();
      }
    });

    test("409 preview_changed e preview_required: «Le prenotazioni sono cambiate. Conferma di nuovo.», anteprima riletta, conferma spenta mentre si legge, nuova chiave e nuovo codice; l'avviso segue le prenotazioni", async () => {
      for (const code of ["preview_changed", "preview_required"]) {
        let bookings = 1;
        let token = "tok-1";
        let answer: ((r: Response) => void) | null = null;
        let hold = false;
        let first = true;
        const f = stubFetch(
          api({
            cells: unknown,
            preview: () => {
              if (first) {
                first = false;
                return pv({ bookings, previewToken: token });
              }
              return hold ? new Promise<Response>((res) => (answer = res)) : pv({ bookings, previewToken: token });
            },
            post: () => (posts(f).length === 1 ? err(409, code) : created()),
          }),
        );
        const { unmount } = renderApp(<GestoreCalendar />, { route: day });
        await pickOne();
        fireEvent.click(open());
        const d = within(await screen.findByRole("dialog"));
        expect(d.getByRole("alert")).toBeInTheDocument();
        // le prenotazioni passano da 1 a 0 mentre l'anteprima si rilegge
        bookings = 0;
        token = "tok-2";
        hold = true;
        fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
        expect(await d.findByText("Le prenotazioni sono cambiate. Conferma di nuovo.")).toBeInTheDocument();
        await waitFor(() => expect(answer).not.toBeNull());
        expect(d.getByRole("button", { name: "Conferma disponibilità" })).toBeDisabled();
        await act(async () => answer!(new Response(JSON.stringify(pv({ bookings, previewToken: token })), { status: 200 })));
        await waitFor(() => expect(d.getByRole("button", { name: "Conferma disponibilità" })).toBeEnabled());
        expect(d.queryByRole("alert")).toBeNull();
        fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
        await waitFor(() => expect(posts(f)).toHaveLength(2));
        expect(keyOf(posts(f)[0]!)).not.toBe(keyOf(posts(f)[1]!));
        expect(bodyOf(posts(f)[1]!).previewToken).toBe("tok-2");
        unmount();
        vi.unstubAllGlobals();
      }
    });

    test("0 → 1 prenotazioni dopo il 409: l'avviso compare", async () => {
      let bookings = 1;
      let first = true;
      const f = stubFetch(api({ cells: unknown, preview: () => { if (first) { first = false; return pv({ bookings: 1 }); } return pv({ bookings }); }, post: () => err(409, "preview_changed") }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      const d = within(await screen.findByRole("dialog"));
      bookings = 3;
      fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
      await d.findByText("Le prenotazioni sono cambiate. Conferma di nuovo.");
      await waitFor(() => expect(previews(f).length).toBeGreaterThan(1));
      expect(d.getByRole("alert")).toHaveTextContent("Sei sicuro?");
    });

    test("errore di rete poi nuovo tocco: la stessa chiave; 409 key_reused: chiave nuova e «Qualcosa non ha funzionato.»", async () => {
      let n = 0;
      const f = stubFetch(api({ cells: unknown, post: () => (++n === 1 ? Promise.reject(new TypeError("network")) : created()) }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      expect(await screen.findByText(GENERIC)).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(open()).toBeEnabled());
      fireEvent.click(open());
      await waitFor(() => expect(posts(f)).toHaveLength(2));
      expect(keyOf(posts(f)[0]!)).toBe(keyOf(posts(f)[1]!));
    });

    test("nel dialogo: 409 key_reused → chiave nuova e toast generico; errore di rete → stessa chiave", async () => {
      let n = 0;
      const f = stubFetch(api({ cells: unknown, preview: () => pv({ bookings: 1 }), post: () => (++n === 1 ? err(409, "key_reused") : n === 2 ? Promise.reject(new TypeError("network")) : created()) }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      const d = within(await screen.findByRole("dialog"));
      fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
      await waitFor(() => expect(posts(f)).toHaveLength(1));
      expect(await screen.findByText(GENERIC)).toBeInTheDocument();
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma disponibilità" })).toBeEnabled());
      fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
      await waitFor(() => expect(posts(f)).toHaveLength(2));
      expect(keyOf(posts(f)[0]!)).not.toBe(keyOf(posts(f)[1]!));
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma disponibilità" })).toBeEnabled());
      fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
      await waitFor(() => expect(posts(f)).toHaveLength(3));
      expect(keyOf(posts(f)[1]!)).toBe(keyOf(posts(f)[2]!));
    });

    test("nulla da aprire: toast «Nessun orario da segnare disponibile.» e nessuna scrittura (anteprima con included 0 o 422 nothing_to_open); 422 nothing_to_open sulla POST", async () => {
      for (const preview of [() => pv({ included: 0 }), () => err(422, "nothing_to_open")]) {
        const f = stubFetch(api({ cells: unknown, preview }));
        const { unmount } = renderApp(<GestoreCalendar />, { route: day });
        await pickOne();
        fireEvent.click(open());
        expect(await screen.findByText("Nessun orario da segnare disponibile.")).toBeInTheDocument();
        expect(posts(f)).toHaveLength(0);
        expect(screen.queryByRole("dialog")).toBeNull();
        unmount();
        vi.unstubAllGlobals();
      }
      // la POST risponde nothing_to_open: toast, selezione tenuta
      stubFetch(api({ cells: unknown, post: () => err(422, "nothing_to_open") }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      expect(await screen.findByText("Nessun orario da segnare disponibile.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Mer 11 08:00/ })).toHaveAttribute("aria-pressed", "true");
    });

    test("nel dialogo: 422 nothing_to_open chiude il dialogo con il toast e tiene la selezione; altri errori: toast generico e dialogo aperto", async () => {
      let code = "nothing_to_open";
      stubFetch(api({ cells: unknown, preview: () => pv({ bookings: 1 }), post: () => err(code === "boom" ? 500 : 422, code) }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      let d = within(await screen.findByRole("dialog"));
      code = "boom";
      fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
      expect(await screen.findByText(GENERIC)).toBeInTheDocument();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      code = "nothing_to_open";
      await waitFor(() => expect(d.getByRole("button", { name: "Conferma disponibilità" })).toBeEnabled());
      d = within(screen.getByRole("dialog"));
      fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
      expect(await screen.findByText("Nessun orario da segnare disponibile.")).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByRole("button", { name: /Mer 11 08:00/ })).toHaveAttribute("aria-pressed", "true");
    });

    test("pulsante: attivo con uno slot chiuso (anche di tutta la struttura), occupato, prenotato o da verificare; spento con soli slot aperti o senza selezione", async () => {
      const own = eventAt("2026-11-11", { id: uuid(31), kind: "busy", source: "gestore" });
      const wideEv = eventAt("2026-11-11", { id: uuid(32), structureWide: true, startAt: iso("2026-11-11", "08"), endAt: iso("2026-11-11", "09") });
      const cells = {
        "2026-11-11T07": { state: "UNKNOWN" },
        "2026-11-11T08": { state: "CLOSED", ids: [wideEv.id] },
        "2026-11-12T07": { state: "EXTERNAL_BUSY", ids: [own.id] },
        "2026-11-12T08": { state: "BOOKED", booking: uuid(9) },
      };
      stubFetch(api({ cells, events: [own, wideEv] }));
      renderApp(<GestoreCalendar />, { route: day });
      expect(await screen.findByRole("button", { name: /Gio 12 08:00/ })).toBeInTheDocument();
      const noBar = () => expect(screen.queryByRole("button", { name: "Segna disponibile" })).toBeNull();
      noBar();
      for (const name of [/Mer 11 08:00–08:30 Da verificare/, /Mer 11 09:00–10:00 Chiuso/, /Gio 12 08:00–09:00 Esterno/, /Gio 12 09:00/, /Ven 13 08:00–08:30 Disponibile/]) {
        const c = screen.getByRole("button", { name });
        fireEvent.click(c);
        if (/Disponibile/.test(String(name))) expect(open()).toBeDisabled();
        else expect(open()).toBeEnabled();
        fireEvent.click(c);
        noBar();
      }
    });

    test("mezz'ore in corso o finite: una finita non si sceglie, una in corso non basta, e nessuna delle due è inviata", async () => {
      vi.setSystemTime(new Date("2026-11-11T07:40:00.000Z"));
      const f = stubFetch(api({ cells: unknown }));
      renderApp(<GestoreCalendar />, { route: day });
      // 07:00–07:30Z è finita: non si sceglie, nessuna barra
      await pickOne("08:00");
      expect(screen.queryByRole("button", { name: "Segna disponibile" })).toBeNull();
      // 07:30–08:00Z è in corso: si sceglie, ma da sola non basta
      await pickOne("08:30");
      expect(open()).toBeDisabled();
      await pickOne("09:00");
      expect(open()).toBeEnabled();
      fireEvent.click(open());
      await waitFor(() => expect(posts(f)).toHaveLength(1));
      expect(bodyOf(posts(f)[0]!).slots).toEqual([{ fieldId: uuid(3), startAt: iso("2026-11-11", "08"), endAt: iso("2026-11-11", "08:30") }]);
    });

    test("giorno intero: tutti gli slot del campo in vista, anche quelli già aperti", async () => {
      const f = stubFetch(api({ cells: { "2026-11-12T07": { state: "UNKNOWN" } }, preview: () => pv({ included: 2 }), post: () => created({ preview: pv({ included: 2 }) }) }));
      renderApp(<GestoreCalendar />, { route: day });
      fireEvent.click(await screen.findByRole("button", { name: "Giovedì 12 novembre: tutto il giorno" }));
      fireEvent.click(open());
      await waitFor(() => expect(posts(f)).toHaveLength(1));
      // le quattro mezz'ore del giorno sono un intervallo solo
      expect(bodyOf(previews(f)[0]!)).toEqual(spec([iso("2026-11-12", "07"), iso("2026-11-12", "09")]));
      expect(await screen.findByText("Orari segnati disponibili")).toBeInTheDocument();
    });

    test("giorno parziale: gli slot esclusi non partono; giorno in corso: gli slot già iniziati non partono", async () => {
      vi.setSystemTime(new Date("2026-11-11T07:30:00.000Z"));
      const f = stubFetch(api({ cells: { "2026-11-12T07": { state: "UNKNOWN" }, "2026-11-12T08": { state: "UNKNOWN" }, "2026-11-11T08": { state: "UNKNOWN" } } }));
      renderApp(<GestoreCalendar />, { route: day });
      // giovedì senza la seconda fascia, più oggi (la prima fascia è già iniziata)
      fireEvent.click(await screen.findByRole("button", { name: "Giovedì 12 novembre: tutto il giorno" }));
      await clickHour("Gio 12 09:00–10:00 Da verificare");
      fireEvent.click(screen.getByRole("button", { name: "Mercoledì 11 novembre: tutto il giorno" }));
      fireEvent.click(open());
      await waitFor(() => expect(posts(f)).toHaveLength(1));
      expect(bodyOf(posts(f)[0]!).slots).toEqual([
        { fieldId: uuid(3), startAt: iso("2026-11-11", "08"), endAt: iso("2026-11-11", "09") },
        { fieldId: uuid(3), startAt: iso("2026-11-12", "07"), endAt: iso("2026-11-12", "08") },
      ]);
    });

    test("giorno scelto in un'altra settimana: parte dagli slot salvati; cambiando campo partono quelli del nuovo campo", async () => {
      const field2 = { ...field, id: uuid(13), name: "Campo B" };
      const base = api({ cells: { "2026-11-12T07": { state: "UNKNOWN" } } });
      const f = stubFetch((url, init) => {
        if (url.includes("/api/gestore/structure")) return { structure, fields: [field, field2], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
        if (url.includes("/api/gestore/calendar") && url.includes(`fieldId=${uuid(13)}`)) return { ...calendarFor(url), fieldId: uuid(13) };
        return base(url, init);
      });
      renderApp(<GestoreCalendar />, { route: day });
      fireEvent.click(await screen.findByRole("button", { name: "Giovedì 12 novembre: tutto il giorno" }));
      fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
      await screen.findByRole("button", { name: "Giovedì 19 novembre: tutto il giorno" });
      fireEvent.click(open());
      await waitFor(() => expect(posts(f)).toHaveLength(1));
      // fuori vista le mezz'ore salvate col giorno sono un intervallo solo
      expect(bodyOf(posts(f)[0]!).slots).toEqual([{ fieldId: uuid(3), startAt: iso("2026-11-12", "07"), endAt: iso("2026-11-12", "09") }]);
      await screen.findByText("Orari segnati disponibili");
      // di nuovo: ora con il campo B, tutto il giorno scelto in un'altra settimana (stato ignoto: vale come da aprire)
      fireEvent.click(await screen.findByRole("button", { name: "Giovedì 19 novembre: tutto il giorno" }));
      fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
      await screen.findByRole("button", { name: "Giovedì 26 novembre: tutto il giorno" });
      fireEvent.change(screen.getByLabelText("Campo"), { target: { value: uuid(13) } });
      await screen.findByRole("button", { name: /Gio 26 08:00/ });
      fireEvent.click(open());
      await waitFor(() => expect(posts(f)).toHaveLength(2));
      expect(bodyOf(posts(f)[1]!).slots.every((s: { fieldId: string }) => s.fieldId === uuid(13))).toBe(true);
    });

    test("il dialogo lavora sulla selezione del tocco: un aggiornamento del calendario non cambia la richiesta", async () => {
      const f = stubFetch(api({ cells: unknown, preview: () => pv({ bookings: 1 }) }));
      renderApp(<GestoreCalendar />, { route: day });
      await pickOne();
      fireEvent.click(open());
      const d = within(await screen.findByRole("dialog"));
      await act(async () => { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
      fireEvent.click(d.getByRole("button", { name: "Conferma disponibilità" }));
      await waitFor(() => expect(posts(f)).toHaveLength(1));
      expect(bodyOf(posts(f)[0]!).slots).toEqual([{ fieldId: uuid(3), startAt: iso("2026-11-11", "07"), endAt: iso("2026-11-11", "07:30") }]);
    });

    test("oltre 500 intervalli: toast «Hai selezionato troppi orari. Segnali disponibili un po' per volta.» e nessuna richiesta", async () => {
      // un'ora sì e una no: 12 intervalli al giorno, 84 a settimana; sei settimane ne fanno 504
      const hours = Array.from({ length: 12 }, (_, i) => [String(i * 2).padStart(2, "0"), String(i * 2 + 1).padStart(2, "0")] as const);
      const f = stubFetch(api({ hours }));
      renderApp(<GestoreCalendar />, { route: `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-16` });
      const weeks = ["16", "23", "30", "7", "14", "21"];
      for (let w = 0; w < weeks.length; w++) {
        await screen.findByRole("button", { name: /Lunedì \d+ (novembre|dicembre): tutto il giorno/ });
        for (const h of screen.getAllByRole("button", { name: /: tutto il giorno$/ })) fireEvent.click(h);
        if (w < weeks.length - 1) fireEvent.click(screen.getByRole("button", { name: "Successivo" }));
      }
      fireEvent.click(open());
      expect(await screen.findByText("Hai selezionato troppi orari. Segnali disponibili un po' per volta.")).toBeInTheDocument();
      expect(previews(f)).toHaveLength(0);
      expect(posts(f)).toHaveLength(0);
    });

    test("niente «Riapri», «Deleghe attive» né richieste GET /delegations; legenda a sette voci; lede e suggerimento nuovi", async () => {
      const f = stubFetch(api({ cells: { "2026-11-11T07": { state: "DELEGATED_FREE" }, "2026-11-11T08": { state: "CLOSED", ids: [uuid(30)] } }, events: [eventAt("2026-11-11", { id: uuid(30), startAt: iso("2026-11-11", "08"), endAt: iso("2026-11-11", "09") })] }));
      renderApp(<GestoreCalendar />, { route: day });
      await screen.findByRole("button", { name: /Mer 11 08:00–08:30 Disponibile/ });
      expect(screen.queryByRole("button", { name: "Riapri" })).toBeNull();
      expect(screen.queryByText("Deleghe attive")).toBeNull();
      expect(screen.queryByText(/Per riaprire seleziona/)).toBeNull();
      expect(f.mock.calls.some(([u, i]) => String(u).includes("/api/gestore/delegations") && !(i as RequestInit | undefined)?.method)).toBe(false);
      const legend = screen.getAllByRole("listitem").map((li) => li.textContent);
      for (const item of ["… Da verificare", "✓ Disponibile", "● ServizioProva", "↗ Esterno", "⇄ Spostamento in attesa", "× Chiuso", "! Problema"]) expect(legend).toContain(item);
      expect(legend.some((x) => x?.includes("Ritaglio"))).toBe(false);
      expect(legend).toHaveLength(7);
      expect(legend.filter((x) => /Verificato|Affidato/.test(x ?? ""))).toEqual([]);
      expect(screen.getByText("Disponibilità dei tuoi campi.")).toBeInTheDocument();
      expect(screen.getByText("Tocca le mezz'ore da selezionare, oppure un giorno per selezionarlo tutto. Per selezionarne più insieme, tieni premuto e trascina. «Segna disponibile» vale solo per questo campo. Con «Segna chiuso» scegli se chiudere solo questo campo o tutta la struttura.")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Nuova ricorrenza" })).toHaveAttribute("href", "/gestore/calendario/ricorrenza");
      expect(screen.queryByText(/Affida/)).toBeNull();
    });

    test("calendario che non si carica: «Qualcosa non ha funzionato. Riprova.» al posto della griglia, la barra resta", async () => {
      stubFetch((url, init) => (url.includes("/api/gestore/calendar") ? err(500, "boom") : api()(url, init)));
      renderApp(<GestoreCalendar />, { route: day });
      expect(await screen.findByRole("alert")).toHaveTextContent(GENERIC);
      expect(screen.queryByRole("grid")).toBeNull();
      expect(screen.getByRole("button", { name: "Oggi" })).toBeInTheDocument();
    });
  });

  describe("celle da mezz'ora (Trello #123)", () => {
    const day = `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-11`;
    type S = { start: string; end: string; state?: string; ids?: string[]; booking?: string; code?: string; bookingStart?: string; bookingEnd?: string };
    /** Celle del giovedì 12 (Z = ora locale − 1): orari «HH:MM» in ora locale. */
    const cellsOf = (list: S[], d = "2026-11-12") => {
      const z = (hm: string) => `${d}T${String(Number(hm.slice(0, 2)) - 1).padStart(2, "0")}:${hm.slice(3)}:00.000Z`;
      return list.map((x) => ({ startAt: z(x.start), endAt: z(x.end), state: x.state ?? "UNKNOWN", symbol: "", labelKey: "", checking: false, externalEventIds: x.ids ?? [], ...(x.booking ? { bookingId: x.booking, bookingCode: x.code } : {}), ...(x.bookingStart ? { bookingStartAt: z(x.bookingStart), bookingEndAt: z(x.bookingEnd!) } : {}) }));
    };
    /** Una cella da mezz'ora per ogni mezz'ora tra `from` e `to` (ora locale). */
    const halves = (from: number, to: number, over: (start: string) => Partial<S> = () => ({})): S[] => {
      const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const out: S[] = [];
      for (let m = from * 60; m < to * 60; m += 30) out.push({ start: hm(m), end: hm(m + 30), ...over(hm(m)) });
      return out;
    };
    const ev = (over: Record<string, unknown>) => ({ id: uuid(30), fieldId: uuid(3), startAt: "", endAt: "", kind: "closed", note: null, source: "gestore", structureWide: false, wholeDay: false, ...over });
    const cal = (list: S[], events: unknown[] = []): Handler => (url, init) => {
      if (url.includes("/api/me")) return me("gestore");
      if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
      if (url.includes("/api/gestore/calendar")) return { fieldId: uuid(3), structureId: uuid(2), timezone: "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots: cellsOf(list), externalEvents: events };
      if (init?.method === "POST" && url.endsWith("/api/gestore/delegations/preview")) return { included: 1, excluded: 0, includedMinutes: 270, excludedMinutes: 0, slots: [], previewToken: "tok", bookings: 0 };
      if (init?.method === "POST" && url.endsWith("/api/gestore/delegations")) return { delegationId: uuid(9), status: "applied", preview: { included: 1, excluded: 0, slots: [], previewToken: "tok", bookings: 0 }, cancelledBookingIds: [] };
      return undefined;
    };
    const free = halves(14, 20);
    const cellBtn = (range: string, state = "Da verificare") => screen.findByRole("button", { name: `Gio 12 ${range} ${state}` });
    const bar = () => screen.getByRole("region", { name: "Selezione" });

    test("ogni mezz'ora è una cella; un tocco la sceglie e un altro la toglie; la barra compare solo con una selezione", async () => {
      stubFetch(cal(free));
      renderApp(<GestoreCalendar />, { route: day });
      const group = await screen.findByRole("group", { name: "Giovedì 12 novembre" });
      expect(within(group).getAllByRole("button")).toHaveLength(12);
      expect(screen.queryByRole("region", { name: "Selezione" })).toBeNull();
      const c = await cellBtn("14:30–15:00");
      fireEvent.click(c);
      expect(c).toHaveAttribute("aria-pressed", "true");
      // una mezz'ora sola: nessun avviso, un tratto di 30 minuti
      expect(within(bar()).getByText("Gio 12 · 14:30–15:00")).toBeInTheDocument();
      expect(within(group).getByRole("button", { name: "Gio 12 14:00–14:30 Da verificare" })).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(c);
      expect(c).toHaveAttribute("aria-pressed", "false");
      expect(screen.queryByRole("region", { name: "Selezione" })).toBeNull();
    });

    test("un evento è un blocco solo, con i suoi orari veri anche se non allineati alle mezz'ore; un tocco sceglie tutto l'evento", async () => {
      const occ = ev({ id: uuid(31), kind: "busy", startAt: "2026-11-12T17:15:00.000Z", endAt: "2026-11-12T18:00:00.000Z" });
      stubFetch(cal(halves(14, 20, (st) => (st >= "18:00" && st < "19:00" ? { state: "EXTERNAL_BUSY", ids: [occ.id] } : {})), [occ]));
      renderApp(<GestoreCalendar />, { route: day });
      // le due mezz'ore che l'occupazione tocca (18:00–19:00) sono un blocco, scritto 18:15–19:00
      const block = await screen.findByRole("button", { name: "Gio 12 18:15–19:00 Esterno" });
      expect(block).toHaveAttribute("data-rows", "2");
      expect(screen.queryByRole("button", { name: /Gio 12 18:30/ })).toBeNull();
      fireEvent.click(block);
      expect(within(bar()).getByText("Gio 12 · 18:15–19:00")).toBeInTheDocument();
      expect(within(bar()).getByRole("link", { name: "Visualizza" })).toHaveAttribute("href", `/gestore/eventi/${occ.id}?campo=${uuid(3)}&giorno=2026-11-12`);
      // «Visualizza» prende il posto di «Registra occupazione esterna»
      expect(within(bar()).queryByRole("button", { name: "Registra occupazione esterna" })).toBeNull();
    });

    test("una prenotazione non allineata mostra i suoi orari veri (bookingStartAt / bookingEndAt) e il codice", async () => {
      stubFetch(cal(halves(14, 22, (st) => (st >= "19:00" && st < "21:00" ? { state: "BOOKED", booking: uuid(9), code: "CC-9", bookingStart: "19:15", bookingEnd: "20:45" } : {}))));
      renderApp(<GestoreCalendar />, { route: day });
      const block = await screen.findByRole("button", { name: "Gio 12 19:15–20:45 ServizioProva" });
      expect(block).toHaveAttribute("data-rows", "3");
      expect(block).toHaveTextContent("CC-9");
    });

    test("la barra: giorni interi, un tratto continuo, o la durata", async () => {
      stubFetch(cal(free));
      renderApp(<GestoreCalendar />, { route: day });
      // un tratto continuo di più celle
      fireEvent.click(await cellBtn("14:00–14:30"));
      fireEvent.click(await cellBtn("14:30–15:00"));
      fireEvent.click(await cellBtn("15:00–15:30"));
      expect(within(bar()).getByText("Gio 12 · 14:00–15:30")).toBeInTheDocument();
      // una cella staccata: la durata complessiva
      fireEvent.click(await cellBtn("17:00–17:30"));
      expect(within(bar()).getByText("Selezione: 2 h")).toBeInTheDocument();
      fireEvent.click(await cellBtn("17:30–18:00"));
      expect(within(bar()).getByText("Selezione: 2 h 30 min")).toBeInTheDocument();
      fireEvent.click(await cellBtn("19:00–19:30"));
      expect(within(bar()).getByText("Selezione: 3 h")).toBeInTheDocument();
      // un giorno intero: le celle scelte entrano nel giorno e resta la riga dei giorni
      fireEvent.click(await screen.findByRole("button", { name: "Giovedì 12 novembre: tutto il giorno" }));
      expect(within(bar()).getByText("1 giorno intero selezionato")).toBeInTheDocument();
      expect(within(bar()).queryByText(/^Selezione: /)).toBeNull();
      // «Annulla selezione» svuota tutto
      fireEvent.click(within(bar()).getByRole("button", { name: "Annulla selezione" }));
      expect(screen.queryByRole("region", { name: "Selezione" })).toBeNull();
    });

    test("la durata di 30 minuti, di 1 ora e di 4 ore e mezza si scrive «30 min», «1 h», «4 h 30 min»", async () => {
      stubFetch(cal(free));
      renderApp(<GestoreCalendar />, { route: day });
      // due tratti staccati da 30 minuti: 1 h
      fireEvent.click(await cellBtn("14:00–14:30"));
      fireEvent.click(await cellBtn("15:00–15:30"));
      expect(within(bar()).getByText("Selezione: 1 h")).toBeInTheDocument();
      for (const r of ["16:00–16:30", "16:30–17:00", "17:00–17:30", "17:30–18:00", "18:00–18:30", "18:30–19:00", "19:00–19:30"]) fireEvent.click(await cellBtn(r));
      // 9 mezz'ore = 4 h 30 min
      expect(within(bar()).getByText("Selezione: 4 h 30 min")).toBeInTheDocument();
    });

    test("«Segna disponibile» invia i tratti contigui di mezz'ore di ogni giorno con inizio e fine; una mezz'ora sola si manda com'è", async () => {
      const f = stubFetch(cal(free));
      renderApp(<GestoreCalendar />, { route: day });
      for (const r of ["14:00–14:30", "14:30–15:00", "15:00–15:30", "17:00–17:30"]) fireEvent.click(await cellBtn(r));
      fireEvent.click(screen.getByRole("button", { name: "Segna disponibile" }));
      await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).endsWith("/delegations/preview"))).toBe(true));
      const call = f.mock.calls.find(([u]) => String(u).endsWith("/delegations/preview"))!;
      expect(bodyOf(call).slots).toEqual([
        { fieldId: uuid(3), startAt: "2026-11-12T13:00:00.000Z", endAt: "2026-11-12T14:30:00.000Z" },
        { fieldId: uuid(3), startAt: "2026-11-12T16:00:00.000Z", endAt: "2026-11-12T16:30:00.000Z" },
      ]);
    });

    test("giorno intero: un intervallo solo per le celle contigue; «Segna disponibile» chiede conferma se ci sono prenotazioni", async () => {
      const f = stubFetch((url, init) => (init?.method === "POST" && url.endsWith("/api/gestore/delegations/preview") ? { included: 9, excluded: 3, includedMinutes: 270, excludedMinutes: 90, slots: [], previewToken: "tok", bookings: 1 } : cal(free)(url, init)));
      renderApp(<GestoreCalendar />, { route: day });
      fireEvent.click(await screen.findByRole("button", { name: "Giovedì 12 novembre: tutto il giorno" }));
      fireEvent.click(screen.getByRole("button", { name: "Segna disponibile" }));
      const d = within(await screen.findByRole("dialog"));
      expect(d.getByRole("alert")).toHaveTextContent("Sei sicuro? Ci sono dei campi prenotati negli orari selezionati.");
      const call = f.mock.calls.find(([u]) => String(u).endsWith("/delegations/preview"))!;
      expect(bodyOf(call).slots).toEqual([{ fieldId: uuid(3), startAt: "2026-11-12T13:00:00.000Z", endAt: "2026-11-12T19:00:00.000Z" }]);
    });

    test("giorno intero scelto: un tocco su una mezz'ora la esclude, un altro la rimette", async () => {
      stubFetch(cal(free));
      renderApp(<GestoreCalendar />, { route: day });
      const head = await screen.findByRole("button", { name: "Giovedì 12 novembre: tutto il giorno" });
      fireEvent.click(head);
      expect(head).toHaveAttribute("aria-pressed", "true");
      const c = await cellBtn("14:00–14:30");
      expect(c).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(c);
      expect(c).toHaveAttribute("aria-pressed", "false");
      expect(head).toHaveAttribute("aria-pressed", "mixed");
      // 11 mezz'ore rimaste: 5 h 30 min
      expect(within(bar()).getByText("Selezione: 5 h 30 min")).toBeInTheDocument();
      fireEvent.click(c);
      expect(head).toHaveAttribute("aria-pressed", "true");
    });

    test("un aggiornamento esterno non toglie niente dalla selezione e non c'è nessun avviso: una cella scelta che diventa un evento sceglie tutto l'evento", async () => {
      let list: S[] = free;
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      stubFetch((url, init) => cal(list)(url, init));
      renderApp(<GestoreCalendar />, { route: day, qc });
      fireEvent.click(await cellBtn("15:00–15:30"));
      // arriva una prenotazione 15:00–16:30: le celle sono ferme, cambia solo lo stato
      list = halves(14, 20, (st) => (st >= "15:00" && st < "16:30" ? { state: "BOOKED", booking: uuid(9), code: "CC-9" } : {}));
      act(() => applyRealtimeEvent(qc, { type: "calendar.updated" }));
      const block = await screen.findByRole("button", { name: "Gio 12 15:00–16:30 ServizioProva" });
      expect(block).toHaveAttribute("aria-pressed", "true");
      expect(within(bar()).getByText("Gio 12 · 15:00–16:30")).toBeInTheDocument();
      expect(screen.queryByText(/Il calendario è cambiato/)).toBeNull();
    });

    test("un evento finito resta selezionabile (solo «Visualizza»); una cella libera finita no", async () => {
      vi.setSystemTime(new Date("2026-11-12T16:00:00.000Z"));
      stubFetch(cal(halves(14, 20, (st) => (st >= "15:00" && st < "16:00" ? { state: "BOOKED", booking: uuid(9), code: "CC-9" } : {})), []));
      renderApp(<GestoreCalendar />, { route: `/gestore/calendario?campo=${uuid(3)}&giorno=2026-11-12` });
      const endedFree = await cellBtn("14:00–14:30");
      expect(endedFree).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(endedFree);
      expect(endedFree).toHaveAttribute("aria-pressed", "false");
      const booked = await screen.findByRole("button", { name: "Gio 12 15:00–16:00 ServizioProva" });
      fireEvent.click(booked);
      expect(booked).toHaveAttribute("aria-pressed", "true");
      expect(within(bar()).getByRole("link", { name: "Visualizza" })).toBeInTheDocument();
      expect(within(bar()).getByRole("button", { name: "Segna chiuso" })).toBeDisabled();
      expect(within(bar()).getByRole("button", { name: "Segna disponibile" })).toBeDisabled();
    });

    test("sotto i 1024px, finché c'è una selezione il campo messaggi della chat non c'è; da 1024px resta", async () => {
      stubFetch(cal(free));
      const first = renderApp(<GestoreCalendar />, { route: day });
      await cellBtn("14:00–14:30");
      expect(screen.getByRole("textbox")).toBeInTheDocument();
      fireEvent.click(await cellBtn("14:00–14:30"));
      expect(screen.queryByRole("textbox")).toBeNull();
      fireEvent.click(within(bar()).getByRole("button", { name: "Annulla selezione" }));
      expect(screen.getByRole("textbox")).toBeInTheDocument();
      first.unmount();
      vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("1024") && !q.includes("1280"), media: q, addEventListener() {}, removeEventListener() {} }));
      renderApp(<GestoreCalendar />, { route: day });
      fireEvent.click(await cellBtn("14:00–14:30"));
      expect(bar()).toBeInTheDocument();
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    test("le ore piene sono scritte nella colonna a sinistra, le mezz'ore no", async () => {
      stubFetch(cal(free));
      const { container } = renderApp(<GestoreCalendar />, { route: day });
      await screen.findByRole("group", { name: "Giovedì 12 novembre" });
      const hours = [...container.querySelectorAll("ol[aria-hidden] > li")].map((li) => li.textContent);
      // dall'apertura (14:00) alla chiusura (23:00)
      expect(hours).toEqual(["14:00", "15:00", "16:00", "17:00", "18:00", "19:00", "20:00", "21:00", "22:00"]);
    });
  });
});


describe("calendario: dettaglio notifica nel dialog (da 1024px)", () => {
  const field = { id: uuid(3), structureId: uuid(2), name: "Campo 1", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 8000, status: "active", photoUrl: null, preferred: false };
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", timezone: "Europe/Rome", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: 41, lng: 12, coordinatesVerified: true, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: true };
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 1", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [], timeline: [] };
  const base = `campo=${uuid(3)}&giorno=2026-11-12`;
  const route = `/gestore/calendario?verifica=${check.id}&${base}`;
  const title = "Verifica disponibilità";
  const stale = "La verifica è già stata chiusa.";
  const failed = "Risposta non registrata. Riprova.";

  /** Dati di base del calendario; `checks` e `extra` decidono il resto. */
  const feed = (checks: () => unknown[], extra?: Handler): Handler => (url, init) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    if (url.includes("/api/gestore/calendar")) return { fieldId: uuid(3), structureId: uuid(2), timezone: "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots: [], externalEvents: [] };
    const out = extra?.(url, init);
    if (out !== undefined) return out;
    const one = oneCheck(url, checks() as Array<{ id: string }>);
    if (one !== null) return one;
    if (url.includes("/api/gestore/checks")) return { checks: checks() };
    if (url.includes(`/api/gestore/bookings/${booking.id}`)) return { booking };
    return undefined;
  };
  const conflict = (body: unknown) => new Response(JSON.stringify(body), { status: 409, headers: { "content-type": "application/json" } });

  /** Cambia una media query a schermo già montato. */
  let setQuery: (q: string, value: boolean) => void = () => {};
  /** showModal/close finti: close() toglie `open` e accoda l'evento `close`, come il browser. */
  const restores: Array<() => void> = [];
  function stubDialog() {
    // una volta per test: al secondo render salverebbe il finto al posto dell'originale
    if (restores.length > 0) return;
    const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
    const had = { showModal: Object.getOwnPropertyDescriptor(proto, "showModal"), close: Object.getOwnPropertyDescriptor(proto, "close") };
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    proto.close = function (this: HTMLDialogElement) {
      if (!this.hasAttribute("open")) return;
      this.removeAttribute("open");
      setTimeout(() => this.dispatchEvent(new Event("close")), 0);
    };
    restores.push(() => {
      for (const k of ["showModal", "close"] as const) {
        if (had[k]) Object.defineProperty(proto, k, had[k]!);
        else delete proto[k];
      }
    });
  }
  afterEach(() => {
    restores.splice(0).forEach((r) => r());
  });
  const esc = (d: HTMLElement) => {
    const ev = new Event("cancel", { cancelable: true });
    d.dispatchEvent(ev);
    if (!ev.defaultPrevented) (d as HTMLDialogElement).close();
  };
  const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

  let lastNavigate: (to: string) => void = () => {};
  const Where = () => {
    const l = useLocation();
    lastNavigate = useNavigate();
    return <output data-testid="where">{`${l.pathname}${l.search}`}</output>;
  };
  let lastQc = new QueryClient();
  function renderDesk(url: string, opts: { desktop?: boolean; strict?: boolean; media?: boolean; qc?: QueryClient } = {}) {
    if (opts.media !== false) setQuery = stubQueries({ [SHELL_QUERY]: opts.desktop ?? true });
    stubDialog();
    const qc = (lastQc = opts.qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    const tree = (
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter initialEntries={[url]}>
              <Where />
              <Routes>
                <Route path="/gestore/notifiche" element={<p>PAGINA NOTIFICHE</p>} />
                <Route path="/gestore/prenotazioni/:id" element={<p>PAGINA PRENOTAZIONE</p>} />
                <Route path="*" element={<GestoreCalendar />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>
    );
    return render(opts.strict ? <StrictMode>{tree}</StrictMode> : tree);
  }
  const where = () => screen.getByTestId("where").textContent ?? "";

  test("sotto 1024px il dialog diventa card: l'h1 non prende il focus e durante l'invio non parte una seconda risposta", async () => {
    const f = stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? new Promise(() => {}) : undefined)));
    renderDesk(route);
    fireEvent.click(await screen.findByRole("button", { name: "Sì, libero" }));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    act(() => setQuery(SHELL_QUERY, false));
    await waitFor(() => expect(document.querySelector("article")).not.toBeNull());
    await tick();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveFocus();
    expect(where()).toContain(`verifica=${check.id}`);
    expect(screen.getByRole("button", { name: "Sì, libero" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Sì, libero" }));
    expect(calls(f, "/answer")).toHaveLength(1);
  });

  test("dialog chiuso prima che arrivino i campi: il calendario non si sposta più", async () => {
    let arrive: (r: Response) => void = () => {};
    const data = { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
    const base_ = feed(() => [check]);
    stubFetch((url, init) => (url.includes("/api/gestore/structure") ? new Promise<Response>((r) => { arrive = r; }) : base_(url, init)));
    renderDesk(`/gestore/calendario?verifica=${check.id}`);
    await screen.findByRole("heading", { level: 3, name: "Circolo · Campo 1" });
    fireEvent.click(screen.getByRole("button", { name: "Chiudi" }));
    await waitFor(() => expect(where()).toBe("/gestore/calendario"));
    await act(async () => arrive(new Response(JSON.stringify(data), { status: 200 })));
    expect(await screen.findByRole("option", { name: /^Campo 1 · Calcio a \d+$/ })).toBeInTheDocument();
    await tick();
    expect(where()).toBe("/gestore/calendario");
  });

  test("senza matchMedia resta la card: article e h2, nessun dialog", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(route, { media: false });
    expect(await screen.findByRole("heading", { level: 2, name: "Circolo · Campo 1" })).toBeInTheDocument();
    expect(document.querySelector("article")).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a 1024px: un dialog con il titolo, h3 con struttura e campo, nessun article né occhiello, un solo «Torna alle notifiche»; il calendario va su campo e giorno", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(`/gestore/calendario?verifica=${check.id}`);
    const dialog = await screen.findByRole("dialog", { name: title });
    expect(await within(dialog).findByRole("heading", { level: 3, name: "Circolo · Campo 1" })).toBeInTheDocument();
    expect(document.querySelector("article")).toBeNull();
    expect(within(dialog).getAllByText(title)).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: "Torna alle notifiche" })).toHaveLength(1);
    await waitFor(() => expect(where()).toContain(`campo=${uuid(3)}&giorno=2026-11-12`));
    expect(where()).toContain(`verifica=${check.id}`);
  });

  test("titolo e messaggio in ogni stato: caricamento, errore di rete, verifica già chiusa", async () => {
    // caricamento: la richiesta non finisce
    stubFetch(feed(() => [], (url) => (url.includes("/api/gestore/checks") ? new Promise(() => {}) : undefined)));
    const a = renderDesk(route);
    const loading = await screen.findByRole("dialog", { name: title });
    expect(within(loading).getByRole("status")).toHaveTextContent("Caricamento…");
    a.unmount();
    // errore di rete
    stubFetch(feed(() => [], (url) => (url.includes("/api/gestore/checks") ? new Response("{}", { status: 500 }) : undefined)));
    const b = renderDesk(route);
    expect(await within(await screen.findByRole("dialog", { name: title })).findByText("Connessione non riuscita. Riprova.")).toBeInTheDocument();
    b.unmount();
    // già chiusa
    stubFetch(feed(() => []));
    const c = renderDesk(route);
    expect(await within(await screen.findByRole("dialog", { name: title })).findByText(stale)).toBeInTheDocument();
    c.unmount();
  });

  test("X ed Esc tolgono solo «verifica»: campo e giorno restano, il percorso non cambia e l'h1 prende il focus", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(route);
    await screen.findByRole("dialog", { name: title });
    fireEvent.click(screen.getByRole("button", { name: "Chiudi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(`/gestore/calendario?${base}`);
    expect(screen.getByRole("heading", { level: 1, name: "Calendario" })).toHaveFocus();
    // stesso risultato con Esc, su una nuova apertura
    cleanup();
    stubFetch(feed(() => [check]));
    renderDesk(route);
    esc(await screen.findByRole("dialog", { name: title }));
    // l'evento close arriva in coda, dopo che il dialog si è già chiuso
    await waitFor(() => expect(where()).toBe(`/gestore/calendario?${base}`));
    await tick();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Calendario" })).toHaveFocus();
  });

  test("«Torna alle notifiche» porta alle Notifiche e ci si resta anche dopo l'evento close accodato", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(route);
    fireEvent.click(await screen.findByRole("link", { name: "Torna alle notifiche" }));
    expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
    await tick();
    expect(where()).toBe("/gestore/notifiche");
  });

  test("risposta registrata (sì e no): il dialog si chiude, si resta sul Calendario con campo e giorno, il toast arriva dopo la chiusura e il focus va sul titolo", async () => {
    for (const [click, text] of [["Sì, libero", "Disponibilità registrata"], ["No", "Calendario aggiornato"]] as const) {
      cleanup();
      const f = stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? { status: "applied" } : undefined)));
      renderDesk(route);
      await screen.findByRole("dialog", { name: title });
      if (click === "No") {
        fireEvent.click(await screen.findByText("No, occupato"));
        fireEvent.click(screen.getByText("Registra indisponibilità"));
      } else fireEvent.click(await screen.findByText(click));
      await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
      if (click === "No") expect(bodyOf(calls(f, "/answer")[0]!)).toMatchObject({ answer: "no", ifUnanswered: true });
      expect(await screen.findByText(text)).toBeInTheDocument();
      // il toast compare solo quando il dialog non c'è più
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(where()).toBe(`/gestore/calendario?${base}`);
      expect(screen.getByRole("heading", { level: 1, name: "Calendario" })).toHaveFocus();
    }
  });

  test("risposta non più valida (409, duplicate, duplicate con prenotazione): il dialog si chiude, poi il toast «La decisione non è più valida.»", async () => {
    for (const out of [() => conflict({ error: "stale" }), () => ({ status: "duplicate" }), () => ({ status: "duplicate", booked: { bookingId: booking.id, title: "x", text: "x" } })]) {
      cleanup();
      stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? (out() as Response) : undefined)));
      renderDesk(route);
      fireEvent.click(await screen.findByText("Sì, libero"));
      expect(await screen.findByText("La decisione non è più valida.")).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(where()).toBe(`/gestore/calendario?${base}`);
      expect(screen.getByRole("heading", { level: 1, name: "Calendario" })).toHaveFocus();
      expect(screen.getAllByText("La decisione non è più valida.")).toHaveLength(1);
    }
  });

  test("card sotto 1024px: risposta registrata porta alle Notifiche con il toast; non più valida: stesso toast e Notifiche", async () => {
    stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? { status: "applied" } : undefined)));
    renderDesk(route, { desktop: false });
    fireEvent.click(await screen.findByText("Sì, libero"));
    expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
    expect(screen.getByText("Disponibilità registrata")).toBeInTheDocument();
    cleanup();
    stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? conflict({ error: "stale" }) : undefined)));
    renderDesk(route, { desktop: false });
    fireEvent.click(await screen.findByText("Sì, libero"));
    expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
    expect(screen.getByText("La decisione non è più valida.")).toBeInTheDocument();
  });

  test("card sotto 1024px, «Sì» che prenota: si torna alle Notifiche con il toast «Prenotazione effettuata», senza dettaglio", async () => {
    stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? { status: "applied", booked: { bookingId: booking.id, title: "x", text: "x" } } : undefined)));
    renderDesk(route, { desktop: false });
    fireEvent.click(await screen.findByText("Sì, libero"));
    expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
    expect(screen.getByText("Prenotazione effettuata")).toBeInTheDocument();
    expect(where()).toBe("/gestore/notifiche");
    expect(screen.queryByText("Prenotazione confermata · Marco Rossi")).toBeNull();
    expect(screen.queryByText("Disponibilità registrata")).toBeNull();
  });

  test("esito in ritardo dopo un cambio di pagina: nessun toast e nessuna navigazione", async () => {
    let release: (r: Response) => void = () => {};
    const f = stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? new Promise<Response>((r) => { release = r; }) : undefined)));
    renderDesk(route);
    fireEvent.click(await screen.findByText("Sì, libero"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    // la pagina cambia mentre la risposta è in volo
    act(() => void lastNavigate("/gestore/prenotazioni/" + uuid(9)));
    expect(await screen.findByText("PAGINA PRENOTAZIONE")).toBeInTheDocument();
    release(new Response(JSON.stringify({ status: "applied" }), { status: 200 }));
    await tick();
    expect(where()).toBe("/gestore/prenotazioni/" + uuid(9));
    expect(screen.queryByText("Disponibilità registrata")).toBeNull();
    expect(screen.queryByText("La decisione non è più valida.")).toBeNull();
  });

  test("dati fissati: se un aggiornamento dà la verifica per già risposta, il modulo aperto resta", async () => {
    let answered = false;
    stubFetch(feed(() => (answered ? [] : [check])));
    renderDesk(route);
    await screen.findByText("Sì, libero");
    answered = true;
    await act(async () => void (await lastQc.invalidateQueries({ queryKey: ["gestore"] })));
    await tick();
    expect(screen.getByText("Sì, libero")).toBeInTheDocument();
    expect(screen.queryByText(stale)).toBeNull();
  });

  test("prima lettura già risposta o con l'orario iniziato: «La verifica è già stata chiusa.»", async () => {
    stubFetch(feed(() => [{ ...check, status: "ANSWERED", answer: "yes" }]));
    renderDesk(route);
    expect(await within(await screen.findByRole("dialog", { name: title })).findByText(stale)).toBeInTheDocument();
    cleanup();
    stubFetch(feed(() => [{ ...check, startAt: "2026-11-11T11:00:00.000Z", endAt: "2026-11-11T12:30:00.000Z" }]));
    renderDesk(route);
    expect(await within(await screen.findByRole("dialog", { name: title })).findByText(stale)).toBeInTheDocument();
    expect(screen.queryByText("Sì, libero")).toBeNull();
  });

  test("server senza GET /checks/:id (404 not_found, uguale a una verifica sparita): il dettaglio cerca la verifica nell'elenco in attesa", async () => {
    const old = (body: () => Response) => (url: string, init?: RequestInit) => (/\/api\/gestore\/checks\/[^/?]+$/.test(url) ? body() : feed(() => [check])(url, init));
    stubFetch(old(() => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
    renderDesk(route);
    expect(await screen.findByRole("button", { name: "Sì, libero" })).toBeInTheDocument();
    cleanup();
    // anche con una pagina 404 non JSON
    stubFetch(old(() => new Response("<html>", { status: 404 })));
    renderDesk(route);
    expect(await screen.findByRole("button", { name: "Sì, libero" })).toBeInTheDocument();
    cleanup();
    // mancante anche dall'elenco: verifica chiusa
    stubFetch((url, init) => (/\/api\/gestore\/checks\/[^/?]+$/.test(url) ? new Response(JSON.stringify({ error: "not_found" }), { status: 404 }) : feed(() => [])(url, init)));
    renderDesk(route);
    expect(await within(await screen.findByRole("dialog", { name: title })).findByText(stale)).toBeInTheDocument();
  });

  test("una copia in cache ancora «in attesa» non si fissa: se il server dà la verifica per risposta, testo di chiusa e nessun modulo (dialog e card)", async () => {
    for (const desktop of [true, false]) {
      cleanup();
      stubFetch(feed(() => [{ ...check, status: "ANSWERED", answer: "yes" }]));
      const seeded = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      seeded.setQueryData(["gestore", "checks", "one", check.id], { ...check });
      lastQc = seeded;
      renderDesk(route, { desktop, qc: seeded });
      expect(await screen.findByText(stale)).toBeInTheDocument();
      expect(screen.queryByText("Sì, libero")).toBeNull();
    }
  });

  test("senza Popover API c'è «Torna alle notifiche»; con il menu non c'è e il focus va sul titolo del dialog", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(route);
    const plain = await screen.findByRole("dialog", { name: title });
    expect(within(plain).getByRole("link", { name: "Torna alle notifiche" })).toBeInTheDocument();
    expect(within(plain).getByRole("heading", { level: 2, name: title })).toHaveFocus();
    cleanup();
    const restore = stubPopover();
    try {
      stubFetch(feed(() => [check]));
      renderDesk(route);
      const dialog = await screen.findByRole("dialog", { name: title });
      expect(within(dialog).queryByRole("link", { name: "Torna alle notifiche" })).toBeNull();
      expect(within(dialog).getByRole("heading", { level: 2, name: title })).toHaveFocus();
    } finally {
      restore();
    }
  });

  test("navigare a `?prenotazione` dal dialog della verifica aperto porta alla pagina della prenotazione", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(route);
    await screen.findByRole("dialog", { name: title });
    act(() => void lastNavigate(`/gestore/calendario?prenotazione=${booking.id}&${base}`));
    expect(await screen.findByText("PAGINA PRENOTAZIONE")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("«Sì» che prenota: il dialog si chiude, si resta sul Calendario con campo e giorno, poi il toast «Prenotazione effettuata» e il focus sul titolo; nessun dettaglio della prenotazione", async () => {
    let answered = false;
    stubFetch(
      feed(
        () => (answered ? [] : [check]),
        (url) => {
          if (!url.includes("/answer")) return undefined;
          answered = true;
          return { status: "applied", booked: { bookingId: booking.id, title: "Prenotazione effettuata", text: "Prenotazione effettuata" } };
        },
      ),
    );
    renderDesk(route);
    await screen.findByRole("dialog", { name: title });
    fireEvent.click(await screen.findByText("Sì, libero"));
    expect(await screen.findByText("Prenotazione effettuata")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Prenotazione confermata · Marco Rossi")).toBeNull();
    expect(screen.queryByText(stale)).toBeNull();
    expect(where()).toBe(`/gestore/calendario?${base}`);
    expect(screen.getByRole("heading", { level: 1, name: "Calendario" })).toHaveFocus();
  });

  test("risposta in corso: X disattivata, link di ritorno bloccato, Esc annullato; una chiusura forzata riapre lo stesso dialog", async () => {
    stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? new Promise(() => {}) : undefined)));
    renderDesk(route);
    const dialog = await screen.findByRole("dialog", { name: title });
    fireEvent.click(await screen.findByText("Sì, libero"));
    const back = within(dialog).getByRole("link", { name: "Torna alle notifiche" });
    await waitFor(() => expect(back).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByRole("button", { name: "Chiudi" })).toBeDisabled();
    fireEvent.click(back);
    expect(where()).toContain("/gestore/calendario");
    const ev = new Event("cancel", { cancelable: true });
    dialog.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    // il secondo Esc di Chrome chiude comunque
    (dialog as HTMLDialogElement).close();
    await tick();
    expect(screen.getByRole("dialog", { name: title })).toBe(dialog);
    expect(dialog).toHaveAttribute("open");
    expect(where()).toContain(`verifica=${check.id}`);
  });

  test("errori su desktop: un solo avviso nel dialog e nessun toast; «stale» chiude il dialog con un solo toast, «failed» sparisce al nuovo invio, «fieldTaken» sta sopra «Conferma»", async () => {
    // failed
    let n = 0;
    stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? (n++ === 0 ? new Response("{}", { status: 500 }) : new Promise(() => {})) : undefined)));
    const a = renderDesk(route);
    fireEvent.click(await screen.findByText("Sì, libero"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(failed);
    expect(screen.getAllByText(failed)).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: title })).toContainElement(alert);
    fireEvent.click(screen.getByText("Sì, libero"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    a.unmount();
    // stale: il dialog si chiude e c'è un solo toast
    stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? conflict({ error: "stale" }) : undefined)));
    const b = renderDesk(route);
    fireEvent.click(await screen.findByText("Sì, libero"));
    expect(await screen.findByText("La decisione non è più valida.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    b.unmount();
    // fieldTaken: sopra «Conferma»
    const two = { ...check, fieldId: null, fieldName: "calcio a 5", yesAt: "2026-11-01T10:05:00.000Z", candidates: [{ fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true }, { fieldId: uuid(4), name: "Campo 2", ord: 2, dropped: false, wanted: true }] };
    const left = { error: "stale", needsField: { checkId: check.id, structureName: "Circolo", footballType: 5, startAt: check.startAt, endAt: check.endAt, choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }] } };
    stubFetch(feed(() => [two], (url) => (url.includes("/answer") ? conflict(left) : undefined)));
    renderDesk(route);
    fireEvent.click(await screen.findByRole("radio", { name: "Campo 2" }));
    fireEvent.click(screen.getByText("Conferma"));
    const taken = await screen.findByRole("alert");
    expect(taken).toHaveTextContent("Quel campo non è più disponibile.");
    expect(taken.compareDocumentPosition(screen.getByText("Conferma").closest("button")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("errori su mobile: toast come oggi, nessun avviso nella card", async () => {
    stubFetch(feed(() => [check], (url) => (url.includes("/answer") ? new Response("{}", { status: 500 }) : undefined)));
    renderDesk(route, { desktop: false });
    fireEvent.click(await screen.findByText("Sì, libero"));
    expect(await screen.findByText(failed)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("BackLink senza «locked» non ha aria-disabled", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(route, { desktop: false });
    expect(await screen.findByRole("link", { name: "Torna alle notifiche" })).not.toHaveAttribute("aria-disabled");
  });

  test("in StrictMode il dialog resta aperto e l'URL mantiene «verifica»", async () => {
    stubFetch(feed(() => [check]));
    renderDesk(route, { strict: true });
    const dialog = await screen.findByRole("dialog", { name: title });
    await tick();
    expect(dialog).toHaveAttribute("open");
    expect(where()).toContain(`verifica=${check.id}`);
  });
});

describe("mergeSlots (Trello #122)", () => {
  const cell = (start: string, end: string) => ({ startAt: start, endAt: end }) as never;
  test("le celle contigue si uniscono, ma non oltre la mezzanotte locale (struttura di 24 ore)", () => {
    // sabato 6 giugno 2037, Roma (UTC+2): 23:00-23:30, 23:30-00:00, 00:00-00:30
    const a = cell("2037-06-06T21:00:00.000Z", "2037-06-06T21:30:00.000Z");
    const b = cell("2037-06-06T21:30:00.000Z", "2037-06-06T22:00:00.000Z");
    const c = cell("2037-06-06T22:00:00.000Z", "2037-06-06T22:30:00.000Z");
    expect(mergeSlots([a, b], "Europe/Rome")).toEqual([{ from: "2037-06-06T21:00:00.000Z", to: "2037-06-06T22:00:00.000Z" }]);
    expect(mergeSlots([a, b, c], "Europe/Rome")).toEqual([
      { from: "2037-06-06T21:00:00.000Z", to: "2037-06-06T22:00:00.000Z" },
      { from: "2037-06-06T22:00:00.000Z", to: "2037-06-06T22:30:00.000Z" },
    ]);
  });
});
