import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AppConfig, DelegationSpecInput } from "@cecampo/shared";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { RequireAccess } from "../../core/session";
import { testConfig } from "../../test/helpers";
import { ALL_DAYS, WEEKDAYS, fromWindows, rangesValid, toWindows } from "./callWindows";
import { CallWindowsEditor } from "./Channels";
import { DelegationDialog } from "./Delegations";
import { Bell } from "./Bell";
import { GestoreConflictForm, GestoreBookingDetail, GestoreMoveForm, GestoreNoteForm, GestoreVariationChoice } from "./BookingDetail";
import { GestoreCalendar } from "./Calendar";
import { CheckAnswer } from "./CheckAnswer";
import { GestoreFields } from "./Fields";
import { GestoreHome } from "./Home";
import { GestoreNotifications } from "./Notifications";
import { GestoreNoticeForm } from "./Notices";
import { GestoreSubscription } from "./Subscription";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function renderApp(ui: ReactElement, opts: { route?: string; path?: string; config?: AppConfig; notifiche?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
const calls = (fn: ReturnType<typeof stubFetch>, path: string) => fn.mock.calls.filter(([u]) => String(u).includes(path));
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
  authMethods: [],
  structures: role === "gestore" ? [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "trial" }] : [],
});

const check = { id: uuid(5), status: "CHECKING", structureId: uuid(2), structureName: "Circolo", fieldId: uuid(3), fieldName: "Campo 1", footballType: 5, candidates: [{ fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true }], yesAt: null, startAt: "2026-11-10T19:00:00.000Z", endAt: "2026-11-10T20:30:00.000Z", requestedAt: "2026-11-01T10:00:00.000Z", answer: null };

describe("verifica di disponibilità", () => {
  test("«Sì, libero» risponde yes", async () => {
    const f = stubFetch((url) => (url.includes("/answer") ? { status: "applied" } : url.includes("/api/gestore/checks") ? { checks: [] } : undefined));
    renderApp(<CheckAnswer check={check} />, { notifiche: true });
    fireEvent.click(screen.getByText("Sì, libero"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "yes" });
    expect(await screen.findByText("Disponibilità registrata")).toBeInTheDocument();
    expect(screen.getByText("PAGINA NOTIFICHE")).toBeInTheDocument();
  });

  const twoFields = [
    { fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true },
    { fieldId: uuid(4), name: "Campo 2", ord: 2, dropped: false, wanted: true },
  ];

  test("titolo della verifica: struttura e formato finché il campo non è assegnato", async () => {
    const open = { ...check, fieldId: null, fieldName: "calcio a 5", candidates: twoFields };
    stubFetch((url) => (url.includes("/api/me") ? me("gestore") : url.includes("/api/gestore/checks") ? { checks: [open] } : undefined));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}` });
    expect(await screen.findByRole("heading", { name: "Circolo · calcio a 5" })).toBeInTheDocument();
  });

  test("«Sì, libero» con più campi chiede quale campo è libero, poi conferma con il campo scelto", async () => {
    const needsField = { checkId: check.id, structureName: "Circolo", footballType: 5, startAt: check.startAt, endAt: check.endAt, choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }, { ord: 2, fieldId: uuid(4), name: "Campo 2" }] };
    let n = 0;
    const f = stubFetch((url) => (url.includes("/answer") ? (n++ === 0 ? { status: "applied", needsField } : { status: "applied" }) : url.includes("/api/gestore/checks") ? { checks: [] } : undefined));
    renderApp(<CheckAnswer check={{ ...check, fieldId: null, fieldName: "calcio a 5", candidates: twoFields }} />, { notifiche: true });
    fireEvent.click(screen.getByText("Sì, libero"));
    expect(await screen.findByText("Quale campo è libero?")).toBeInTheDocument();
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "yes" });
    expect(screen.getByText("Conferma").closest("button")).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Campo 2" }));
    fireEvent.click(screen.getByText("Conferma"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(2));
    expect(bodyOf(calls(f, "/answer")[1]!)).toEqual({ answer: "yes", fieldId: uuid(4) });
    expect(await screen.findByText("Disponibilità registrata")).toBeInTheDocument();
    const keys = calls(f, "/answer").map((c) => new Headers((c[1] as RequestInit).headers).get("idempotency-key"));
    expect(new Set(keys).size).toBe(2);
  });

  test("verifica con il sì già ricevuto mostra subito i campi; un campo non più disponibile riporta le scelte rimaste", async () => {
    const stale = { error: "stale", needsField: { checkId: check.id, structureName: "Circolo", footballType: 5, startAt: check.startAt, endAt: check.endAt, choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }] } };
    const f = stubFetch((url) => (url.includes("/answer") ? new Response(JSON.stringify(stale), { status: 409, headers: { "content-type": "application/json" } }) : undefined));
    renderApp(<CheckAnswer check={{ ...check, fieldId: null, fieldName: "calcio a 5", yesAt: "2026-11-01T10:05:00.000Z", candidates: twoFields }} />);
    expect(screen.queryByText("Sì, libero")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Campo 2" }));
    fireEvent.click(screen.getByText("Conferma"));
    expect(await screen.findByText("Quel campo non è più disponibile.")).toBeInTheDocument();
    expect(calls(f, "/answer")).toHaveLength(1);
    expect(screen.queryByRole("radio", { name: "Campo 2" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Campo 1" })).toBeInTheDocument();
  });

  test("«No, occupato» chiede intervallo e motivo, poi «Registra indisponibilità»", async () => {
    const f = stubFetch((url) => (url.includes("/answer") ? { status: "applied" } : undefined));
    renderApp(<CheckAnswer check={check} />);
    fireEvent.click(screen.getByText("No, occupato"));
    expect(screen.getByText("Intervallo occupato")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Prenotazione esterna" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Manutenzione" }));
    fireEvent.click(screen.getByText("Registra indisponibilità"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    const body = bodyOf(calls(f, "/answer")[0]!);
    expect(body).toMatchObject({ answer: "no", reason: "maintenance" });
    expect(new Date(body.busyFrom).toISOString()).toBe(check.startAt);
    expect(new Date(body.busyTo).toISOString()).toBe(check.endAt);
    expect(await screen.findByText("Calendario aggiornato")).toBeInTheDocument();
  });
});

describe("calendario: dettaglio notifica", () => {
  const booking = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: "2026-11-11T17:00:00.000Z", endAt: "2026-11-11T18:30:00.000Z", priceCents: 0, createdAt: "2026-11-01T10:00:00.000Z", player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [], timeline: [] };
  const feed = (checks: unknown[], b?: unknown): Handler => (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/answer")) return { status: "applied" };
    if (url.includes("/api/gestore/checks")) return { checks };
    if (b && url.includes(`/api/gestore/bookings/${booking.id}`)) return { booking: b };
    return undefined;
  };

  test("?verifica= mostra la card, «Sì, libero» risponde e torna alle notifiche", async () => {
    const f = stubFetch(feed([check]));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}`, notifiche: true });
    expect(await screen.findByText("Il campo è libero? Il sì non lo riserva.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Circolo · Campo 1" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Calendario" })).toBeInTheDocument();
    expect(screen.getByText("Disponibilità e deleghe dei tuoi campi.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torna alle notifiche" })).toHaveAttribute("href", "/gestore/notifiche");
    fireEvent.click(screen.getByText("Sì, libero"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(bodyOf(calls(f, "/answer")[0]!)).toEqual({ answer: "yes" });
    expect(await screen.findByText("PAGINA NOTIFICHE")).toBeInTheDocument();
  });

  test("«Sì, libero» che prenota va alla card della prenotazione anche se la verifica sparisce dall'elenco", async () => {
    let answered = false;
    const f = stubFetch((url) => {
      if (url.includes("/answer")) {
        answered = true;
        return { status: "applied", booked: { bookingId: booking.id, title: "Prenotazione effettuata", text: "Prenotazione effettuata" } };
      }
      return feed(answered ? [] : [check], booking)(url);
    });
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}` });
    fireEvent.click(await screen.findByText("Sì, libero"));
    await waitFor(() => expect(calls(f, "/answer")).toHaveLength(1));
    expect(await screen.findByText("Prenotazione confermata · Marco Rossi")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
    expect(screen.queryByText("La verifica è già stata chiusa.")).toBeNull();
  });

  test("verifica già chiusa: messaggio e nessuna card", async () => {
    stubFetch(feed([]));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?verifica=${check.id}` });
    expect(await screen.findByText("La verifica è già stata chiusa.")).toBeInTheDocument();
    expect(screen.queryByText("Sì, libero")).toBeNull();
  });

  test("?prenotazione= mostra il nome completo e «Segnala variazione»", async () => {
    stubFetch(feed([], booking));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?prenotazione=${booking.id}` });
    expect(await screen.findByText("Prenotazione confermata · Marco Rossi")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Segnala variazione" })).toHaveAttribute("href", `/gestore/prenotazioni/${booking.id}/variazione`);
    expect(screen.getByText(/^\d{1,2} novembre · /)).toBeInTheDocument();
    expect(screen.queryByText(/[a-zì]+ \d{1,2} novembre · /i)).toBeNull();
  });

  test("?prenotazione= già finita: la card c'è ma senza «Segnala variazione»", async () => {
    stubFetch(feed([], { ...booking, startAt: "2026-11-10T17:00:00.000Z", endAt: "2026-11-10T18:30:00.000Z" }));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?prenotazione=${booking.id}` });
    expect(await screen.findByText("Prenotazione confermata · Marco Rossi")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Segnala variazione" })).toBeNull();
  });

  test("?prenotazione= non BOOKED: rimanda al dettaglio prenotazione, senza card", async () => {
    stubFetch(feed([], { ...booking, status: "CANCELLED" }));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?prenotazione=${booking.id}` });
    expect(await screen.findByText("PAGINA PRENOTAZIONE")).toBeInTheDocument();
    expect(screen.queryByText("Prenotazione confermata · Marco Rossi")).toBeNull();
  });

  test("prenotazione inesistente: messaggio di non trovata", async () => {
    stubFetch(feed([]));
    renderApp(<GestoreCalendar />, { route: `/gestore/calendario?prenotazione=${booking.id}` });
    expect(await screen.findByText("Prenotazione non trovata.")).toBeInTheDocument();
  });

  test("senza parametri non c'è nessuna card", async () => {
    stubFetch(feed([check]));
    renderApp(<GestoreCalendar />, { route: "/gestore/calendario" });
    expect(await screen.findByRole("heading", { name: "Calendario" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Torna alle notifiche" })).toBeNull();
  });
});

describe("delega", () => {
  const spec = { kind: "single", fieldId: uuid(3), startAt: "2026-11-11T13:00:00.000Z" } as const;
  const preview = { included: 1, excluded: 0, slots: [{ fieldId: uuid(3), startAt: spec.startAt, endAt: "2026-11-11T14:30:00.000Z", status: "included" }] };

  test("anteprima → «Conferma delega» → «Delega attiva»", async () => {
    const f = stubFetch((url) => (url.endsWith("/delegations/preview") ? preview : url.endsWith("/delegations") ? { delegationId: uuid(9), preview } : undefined));
    renderApp(<DelegationDialog spec={spec} tz="Europe/Rome" fieldName="Campo 1" onClose={() => undefined} />);
    expect(await screen.findByText("Libero e selezionato")).toBeInTheDocument();
    expect(screen.getByText("Stai affidando a AgenteProva")).toBeInTheDocument();
    expect(calls(f, "/delegations")).toHaveLength(1);
    fireEvent.click(screen.getByText("Conferma delega"));
    expect(await screen.findByText("Delega attiva")).toBeInTheDocument();
    const create = calls(f, "/api/gestore/delegations").find(([u]) => !String(u).includes("preview"))!;
    expect(bodyOf(create)).toEqual(spec);
  });

  test("selezione multipla: righe incluse ed escluse", async () => {
    const multi: DelegationSpecInput = { kind: "multi", slots: [{ fieldId: uuid(3), startAt: spec.startAt }, { fieldId: uuid(3), startAt: "2026-11-11T14:30:00.000Z" }] };
    stubFetch((url) =>
      url.endsWith("/preview")
        ? { included: 1, excluded: 1, slots: [preview.slots[0], { fieldId: uuid(3), startAt: "2026-11-11T14:30:00.000Z", endAt: "2026-11-11T16:00:00.000Z", status: "excluded", reason: "external" }] }
        : undefined,
    );
    renderApp(<DelegationDialog spec={multi} tz="Europe/Rome" onClose={() => undefined} />);
    expect(await screen.findByText("Libero · incluso")).toBeInTheDocument();
    expect(screen.getByText("Occupazione esterna · escluso")).toBeInTheDocument();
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
  const serviceState = { structureId: uuid(2), serviceState: "trial", changedAt: null, trialStartedAt: null, trialDays: 30, daysRemaining: 24 };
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

  test("nessun selettore di stato: lo stato non si cambia dalla pagina", async () => {
    stubFetch(handler);
    renderApp(<GestoreSubscription />);
    expect(await screen.findByText("24 giorni rimanenti")).toBeInTheDocument();
    expect(screen.queryByText("Esplora gli stati · demo")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });
});

describe("home: avviso di prova", () => {
  const home = (serviceState: string, daysRemaining: number | null): Handler => (url) => {
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState, changedAt: null, trialStartedAt: null, trialDays: 30, daysRemaining };
    if (url.includes("/api/gestore/checks")) return { checks: [] };
    if (url.includes("/api/gestore/bookings")) return { bookings: [] };
    if (url.includes("/api/chat/history")) return { messages: [], nextBefore: null };
    return undefined;
  };

  test("in prova: eyebrow, barra dei giorni trascorsi e giorni rimanenti, senza link né bottoni", async () => {
    stubFetch(home("trial", 24));
    renderApp(<GestoreHome />);
    expect(await screen.findByText("24 giorni rimanenti · esempio")).toBeInTheDocument();
    expect(screen.getByText("Prova gratuita · AgenteProva")).toBeInTheDocument();
    const bar = screen.getByLabelText("Tempo di prova trascorso");
    expect(bar).toHaveAttribute("max", "30");
    expect(bar).toHaveAttribute("value", "6");
    expect(screen.queryByText("Account gestore ↗")).toBeNull();
    expect(screen.queryByText(/Configura/)).toBeNull();
  });

  test("in scadenza: eyebrow «Prova in scadenza»", async () => {
    stubFetch(home("ending", 2));
    renderApp(<GestoreHome />);
    expect(await screen.findByText("2 giorni rimanenti · esempio")).toBeInTheDocument();
    expect(screen.getByText("Prova in scadenza · AgenteProva")).toBeInTheDocument();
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

describe("home: stato vuoto della chat", () => {
  const title = "Che variazione segniamo?";
  const message = { id: uuid(9), role: "user", text: "Il campo 2 è occupato", widgets: [], createdAt: "2026-01-01T10:00:00.000Z" };
  const handler = (history: unknown[], extra?: Handler): Handler => (url, init) => {
    const custom = extra?.(url, init);
    if (custom !== undefined) return custom;
    if (url.includes("/api/me")) return me("gestore");
    if (url.includes("/api/chat/history")) return { messages: history, nextBefore: null };
    if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState: "active", changedAt: null, trialStartedAt: null, trialDays: 30, daysRemaining: null };
    if (url.includes("/api/gestore/checks")) return { checks: [] };
    return undefined;
  };

  test("chat vuota: occhiello, titolo e sottotitolo; niente «Il tuo segretario digitale»", async () => {
    stubFetch(handler([]));
    renderApp(<GestoreHome />);
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getByText("AL CALENDARIO PENSO IO")).toBeInTheDocument();
    expect(screen.getByText("Dimmi cosa è occupato o cosa mi affidi. Ti chiedo conferma e aggiorno il calendario.")).toBeInTheDocument();
    expect(screen.queryByText("Il tuo segretario digitale")).toBeNull();
  });

  test("mentre la cronologia si carica la scheda della prova aspetta; c'è solo l'h1 nascosto", async () => {
    const fetchMock = stubFetch(
      handler([], (url) => {
        if (url.includes("/api/chat/history")) return new Promise<Response>(() => {});
        if (url.includes("/api/gestore/service-state")) return { structureId: uuid(2), serviceState: "trial", changedAt: null, trialStartedAt: null, trialDays: 30, daysRemaining: 24 };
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
    expect(screen.getByRole("link", { name: /Circolo · Campo 2/ })).toHaveAttribute("href", `/gestore/calendario?prenotazione=${booking.id}`);
    expect(screen.getAllByRole("link", { name: /Circolo · Campo 2/ })).toHaveLength(1);
    expect(screen.getByRole("link", { name: /Circolo · Campo 3/ })).toHaveAttribute("href", `/gestore/prenotazioni/${uuid(10)}`);
    expect(screen.getAllByText(/^\d{1,2} novembre · /).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Torna alla chat" })).toHaveAttribute("href", "/gestore");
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

  test("campanella: pallino solo con verifiche in attesa, link alle notifiche", async () => {
    stubFetch(feed([check], []));
    renderApp(<Bell />);
    expect(await screen.findByTestId("bell-dot")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Notifiche" })).toHaveAttribute("href", "/gestore/notifiche");
  });

  test("campanella: nessun pallino senza verifiche, né se la richiesta fallisce", async () => {
    const f = stubFetch(feed([], []));
    const { unmount } = renderApp(<Bell />);
    await waitFor(() => expect(calls(f, "/api/gestore/checks")).toHaveLength(1));
    expect(screen.getByRole("link", { name: "Notifiche" })).toBeInTheDocument();
    expect(screen.queryByTestId("bell-dot")).toBeNull();
    unmount();
    const g = stubFetch(() => undefined);
    renderApp(<Bell />);
    await waitFor(() => expect(calls(g, "/api/gestore/checks")).toHaveLength(1));
    expect(screen.queryByTestId("bell-dot")).toBeNull();
  });
});

describe("campi della struttura", () => {
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome", cancellationFreeWindowMinutes: null, geocoded: false };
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
    stubFetch(handler({ ...booking, status: "CANCELLED", cancellation: { by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo allagato" } }, timeline: [{ type: "booking.conflict.reported", at: "2026-11-10T10:00:00.000Z" }] }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id" });
    expect(await screen.findByText("Problema segnalato · Campo allagato")).toBeInTheDocument();
  });

  test("prenotazione annullata: titolo «Prenotazione annullata» e riga del motivo", async () => {
    const cancelled = (cancellation: unknown) => ({ ...booking, status: "CANCELLED", cancellation });
    for (const [c, line] of [
      [{ by: "system", reason: "conflict", structureReason: { code: "other", details: "Campo allagato" } }, "Annullata dopo la tua segnalazione: Campo allagato"],
      [{ by: "system", reason: "conflict", structureReason: { code: "already_busy", details: null } }, "Annullata dopo la tua segnalazione: Prenotazione esterna"],
      [{ by: "player", reason: "replaced", structureReason: { code: "closure", details: null } }, "Sostituita con un'altra struttura"],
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

  test("messaggio del giocatore nel banner; nessuna riga di prezzo", async () => {
    stubFetch(handler({ ...booking, moveRequest: { ...request, toPriceCents: 1500, note: "Posso un'ora dopo?" } }));
    show();
    const banner = await screen.findByText(/^Il giocatore chiede di spostare a /);
    expect(banner.textContent).not.toContain("Prezzo");
    expect(banner.textContent).toContain("Messaggio: Posso un'ora dopo?");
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
    const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", timezone: "Europe/Rome", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: 41, lng: 12, coordinatesVerified: true, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", cancellationFreeWindowMinutes: null, geocoded: true };
    const hold = { id: uuid(30), fieldId: uuid(3), startAt: "2026-11-11T19:00:00.000Z", endAt: "2026-11-11T20:30:00.000Z", kind: "busy", note: "Spostamento in attesa · #CC-1", source: "move_hold" };
    stubFetch((url) => {
      if (url.includes("/api/me")) return me("gestore");
      if (url.includes("/api/gestore/structure")) return { structure, fields: [field], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } };
      if (url.includes("/api/gestore/calendar")) return { fieldId: uuid(3), structureId: uuid(2), timezone: "Europe/Rome", slots: [], externalEvents: [hold] };
      return undefined;
    });
    renderApp(<GestoreEventDetail />, { route: `/eventi/${hold.id}?campo=${uuid(3)}&giorno=2026-11-11`, path: "/eventi/:id" });
    expect(await screen.findByRole("heading", { name: "Spostamento in attesa" })).toBeInTheDocument();
    expect(screen.getByText("Spostamento in attesa · #CC-1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Modifica evento" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Gestisci disdetta" })).toBeNull();
  });
});

describe("il gestore propone un altro orario (Trello #79/#80 S7)", () => {
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome", cancellationFreeWindowMinutes: null, geocoded: false };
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
    expect(screen.getByText("Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione resta com'è.")).toBeInTheDocument();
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
    fireEvent.change(screen.getByLabelText("Messaggio per il giocatore"), { target: { value: " Il campo serve alla scuola calcio " } });
    const send = screen.getByRole("button", { name: "Invia richiesta" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(calls(f, "/move-requests")).toHaveLength(1));
    const call = calls(f, "/move-requests")[0]!;
    expect(String(call[0])).toContain(`/api/gestore/bookings/${booking.id}/move-requests`);
    expect(bodyOf(call)).toEqual({ startAt: w.iso, fieldId: uuid(4), note: "Il campo serve alla scuola calcio" });
    expect((call[1] as RequestInit).headers).toMatchObject({ "Idempotency-Key": expect.any(String) });
    expect(await screen.findByText("Richiesta inviata.")).toBeInTheDocument();
  });

  test("senza cambiare campo il corpo non porta fieldId", async () => {
    const f = stubFetch(handler());
    showForm();
    const w = later();
    await screen.findByRole("radiogroup", { name: "Campo" });
    setWhen(w.day, w.time);
    const send = screen.getByRole("button", { name: "Invia richiesta" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(calls(f, "/move-requests")).toHaveLength(1));
    expect(bodyOf(calls(f, "/move-requests")[0]!)).toEqual({ startAt: w.iso });
  });

  test("errori inline: orario non libero, richiesta già in attesa, stesso orario", async () => {
    for (const [code, text] of [
      ["slot_not_free", "Quell'orario non è libero."],
      ["request_pending", "C'è già una richiesta in attesa."],
      ["same_slot", "È già l'orario della prenotazione."],
    ] as const) {
      stubFetch(handler({ post: () => new Response(JSON.stringify({ error: code }), { status: code === "same_slot" ? 422 : 409 }) }));
      const { unmount } = showForm();
      const w = later();
      await screen.findByRole("radiogroup", { name: "Campo" });
      setWhen(w.day, w.time);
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

  test("dettaglio col flag spento: nessun banner della proposta", async () => {
    stubFetch(handler({ b: { ...booking, moveRequest: mine } }));
    renderApp(<GestoreBookingDetail />, { route: `/dettaglio/${booking.id}`, path: "/dettaglio/:id", config: config(false) });
    expect(await screen.findByRole("link", { name: "Segnala variazione" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ritira la proposta" })).toBeNull();
  });
});

describe("nuovo avviso di struttura (Trello #63)", () => {
  const structure = { id: uuid(2), name: "Circolo", status: "active", serviceState: "trial", street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome", cancellationFreeWindowMinutes: null, geocoded: false };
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
