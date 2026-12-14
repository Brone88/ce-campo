import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Checklist } from "./Checklist";
import { mockFetch, err, renderAdmin, type Call } from "./testing";
import { readFilters, toParams } from "./report";
import { Availability } from "./tabs/Availability";
import { Fields } from "./tabs/Fields";
import { untilParts } from "./tabs/Cancellation";
import { AdminLogin } from "../pages/admin/AdminLogin";
import { AdminPlayers } from "../pages/admin/AdminPlayers";
import { AdminReport } from "../pages/admin/AdminReport";
import { AdminSettings } from "../pages/admin/AdminSettings";
import { AdminStructures } from "../pages/admin/AdminStructures";
import { AdminStructure } from "../pages/admin/AdminStructure";
import { AdminWizard } from "../pages/admin/AdminWizard";

afterEach(() => vi.unstubAllGlobals());

const ME = { "GET /admin/api/auth/me": { email: "admin@example.com" } };
const iso = "2026-10-01T10:00:00.000Z";
const last = (calls: Call[], method: string, path: string) => calls.filter((c) => c.method === method && c.path === path).at(-1);

describe("accesso a due passi", () => {
  test("email e password, poi codice TOTP, poi sessione", async () => {
    const calls = mockFetch({
      "GET /admin/api/auth/config": { configured: true },
      "POST /admin/api/auth/login": { mfaRequired: true, mfaToken: "token-token-token" },
      "POST /admin/api/auth/mfa": { email: "admin@example.com" },
    });
    const user = userEvent.setup();
    renderAdmin(<AdminLogin />, { path: "/admin/accesso", route: "/admin/accesso", extra: [["/admin", <p key="d">dashboard</p>]] });

    expect(await screen.findByRole("heading", { name: "Accesso amministratore" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Continua" })).toBeEnabled());
    await user.type(screen.getByLabelText("Email"), "admin@example.com");
    await user.type(screen.getByLabelText("Password"), "segreta");
    await user.click(screen.getByRole("button", { name: "Continua" }));

    expect(await screen.findByRole("heading", { name: "Secondo fattore" })).toBeInTheDocument();
    expect(last(calls, "POST", "/admin/api/auth/login")?.body).toEqual({ email: "admin@example.com", password: "segreta" });

    await user.type(screen.getByLabelText("Codice"), "123456");
    await user.click(screen.getByRole("button", { name: "Accedi alla UI Admin" }));

    expect(await screen.findByText("dashboard")).toBeInTheDocument();
    expect(last(calls, "POST", "/admin/api/auth/mfa")?.body).toEqual({ mfaToken: "token-token-token", code: "123456" });
  });

  test("codice errato: messaggio e nessuna sessione", async () => {
    mockFetch({
      "GET /admin/api/auth/config": { configured: true },
      "POST /admin/api/auth/login": { mfaRequired: true, mfaToken: "token-token-token" },
      "POST /admin/api/auth/mfa": err(401, "invalid_code"),
    });
    const user = userEvent.setup();
    renderAdmin(<AdminLogin />, { path: "/admin/accesso", route: "/admin/accesso" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Continua" })).toBeEnabled());
    await user.type(screen.getByLabelText("Email"), "a@b.it");
    await user.type(screen.getByLabelText("Password"), "x");
    await user.click(screen.getByRole("button", { name: "Continua" }));
    await user.type(await screen.findByLabelText("Codice"), "000000");
    await user.click(screen.getByRole("button", { name: "Accedi alla UI Admin" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Codice errato.");
  });

  test("amministrazione non configurata: stato dedicato, form disabilitato", async () => {
    mockFetch({ "GET /admin/api/auth/config": { configured: false } });
    renderAdmin(<AdminLogin />, { path: "/admin/accesso", route: "/admin/accesso" });
    expect(await screen.findByRole("alert")).toHaveTextContent("non è configurata");
    expect(screen.getByRole("button", { name: "Continua" })).toBeDisabled();
    expect(screen.getByLabelText("Email")).toBeDisabled();
  });

  test("senza sessione la guardia porta all'accesso", async () => {
    mockFetch({ "GET /admin/api/auth/me": err(401, "admin_unauthenticated") });
    renderAdmin(<AdminStructures />, { path: "/admin", route: "/admin", extra: [["/admin/accesso", <p key="l">pagina accesso</p>]] });
    expect(await screen.findByText("pagina accesso")).toBeInTheDocument();
  });
});

describe("checklist di attivazione", () => {
  test("mostra requisiti bloccanti e avvisi con i testi del catalogo", () => {
    renderAdmin(<Checklist checklist={{ canActivate: false, blocking: ["phone", "call_windows"], warnings: ["coordinates"] }} />, { path: "/", route: "/" });
    expect(screen.getByText("Telefono del gestore verificato")).toBeInTheDocument();
    expect(screen.getByText("Almeno una fascia di chiamata per il telefono")).toBeInTheDocument();
    expect(screen.getByText("Coordinate mancanti: nessuna distanza viene calcolata.")).toBeInTheDocument();
  });

  test("senza blocchi mostra l'esito positivo", () => {
    renderAdmin(<Checklist checklist={{ canActivate: true, blocking: [], warnings: [] }} />, { path: "/", route: "/" });
    expect(screen.getByText("Controlli completati")).toBeInTheDocument();
  });
});

describe("wizard nuova struttura", () => {
  const structure = { id: "11111111-1111-4111-8111-111111111111", version: 1 };
  const fieldId = "22222222-2222-4222-8222-222222222222";
  const noChecks = { canActivate: false, blocking: [], warnings: [] };
  const wizardRoutes = () => ({
    ...ME,
    "GET /api/geo/suggest": { results: [{ label: "Via Roma 1, Roma (RM)", lat: 41.9, lng: 12.5, street: "Via Roma", houseNumber: "1", postalCode: "00186", city: "Roma", province: "RM" }, { label: "Via Persa", lat: 41.9, lng: 12.5, street: "Via Persa", houseNumber: null, postalCode: null, city: null, province: null }] },
    "POST /admin/api/structures": { status: 201, body: { structure, checklist: noChecks } },
    [`PATCH /admin/api/structures/${structure.id}`]: { structure: { ...structure, version: 2 }, checklist: noChecks },
    [`POST /admin/api/structures/${structure.id}/fields`]: { status: 201, body: { field: { id: fieldId } } },
    [`PATCH /admin/api/fields/${fieldId}`]: { field: { id: fieldId } },
    [`PUT /admin/api/structures/${structure.id}/call-windows`]: { timezone: "Europe/Rome", windows: [], exceptions: [] },
    [`POST /admin/api/structures/${structure.id}/manager-invites`]: { status: 201, body: { ok: true, inviteUrl: "https://example.test/gestore/registrazione?invite=x" } },
  });
  const render = () => renderAdmin(<AdminWizard />, { path: "/admin/strutture/nuova", route: "/admin/strutture/nuova", extra: [["/admin", <p key="l">elenco</p>]] });
  const renderWithLink = () =>
    renderAdmin(
      <>
        <AdminWizard />
        <Link to="/fuori">fuori</Link>
      </>,
      { path: "/admin/strutture/nuova", route: "/admin/strutture/nuova", extra: [["/fuori", <p key="f">pagina esterna</p>]] },
    );
  const next = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Continua →" }));

  async function fillStep1(user: ReturnType<typeof userEvent.setup>) {
    await user.type(await screen.findByLabelText("Nome struttura"), "Circolo Prova");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via Roma");
    await user.click(await screen.findByRole("option", { name: "Via Roma 1, Roma (RM)" }));
    expect(screen.getByRole("combobox", { name: "Indirizzo" })).toHaveValue("Via Roma, Roma (RM)");
    expect(screen.getByLabelText("Civico")).toHaveValue("1");
    expect(screen.queryByLabelText("Comune")).toBeNull();
    // il CAP non viene da Photon: campo vuoto da scrivere
    expect(screen.getByLabelText("CAP")).toHaveValue("");
    await user.type(screen.getByLabelText("CAP"), "00187");
  }

  async function fillField(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText("Nome primo campo"), "Campo 1");
    await user.click(screen.getByRole("radio", { name: /Outdoor/ }));
    await user.type(screen.getByLabelText("Prezzo per 90 minuti (€)"), "100");
  }

  async function fillUpToSummary(user: ReturnType<typeof userEvent.setup>) {
    await fillStep1(user);
    await next(user);
    await fillField(user);
    for (const heading of ["Reperibilità", "Disdette", "Riepilogo"]) {
      await next(user);
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    }
  }

  test("cinque passi: avanti e indietro conservano i dati e non salvano nulla sul server", async () => {
    const calls = mockFetch(wizardRoutes());
    const user = userEvent.setup();
    render();

    await fillStep1(user);
    await next(user);
    expect(screen.getByRole("heading", { name: "Campi" })).toBeInTheDocument();
    expect(screen.getByText("2 / 5")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salva bozza" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "← Indietro" }));
    expect(screen.getByLabelText("Nome struttura")).toHaveValue("Circolo Prova");
    await next(user);
    expect(screen.getByRole("button", { name: "Continua →" })).toBeDisabled(); // ambiente obbligatorio
    await fillField(user);
    for (const heading of ["Reperibilità", "Disdette", "Riepilogo"]) {
      await next(user);
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    }
    expect(screen.queryByText("Coordinate non verificate: nessuna distanza viene calcolata.")).not.toBeInTheDocument();
    expect(screen.getByText("La struttura si attiva quando il gestore verifica il telefono.")).toBeInTheDocument();
    expect(screen.queryByText("Telefono del gestore verificato")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  test("«Invia invito» crea struttura, campi e fascia, invita il gestore e mostra «Invito preparato»", async () => {
    const calls = mockFetch(wizardRoutes());
    const user = userEvent.setup();
    render();
    await fillUpToSummary(user);

    await user.type(screen.getByLabelText("Email del gestore"), "gestore@example.com");
    await user.click(screen.getByRole("button", { name: "Invia invito" }));

    const dialog = await screen.findByRole("dialog", { name: "Invito preparato" });
    expect(dialog).toHaveTextContent("INVITO GESTORE");
    expect(dialog).toHaveTextContent("Circolo Prova · gestore@example.com");
    expect(dialog).toHaveTextContent("Abbiamo inviato il link di registrazione a questo indirizzo.");
    const created = last(calls, "POST", "/admin/api/structures")?.body;
    expect(created).toMatchObject({ name: "Circolo Prova", street: "Via Roma", streetNumber: "1", city: "Roma", province: "RM", postalCode: "00187", lat: 41.9, lng: 12.5, cancellationFreeWindowMinutes: 1440 });
    expect(created).not.toHaveProperty("contactName");
    expect(created).not.toHaveProperty("operationalAuthorization");
    expect(last(calls, "POST", `/admin/api/structures/${structure.id}/fields`)?.body).toEqual({ name: "Campo 1", footballType: 7, environment: "outdoor", price90Cents: 10000 });
    expect((last(calls, "PUT", `/admin/api/structures/${structure.id}/call-windows`)?.body as { windows: unknown[] }).windows).toHaveLength(5);
    expect(last(calls, "POST", `/admin/api/structures/${structure.id}/manager-invites`)?.body).toEqual({ email: "gestore@example.com" });
    expect(calls.some((c) => c.path.endsWith("/activate"))).toBe(false);

    // dal dialog finale si torna all'elenco senza chiedere conferma
    await user.click(within(dialog).getByRole("link", { name: "Torna alle strutture" }));
    expect(await screen.findByText("elenco")).toBeInTheDocument();
  });

  test("passo 1: un indirizzo digitato ma non scelto dall'elenco non fa avanzare; il CAP scritto resta", async () => {
    mockFetch(wizardRoutes());
    const user = userEvent.setup();
    render();
    await user.type(await screen.findByLabelText("Nome struttura"), "Circolo Prova");
    await user.type(screen.getByLabelText("CAP"), "00187");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via Roma");
    await next(user);
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Anagrafica" })).toBeInTheDocument();
    // la scelta e poi la modifica del testo: toglie la scelta, non il CAP
    await user.click(screen.getByRole("combobox", { name: "Indirizzo" }));
    await user.click(await screen.findByRole("option", { name: "Via Roma 1, Roma (RM)" }));
    expect(screen.getByLabelText("CAP")).toHaveValue("00187");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), " Zzzzz");
    expect(screen.getByLabelText("CAP")).toHaveValue("00187");
  });

  test("passo 1: una scelta senza comune mostra l'errore e non fa avanzare", async () => {
    mockFetch(wizardRoutes());
    const user = userEvent.setup();
    render();
    await user.type(await screen.findByLabelText("Nome struttura"), "Circolo Prova");
    await user.type(screen.getByLabelText("CAP"), "00187");
    await user.type(screen.getByRole("combobox", { name: "Indirizzo" }), "Via Persa");
    await user.click(await screen.findByRole("option", { name: "Via Persa" }));
    await next(user);
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Anagrafica" })).toBeInTheDocument();
  });

  test("invito fallito: il riprovo aggiorna la stessa struttura, senza un secondo POST", async () => {
    const first = mockFetch({ ...wizardRoutes(), [`POST /admin/api/structures/${structure.id}/manager-invites`]: err(502, "email_failed", "Invio non riuscito") });
    const user = userEvent.setup();
    render();
    await fillUpToSummary(user);
    await user.type(screen.getByLabelText("Email del gestore"), "gestore@example.com");
    await user.click(screen.getByRole("button", { name: "Invia invito" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invio non riuscito");
    expect(first.filter((c) => c.method === "POST" && c.path === "/admin/api/structures")).toHaveLength(1);

    const retry = mockFetch(wizardRoutes());
    await user.click(screen.getByRole("button", { name: "Invia invito" }));
    expect(await screen.findByRole("dialog", { name: "Invito preparato" })).toBeInTheDocument();
    expect(retry.filter((c) => c.method === "POST" && c.path === "/admin/api/structures")).toHaveLength(0);
    expect(last(retry, "PATCH", `/admin/api/structures/${structure.id}`)?.body).toMatchObject({ name: "Circolo Prova", version: 1 });
    expect(last(retry, "PATCH", `/admin/api/fields/${fieldId}`)).toBeDefined();
  });

  test("uscita con dati inseriti: il dialog chiede conferma; restare mantiene il wizard, uscire naviga", async () => {
    mockFetch(wizardRoutes());
    const user = userEvent.setup();
    renderWithLink();
    await user.type(await screen.findByLabelText("Nome struttura"), "Circolo Prova");
    await user.click(screen.getByRole("link", { name: "fuori" }));

    const dialog = await screen.findByRole("dialog", { name: "Uscire senza salvare?" });
    expect(dialog).toHaveTextContent("I dati inseriti per questa struttura andranno persi.");
    await user.click(within(dialog).getByRole("button", { name: "Continua la registrazione" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Uscire senza salvare?" })).not.toBeInTheDocument());
    expect(screen.getByLabelText("Nome struttura")).toHaveValue("Circolo Prova");

    await user.click(screen.getByRole("link", { name: "fuori" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Uscire senza salvare?" })).getByRole("button", { name: "Esci senza salvare" }));
    expect(await screen.findByText("pagina esterna")).toBeInTheDocument();
  });

  test("wizard intatto: nessuna conferma all'uscita", async () => {
    mockFetch(wizardRoutes());
    const user = userEvent.setup();
    renderWithLink();
    await screen.findByLabelText("Nome struttura");
    await user.click(screen.getByRole("link", { name: "fuori" }));
    expect(await screen.findByText("pagina esterna")).toBeInTheDocument();
  });
});

describe("eliminazione di struttura e gestore", () => {
  const structure = {
    id: "33333333-3333-4333-8333-333333333333", name: "Circolo Da Eliminare", status: "active", serviceState: "setup", street: "Via Roma 1", streetNumber: null, postalCode: "00186", city: "Roma", province: null, country: "IT",
    lat: null, lng: null, coordinatesVerified: false, timezone: "Europe/Rome", internalNotes: null, contactName: null, contactPhone: null, preferredChannel: null, cancellationFreeWindowMinutes: 1440, playerCalendarVisible: true,
    operationalAuthorizationAt: iso, managerUserId: null, version: 1, createdAt: iso, updatedAt: iso,
  };
  const detail = { structure, billing: { trialEndsAt: null, stripeCustomerId: null, subscription: null }, fields: [], manager: null, callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] }, checklist: { canActivate: true, blocking: [], warnings: [] } };
  const path = `/admin/api/structures/${structure.id}`;
  const render = () => renderAdmin(<AdminStructure />, { path: "/admin/strutture/:id", route: `/admin/strutture/${structure.id}`, extra: [["/admin", <p key="l">elenco</p>]] });

  test("il pulsante apre la conferma, chiama la DELETE e torna all'elenco", async () => {
    const calls = mockFetch({ ...ME, [`GET ${path}`]: detail, [`DELETE ${path}`]: { status: 204, body: null } });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Elimina struttura e gestore" }));
    const dialog = await screen.findByRole("dialog", { name: "Eliminare struttura e gestore?" });
    expect(dialog).toHaveTextContent("il gestore e tutto lo storico");
    expect(last(calls, "DELETE", path)).toBeUndefined();
    await user.click(within(dialog).getByRole("button", { name: "Elimina struttura e gestore" }));
    expect(await screen.findByText("elenco")).toBeInTheDocument();
    expect(last(calls, "DELETE", path)).toBeDefined();
  });

  test("409 future_bookings: messaggio con il numero e nessuna navigazione", async () => {
    mockFetch({ ...ME, [`GET ${path}`]: detail, [`DELETE ${path}`]: { status: 409, body: { error: { code: "future_bookings", message: "x", count: 3 } } } });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Elimina struttura e gestore" }));
    const dialog = await screen.findByRole("dialog", { name: "Eliminare struttura e gestore?" });
    await user.click(within(dialog).getByRole("button", { name: "Elimina struttura e gestore" }));
    expect(await within(dialog).findByText(/ci sono 3 prenotazioni future/)).toBeInTheDocument();
    expect(screen.queryByText("elenco")).not.toBeInTheDocument();
  });
});

describe("scheda struttura: tab", () => {
  const structure = {
    id: "44444444-4444-4444-8444-444444444444", name: "Circolo Tab", status: "active", serviceState: "setup", street: "Via Roma 1", streetNumber: null, postalCode: "00186", city: "Roma", province: null, country: "IT",
    lat: null, lng: null, coordinatesVerified: false, timezone: "Europe/Rome", internalNotes: null, contactName: null, contactPhone: null, preferredChannel: null, cancellationFreeWindowMinutes: 1440, playerCalendarVisible: true,
    operationalAuthorizationAt: iso, managerUserId: null, version: 1, createdAt: iso, updatedAt: iso,
  };
  const detail = { structure, billing: { trialEndsAt: null, stripeCustomerId: null, subscription: null }, fields: [], manager: null, callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] }, checklist: { canActivate: true, blocking: [], warnings: [] } };
  const render = (query = "") => renderAdmin(<AdminStructure />, { path: "/admin/strutture/:id", route: `/admin/strutture/${structure.id}${query}` });

  test("non c'e' il tab «Storico»", async () => {
    mockFetch({ ...ME, [`GET /admin/api/structures/${structure.id}`]: detail });
    render();
    expect(await screen.findByRole("link", { name: "Panoramica" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Storico" })).not.toBeInTheDocument();
  });

  test("scheda «Abbonamento»: senza abbonamento il vuoto, con un abbonamento stato, rinnovo, prezzo, disdetta, ultimo pagamento e cliente Stripe", async () => {
    mockFetch({ ...ME, [`GET /admin/api/structures/${structure.id}`]: detail });
    const first = render();
    expect(await screen.findByText("Nessun abbonamento.")).toBeInTheDocument();
    first.unmount();
    const billing = {
      trialEndsAt: "2027-01-10T10:00:00.000Z",
      stripeCustomerId: "cus_123",
      subscription: { status: "active", currentPeriodEnd: "2027-02-12T10:00:00.000Z", cancelAtPeriodEnd: true, priceCents: 2900, lastPaymentFailed: true },
    };
    mockFetch({ ...ME, [`GET /admin/api/structures/${structure.id}`]: { ...detail, billing } });
    render();
    const card = (await screen.findByRole("heading", { name: "Abbonamento" })).closest("section")!;
    expect(within(card).getByText("Attivo")).toBeInTheDocument();
    expect(within(card).getByText("Prossimo rinnovo")).toBeInTheDocument();
    expect(within(card).getByText(/29,00/)).toBeInTheDocument();
    expect(within(card).getByText(/^Termina il /)).toBeInTheDocument();
    expect(within(card).getByText("Non riuscito")).toBeInTheDocument();
    expect(within(card).getByText("cus_123")).toBeInTheDocument();
    expect(within(card).getByText("Fine prova")).toBeInTheDocument();
    expect(screen.queryByText("Nessun abbonamento.")).not.toBeInTheDocument();
  });

  test("?tab=storico ricade su Panoramica", async () => {
    mockFetch({ ...ME, [`GET /admin/api/structures/${structure.id}`]: detail });
    render("?tab=storico");
    expect(await screen.findByRole("button", { name: "Elimina struttura e gestore" })).toBeInTheDocument();
    expect(screen.queryByText("Storico delle modifiche")).not.toBeInTheDocument();
  });
});

describe("report: sessioni pertinenti e non (Trello #72, fase E)", () => {
  const session = (over: Record<string, unknown> = {}) => ({
    id: "s1",
    kind: "chat",
    channel: "whatsapp",
    actorRole: "player",
    direction: null,
    startedAt: "2026-11-24T17:05:00.000Z",
    lastActivityAt: "2026-11-24T17:20:00.000Z",
    endedAt: "2026-11-24T17:20:00.000Z",
    state: "closed",
    blockReason: null,
    endReason: "idle",
    pertinence: "relevant",
    priceMicros: 310000,
    partial: false,
    messagesIn: 6,
    messagesOut: 7,
    minutes: 3,
    ...over,
  });
  const page = (items: unknown[], over: Record<string, unknown> = {}) => ({ items, nextCursor: null, counts: { relevant: 128, notRelevant: 14 }, totalCostMicros: 41_200_000, totalPartial: false, costsUpdatedAt: "2026-11-24T09:17:00.000Z", idleMinutes: 30, ...over });
  const expl = (over: Record<string, unknown> = {}) => ({ state: "closed", blockReason: null, endReason: "idle", summary: null, source: "fallback", explanationAt: null, idleMinutes: 30, ...over });
  const render = (route = "/admin/report") => renderAdmin(<AdminReport />, { path: "/admin/report", route });

  test("schede con i conteggi, riepilogo, filtri nell'URL e nessun filtro delle viste rimosse", async () => {
    const calls = mockFetch({ ...ME, "GET /admin/api/report/sessions": page([session()]) });
    const user = userEvent.setup();
    render();

    expect(await screen.findByRole("link", { name: "Sessioni pertinenti (128)" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Sessioni non pertinenti (14)" })).toBeInTheDocument();
    expect(screen.getByText(/^128 sessioni · prezzo presunto totale/)).toBeInTheDocument();
    expect(screen.getByText(/^Costi aggiornati il 24 nov/)).toBeInTheDocument();
    const first = new URLSearchParams(last(calls, "GET", "/admin/api/report/sessions")?.search);
    expect(first.get("pertinenza")).toBe("pertinenti");
    expect(first.get("dataMode")).toBe("real");
    expect(first.get("from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const gone of ["Struttura", "Moltiplicatore", "Tipo di operazione", "Esito"]) expect(screen.queryByLabelText(gone)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Esporta CSV/ })).not.toBeInTheDocument();
    for (const gone of ["Riepilogo", "Per prenotazione", "Casi d'uso", "Operazioni", "Non attribuiti", "Qualità del dato"]) expect(screen.queryByRole("link", { name: gone })).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Canale"), "voice");
    await user.selectOptions(screen.getByLabelText("Stato"), "bloccata");
    await user.selectOptions(screen.getByLabelText("Periodo"), "today");
    await waitFor(() => {
      const s = new URLSearchParams(last(calls, "GET", "/admin/api/report/sessions")?.search);
      expect(s.get("channel")).toBe("voice");
      expect(s.get("stato")).toBe("bloccata");
      expect(s.get("from")).toBe(s.get("to"));
    });
    expect(screen.getByRole("option", { name: "Telefono" })).toBeInTheDocument();
  });

  test("scheda «non pertinenti» e filtri letti dall'URL", async () => {
    const calls = mockFetch({ ...ME, "GET /admin/api/report/sessions": page([], { counts: { relevant: 3, notRelevant: 0 } }) });
    render("/admin/report?vista=non-pertinenti&stato=chiusa&channel=pwa");
    expect(await screen.findByText("Nessuna sessione non pertinente nel periodo scelto.")).toBeInTheDocument();
    const s = new URLSearchParams(last(calls, "GET", "/admin/api/report/sessions")?.search);
    expect(Object.fromEntries(["pertinenza", "stato", "channel"].map((k) => [k, s.get(k)]))).toEqual({ pertinenza: "non-pertinenti", stato: "chiusa", channel: "pwa" });
    expect(screen.getByRole("link", { name: "Sessioni non pertinenti (0)" })).toHaveAttribute("aria-current", "page");
  });

  test("stato vuoto delle pertinenti", async () => {
    mockFetch({ ...ME, "GET /admin/api/report/sessions": page([], { counts: { relevant: 0, notRelevant: 0 }, totalCostMicros: 0 }) });
    render();
    expect(await screen.findByText("Nessuna sessione pertinente nel periodo scelto.")).toBeInTheDocument();
  });

  test("riga apribile: ricevuti, inviati e minuti; «—» quando il dato manca; badge Parziale e In valutazione", async () => {
    mockFetch({
      ...ME,
      "GET /admin/api/report/sessions": page([
        session(),
        session({ id: "s2", state: "active", endedAt: null, endReason: null, pertinence: "pending", partial: true, messagesIn: null, messagesOut: null, minutes: null, actorRole: "gestore", channel: "voice", kind: "voice" }),
      ]),
    });
    const user = userEvent.setup();
    render();

    const toggles = await screen.findAllByRole("button", { name: /\d{2}:\d{2}/ });
    expect(toggles).toHaveLength(2);
    expect(screen.getByText("Giocatore · WhatsApp")).toBeInTheDocument();
    expect(screen.getByText("Gestore · Telefono")).toBeInTheDocument();
    expect(screen.getByText("Chiusa", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("In corso", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("In valutazione")).toBeInTheDocument();
    expect(screen.getByText("Parziale")).toBeInTheDocument();
    expect(screen.getAllByText("Prezzo presunto")).toHaveLength(2);
    expect(screen.getByText("Alcuni costi non sono ancora disponibili: il prezzo può salire.")).toHaveProperty("hidden", false);

    const first = toggles[0]!;
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(first.getAttribute("aria-controls")!)).toHaveAttribute("hidden");
    await user.click(first);
    expect(screen.getByRole("button", { expanded: true })).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(first.getAttribute("aria-controls")!)!;
    expect(panel).not.toHaveAttribute("hidden");
    expect(within(panel).getByText("Messaggi ricevuti").nextElementSibling).toHaveTextContent("6");
    expect(within(panel).getByText("Messaggi inviati").nextElementSibling).toHaveTextContent("7");
    expect(within(panel).getByText("Minuti di conversazione").nextElementSibling).toHaveTextContent("3");

    // si apre una riga alla volta
    await user.click(screen.getByRole("button", { expanded: false }));
    const second = document.getElementById(screen.getByRole("button", { expanded: true }).getAttribute("aria-controls")!)!;
    for (const l of ["Messaggi ricevuti", "Messaggi inviati", "Minuti di conversazione"]) expect(within(second).getByText(l).nextElementSibling).toHaveTextContent("—");
    expect(document.getElementById(first.getAttribute("aria-controls")!)).toHaveAttribute("hidden");
  });

  test("«Dettagli» con il sommario dell'assistente: motivo fisso, sommario e nota", async () => {
    const calls = mockFetch({
      ...ME,
      "GET /admin/api/report/sessions": page([session({ id: "s7", state: "blocked", blockReason: "rate_limit_hour", endedAt: null, endReason: null, startedAt: "2026-11-24T15:30:00.000Z" })]),
      "GET /admin/api/report/sessions/s7/explanation": expl({ state: "blocked", blockReason: "rate_limit_hour", endReason: null, summary: "L'utente cercava un campo per una partita.", source: "llm" }),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: /\d{2}:\d{2}/ }));
    await user.click(screen.getByRole("button", { name: "Dettagli" }));

    const dlg = await screen.findByRole("dialog", { name: "Perché questa sessione è bloccata" });
    expect(within(dlg).getByText(/^SESSIONE DEL 24 NOV/)).toBeInTheDocument();
    expect(await within(dlg).findByText("L'utente ha superato il limite orario di messaggi: AgenteProva ha smesso di rispondere.")).toBeInTheDocument();
    expect(within(dlg).getByText("L'utente cercava un campo per una partita.")).toBeInTheDocument();
    expect(within(dlg).getByText("Spiegazione generata automaticamente. Il testo dei messaggi non è mostrato.")).toBeInTheDocument();
    expect(within(dlg).getByText("Bloccata")).toBeInTheDocument();
    expect(calls.filter((c) => c.path === "/admin/api/report/sessions/s7/explanation")).toHaveLength(1);

    await user.click(within(dlg).getByRole("button", { name: "Chiudi" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Perché questa sessione è bloccata" })).not.toBeInTheDocument());
  });

  test("«Dettagli» di ripiego: solo il motivo dai testi fissi, con i minuti di inattività", async () => {
    mockFetch({
      ...ME,
      "GET /admin/api/report/sessions": page([session({ id: "s8" })]),
      "GET /admin/api/report/sessions/s8/explanation": expl({ idleMinutes: 45 }),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: /\d{2}:\d{2}/ }));
    await user.click(screen.getByRole("button", { name: "Dettagli" }));
    const dlg = await screen.findByRole("dialog", { name: "Perché questa sessione è chiusa" });
    expect(await within(dlg).findByText("La sessione si è chiusa dopo 45 minuti senza messaggi.")).toBeInTheDocument();
    expect(within(dlg).getByText("Spiegazione ricavata dai dati della sessione. Il testo dei messaggi non è mostrato.")).toBeInTheDocument();
    expect(within(dlg).queryByText(/Spiegazione generata/)).not.toBeInTheDocument();
  });

  test("«Dettagli»: errore con nuovo tentativo", async () => {
    let n = 0;
    mockFetch({
      ...ME,
      "GET /admin/api/report/sessions": page([session({ id: "s9", state: "active", endedAt: null, endReason: null })]),
      "GET /admin/api/report/sessions/s9/explanation": () => (++n === 1 ? err(500, "boom") : expl({ state: "active", endReason: null })),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: /\d{2}:\d{2}/ }));
    await user.click(screen.getByRole("button", { name: "Dettagli" }));
    const dlg = await screen.findByRole("dialog", { name: "Perché questa sessione è in corso" });
    expect(await within(dlg).findByText("Non riesco a recuperare la spiegazione.")).toBeInTheDocument();
    await user.click(within(dlg).getByRole("button", { name: "Riprova" }));
    expect(await within(dlg).findByText("La sessione è in corso: si chiude dopo 30 minuti senza messaggi.")).toBeInTheDocument();
  });

  test("singolari, prezzo sotto il centesimo, «Parziale» accanto al totale, chiamata in corso", async () => {
    mockFetch({
      ...ME,
      "GET /admin/api/report/sessions": page([session({ id: "v1", kind: "voice", channel: "voice", state: "active", endedAt: null, endReason: null, priceMicros: 4000 })], { counts: { relevant: 1, notRelevant: 0 }, totalCostMicros: 41_200_000, totalPartial: true }),
      "GET /admin/api/report/sessions/v1/explanation": expl({ state: "active", endReason: null }),
    });
    const user = userEvent.setup();
    render();
    expect(await screen.findByText(/^1 sessione · prezzo presunto totale 41,20/)).toBeInTheDocument();
    expect(screen.getAllByText("Parziale")).toHaveLength(1);
    expect(screen.getByText(/< 0,01/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\d{2}:\d{2}/ }));
    await user.click(screen.getByRole("button", { name: "Dettagli" }));
    expect(await screen.findByText("La chiamata è in corso.")).toBeInTheDocument();
  });

  test("«Mostra altre sessioni» chiede la pagina successiva con il cursore", async () => {
    const calls = mockFetch({
      ...ME,
      "GET /admin/api/report/sessions": (c: Call) =>
        new URLSearchParams(c.search).get("cursor") ? page([session({ id: "s11", startedAt: "2026-11-20T10:00:00.000Z" })]) : page([session({ id: "s10" })], { nextCursor: "2026-11-24T17:05:00.000Z|s10" }),
    });
    const user = userEvent.setup();
    render();
    expect((await screen.findAllByRole("button", { name: /\d{2}:\d{2}/ })).length).toBe(1);
    await user.click(screen.getByRole("button", { name: "Mostra altre sessioni" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /\d{2}:\d{2}/ })).toHaveLength(2));
    expect(new URLSearchParams(last(calls, "GET", "/admin/api/report/sessions")?.search).get("cursor")).toBe("2026-11-24T17:05:00.000Z|s10");
    expect(screen.queryByRole("button", { name: "Mostra altre sessioni" })).not.toBeInTheDocument();
  });

  test("«Listino prezzi»: collegamento secondario, listino con la valuta e i costi Telnyx non abbinati", async () => {
    const price = {
      versions: [{ version: "telnyx-api-2026-11-24", contentHash: "h", validFrom: iso, entries: [{ provider: "telnyx_messaging", metric: "message_out", model: null, unit: "message", unitPriceMicros: 5000, currency: "USD" }] }],
      markup: { default: 2 },
      creditsPerEur: 100,
      trialCredits: 500,
      unmatchedCostRecords: 4,
    };
    const calls = mockFetch({ ...ME, "GET /admin/api/report/sessions": page([session()]), "GET /admin/api/report/price-list": price });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("link", { name: "Listino prezzi" }));
    expect(await screen.findByText("4 costi Telnyx non ancora abbinati")).toBeInTheDocument();
    expect(screen.getByText(/telnyx-api-2026-11-24/)).toBeInTheDocument();
    expect(screen.getByText("0,0050 USD")).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("vista=listino");
    expect(last(calls, "GET", "/admin/api/report/price-list")).toBeDefined();
    // dal listino si torna alle schede
    await user.click(screen.getByRole("link", { name: /^Sessioni non pertinenti/ }));
    expect(screen.getByTestId("where")).toHaveTextContent("vista=non-pertinenti");
  });

  test("toParams: preset di periodo, canale e stato", () => {
    const now = new Date(2026, 9, 15);
    const f = readFilters(new URLSearchParams("periodo=7&channel=whatsapp&stato=chiusa"));
    expect(toParams(f, now)).toEqual({ from: "2026-10-09", to: "2026-10-15", dataMode: "real", channel: "whatsapp", stato: "chiusa" });
    expect(toParams(readFilters(new URLSearchParams("periodo=range&from=2026-01-01&to=2026-01-31&stato=boh")), now)).toMatchObject({ from: "2026-01-01", to: "2026-01-31", dataMode: "real", stato: undefined });
    expect(readFilters(new URLSearchParams("vista=ops")).view).toBe("pertinenti");
  });
});

describe("disdette", () => {
  test("esempio calcolato: sabato 21:00 con 24 ore di preavviso è venerdì 21:00", () => {
    expect(untilParts(24)).toEqual({ day: 5, time: "21:00" });
    expect(untilParts(0)).toEqual({ day: 6, time: "21:00" });
  });
});

describe("campi della struttura (admin)", () => {
  const sid = "11111111-1111-4111-8111-111111111111";
  const fid = "22222222-2222-4222-8222-222222222222";
  const field = { id: fid, structureId: sid, name: "Campo 1", footballType: 7, environment: "outdoor", surface: null, price90Cents: 6000, status: "active", photoUrl: null, preferred: true } as const;

  test("il preferito ha il badge in tabella e il dialog invia «preferred»", async () => {
    const calls = mockFetch({ ...ME, [`PATCH /admin/api/fields/${fid}`]: { field } });
    const user = userEvent.setup();
    renderAdmin(<Fields structureId={sid} fields={[field, { ...field, id: "x", name: "Campo 2", preferred: false }]} />, { path: "/", route: "/" });
    expect(screen.getAllByText("Preferito")).toHaveLength(1);
    expect(screen.getByText(/Ambiente e prezzo appartengono al singolo campo/)).not.toBeVisible();
    expect(within(screen.getByRole("heading", { level: 2 })).getByRole("button", { name: "Informazioni" })).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: "Modifica" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Modifica Campo 1" });
    expect(within(dialog).getByLabelText(/Campo preferito per il calcio a 7/)).toBeChecked();
    expect(within(dialog).getByLabelText("Foto del campo")).toBeInTheDocument();
    await user.click(within(dialog).getByLabelText(/Campo preferito per il calcio a 7/));
    await user.click(within(dialog).getByRole("button", { name: "Salva campo" }));
    await waitFor(() => expect(last(calls, "PATCH", `/admin/api/fields/${fid}`)?.body).toMatchObject({ preferred: false }));
  });
});

describe("disponibilità (admin, Trello #103)", () => {
  const sid = "11111111-1111-4111-8111-111111111111";
  const slot = (h: number, state: string, source: string | null) => ({ startAt: `2026-12-03T${String(h).padStart(2, "0")}:00:00.000Z`, endAt: `2026-12-03T${String(h + 1).padStart(2, "0")}:00:00.000Z`, state, checking: false, symbol: "", source, declaredAt: iso, version: 1, bookingCode: null });

  test("VERIFIED_FREE e DELEGATED_FREE (anche nelle osservazioni grezze) si leggono «Disponibile»; la legenda ha un solo «Disponibile» e nessun «Affidato»; la colonna Fonte resta", async () => {
    mockFetch({
      ...ME,
      [`GET /admin/api/structures/${sid}/availability`]: {
        date: "2026-12-03",
        timezone: "Europe/Rome",
        fields: [{ fieldId: "22222222-2222-4222-8222-222222222222", fieldName: "Campo 1", footballType: 5, slots: [slot(8, "VERIFIED_FREE", "check"), slot(9, "DELEGATED_FREE", "delegation")] }],
        latestObservations: [{ fieldName: "Campo 1", source: "delegation", startAt: iso, endAt: iso, at: iso, state: "DELEGATED_FREE" }],
      },
    });
    renderAdmin(<Availability structureId={sid} />, { path: "/", route: "/" });
    await screen.findByText("Dettaglio delle finestre");
    // legenda, due righe del dettaglio, una osservazione recente: «Disponibile» ovunque
    const open = screen.getAllByText("Disponibile");
    expect(open.length).toBeGreaterThanOrEqual(4);
    const legend = screen.getAllByRole("listitem").filter((li) => li.textContent === "Disponibile");
    expect(legend).toHaveLength(1);
    expect(screen.queryByText(/Affidato/)).toBeNull();
    expect(screen.queryByText(/Libero segnalato/)).toBeNull();
    expect(screen.getAllByText("Fonte", { selector: "th" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("delegation").length).toBeGreaterThanOrEqual(2);
  });
});

describe("disponibilità (admin, #108): blocco di spostamento", () => {
  const sid = "11111111-1111-4111-8111-111111111111";
  test("EXTERNAL_BUSY con moveHold si legge «Spostamento in attesa» (legenda, cella e dettaglio); senza moveHold resta «Occupato rilevato»", async () => {
    const at = (h: number) => ({ startAt: `2026-12-03T${String(h).padStart(2, "0")}:00:00.000Z`, endAt: `2026-12-03T${String(h + 1).padStart(2, "0")}:00:00.000Z`, state: "EXTERNAL_BUSY", checking: false, symbol: "", source: "external_event", declaredAt: iso, version: 1, bookingCode: null });
    mockFetch({
      ...ME,
      [`GET /admin/api/structures/${sid}/availability`]: {
        date: "2026-12-03",
        timezone: "Europe/Rome",
        fields: [{ fieldId: "22222222-2222-4222-8222-222222222222", fieldName: "Campo 1", footballType: 5, slots: [{ ...at(8), moveHold: { bookingId: "b", requestedBy: "player" } }, at(9)] }],
        latestObservations: [],
      },
    });
    renderAdmin(<Availability structureId={sid} />, { path: "/", route: "/" });
    await screen.findByText("Dettaglio delle finestre");
    expect(screen.getAllByRole("listitem").filter((li) => li.textContent === "Spostamento in attesa")).toHaveLength(1);
    expect(screen.getAllByText("Spostamento in attesa", { selector: "td" })).toHaveLength(1);
    expect(screen.getAllByText("Occupato rilevato", { selector: "td" })).toHaveLength(1);
    expect(screen.getByRole("gridcell", { name: /Spostamento in attesa/ })).toBeInTheDocument();
  });
});

describe("impostazioni", () => {
  const values = { gestorePushAckSeconds: 90, gestoreCheckFallbackMinutes: 15, gestoreFieldChoiceMinutes: 10, phoneRetryIntervalMin: 10, phoneRetryMax: 3, accountDeletionGraceDays: 30, agentTurnsPerHour: 60, agentTurnsPerDay: 200, noticeAlertDays: 3, phoneConcurrentCalls: 3, phoneBusyDeferSec: 90, usdEurRate: 0.92, playerPlanPriceEur: 4.99, gestorePlanPriceEur: 29, playerTrialDays: 14, gestoreTrialDays: 30, playerFreeDailyTokens: 20000 };
  const data = { settings: { ...values, phoneRetryMax: 5 }, defaults: values, version: 4 };
  const render = () => renderAdmin(<AdminSettings />, { path: "/admin/impostazioni", route: "/admin/impostazioni" });

  test("mostra i valori e il predefinito, il totale delle chiamate segue il campo", async () => {
    mockFetch({ ...ME, "GET /admin/api/settings": data });
    render();
    const retries = await screen.findByLabelText("Richiami dopo la prima chiamata");
    expect(retries).toHaveValue(5);
    expect(screen.getByLabelText("Attesa della risposta scritta (minuti)")).toHaveValue(15);
    expect(screen.getByText(/Con 5 richiami i tentativi per ogni domanda sono al massimo 6\. La chiamata che chiede quale campo è libero, dopo un «sì» senza campo, conta a parte\. Con 0 non si richiama\. Predefinito: 3\./)).toBeInTheDocument();
    expect(screen.getByText(/Predefinito: 200\./)).toBeInTheDocument();
  });

  test("manutenzione: due caselle separate, l'avviso compare solo da spuntata e si salva con le impostazioni (Trello #130)", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ ...ME, "GET /admin/api/settings": data, "PUT /admin/api/settings": { ...data, version: 5 } });
    render();
    const player = await screen.findByRole("checkbox", { name: "Manutenzione per i giocatori" });
    expect(screen.getByRole("checkbox", { name: "Manutenzione per i gestori" })).not.toBeChecked();
    expect(screen.queryByText("Con la manutenzione attiva i giocatori non possono cercare né prenotare.")).not.toBeInTheDocument();
    await user.click(player);
    expect(screen.getByText("Con la manutenzione attiva i giocatori non possono cercare né prenotare.")).toBeInTheDocument();
    expect(screen.queryByText(/i gestori non possono rispondere/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Salva impostazioni" }));
    await waitFor(() => expect(last(calls, "PUT", "/admin/api/settings")?.body).toEqual({ ...data.settings, version: 4, maintenance: { player: true, gestore: false } }));
  });

  test("la scheda «Piani e prove» mostra i cinque campi con i valori (Trello #115)", async () => {
    mockFetch({ ...ME, "GET /admin/api/settings": data });
    render();
    expect(await screen.findByRole("heading", { name: /Piani e prove/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Prezzo del piano Completo (€ al mese)")).toHaveValue("4,99");
    expect(screen.getByLabelText("Prezzo dell'abbonamento gestore (€ al mese)")).toHaveValue("29");
    expect(screen.getByLabelText("Giorni di prova dei giocatori")).toHaveValue(14);
    expect(screen.getByLabelText("Giorni di prova dei gestori")).toHaveValue(30);
    expect(screen.getByLabelText("Token al giorno nel piano Free")).toHaveValue(20000);
  });

  test("salva con la versione e mostra il messaggio", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ ...ME, "GET /admin/api/settings": data, "PUT /admin/api/settings": { ...data, version: 5 } });
    render();
    const hour = await screen.findByLabelText("Messaggi in un'ora");
    await user.clear(hour);
    await user.type(hour, "80");
    await user.click(screen.getByRole("button", { name: "Salva impostazioni" }));
    await waitFor(() => expect(last(calls, "PUT", "/admin/api/settings")?.body).toEqual({ ...data.settings, agentTurnsPerHour: 80, version: 4, maintenance: { player: false, gestore: false } }));
    expect(await screen.findByText("Impostazioni salvate.")).toBeInTheDocument();
  });

  test("il cambio USD → EUR si scrive con la virgola e parte come numero", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ ...ME, "GET /admin/api/settings": data, "PUT /admin/api/settings": { ...data, version: 5 } });
    render();
    const rate = await screen.findByLabelText("Cambio USD → EUR");
    expect(rate).toHaveValue("0,92");
    expect(screen.getByText(/Predefinito: 0,92\./)).toBeInTheDocument();
    await user.clear(rate);
    await user.type(rate, "0,95");
    await user.click(screen.getByRole("button", { name: "Salva impostazioni" }));
    await waitFor(() => expect(last(calls, "PUT", "/admin/api/settings")?.body).toEqual({ ...data.settings, usdEurRate: 0.95, version: 4, maintenance: { player: false, gestore: false } }));
    await user.clear(rate);
    await user.type(rate, "0,12345");
    expect(await screen.findByText("Inserisci un numero tra 0,1 e 10, con la virgola per i decimali.")).toBeInTheDocument();
  });

  test("versione obsoleta: mostra il conflitto", async () => {
    const user = userEvent.setup();
    mockFetch({ ...ME, "GET /admin/api/settings": data, "PUT /admin/api/settings": err(409, "version_conflict") });
    render();
    await screen.findByLabelText("Messaggi in un'ora");
    await user.click(screen.getByRole("button", { name: "Salva impostazioni" }));
    expect(await screen.findByText("Le impostazioni sono state modificate da qualcun altro. Ricarica la pagina.")).toBeInTheDocument();
  });

  test("Telnyx rifiuta il limite: mostra che nulla è stato salvato", async () => {
    const user = userEvent.setup();
    mockFetch({ ...ME, "GET /admin/api/settings": data, "PUT /admin/api/settings": err(502, "provider_rejected") });
    render();
    await screen.findByLabelText("Messaggi in un'ora");
    await user.click(screen.getByRole("button", { name: "Salva impostazioni" }));
    expect(await screen.findByText("Non è stato possibile impostare il nuovo limite di chiamate sulla linea telefonica. Nessuna impostazione è stata salvata.")).toBeInTheDocument();
  });

  test("un predefinito fuori intervallo non blocca il caricamento: errore sul campo", async () => {
    mockFetch({ ...ME, "GET /admin/api/settings": { settings: { ...values, phoneRetryMax: 50 }, defaults: { ...values, phoneRetryMax: 50 }, version: 1 } });
    render();
    expect(await screen.findByLabelText("Richiami dopo la prima chiamata")).toHaveValue(50);
    expect(screen.getByText("Inserisci un numero intero tra 0 e 10.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salva impostazioni" })).toBeDisabled();
  });

  test("fuori intervallo: errore sul campo e salvataggio bloccato", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ ...ME, "GET /admin/api/settings": data });
    render();
    const retries = await screen.findByLabelText("Richiami dopo la prima chiamata");
    await user.clear(retries);
    await user.type(retries, "11");
    expect(screen.getByText("Inserisci un numero intero tra 0 e 10.")).toBeInTheDocument();
    expect(screen.queryByText(/i tentativi per ogni domanda/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salva impostazioni" })).toBeDisabled();
    expect(last(calls, "PUT", "/admin/api/settings")).toBeUndefined();
  });
});

describe("giocatori e piani (Trello #115)", () => {
  const player = { id: "p1", name: "Mario Rossi", email: "mario@example.com", phoneE164: "+393331234567", createdAt: iso, plan: "trial", trialEndsAt: "2026-10-15T10:00:00.000Z", planChangedAt: null };

  test("elenca i giocatori e cambia il piano dal select", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({
      ...ME,
      "GET /admin/api/players": { players: [player], total: 1 },
      "PUT /admin/api/players/p1/plan": { ...player, plan: "free" },
    });
    renderAdmin(<AdminPlayers />, { path: "/admin/giocatori", route: "/admin/giocatori" });
    expect(await screen.findByText("Mario Rossi")).toBeInTheDocument();
    expect(screen.getByText("mario@example.com · +393331234567")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Piano di Mario Rossi"), "free");
    await waitFor(() => expect(last(calls, "PUT", "/admin/api/players/p1/plan")?.body).toEqual({ plan: "free" }));
    expect(await screen.findByText("Piano aggiornato.")).toBeInTheDocument();
  });

  test("senza risultati: messaggio vuoto", async () => {
    mockFetch({ ...ME, "GET /admin/api/players": { players: [], total: 0 } });
    renderAdmin(<AdminPlayers />, { path: "/admin/giocatori", route: "/admin/giocatori" });
    expect(await screen.findByText("Nessun giocatore corrisponde alla ricerca.")).toBeInTheDocument();
  });
});

describe("report per struttura (Trello #115)", () => {
  const costs = { bookings: 0, playerAiMicros: 0, whatsappMessageMicros: 0, whatsappTemplateMicros: 0, totalMicros: 0, missingEvents: 0 };

  test("righe, riga «Non attribuito» e totali", async () => {
    const calls = mockFetch({
      ...ME,
      "GET /admin/api/report/structures": {
        filters: { from: iso, to: iso },
        rows: [{ structureId: "s1", name: "Campo Verde", ...costs, bookings: 4, playerAiMicros: 1_500_000, whatsappMessageMicros: 500_000, whatsappTemplateMicros: 250_000, totalMicros: 2_250_000 }],
        unattributed: { structureId: null, name: null, ...costs, playerAiMicros: 100_000, totalMicros: 100_000 },
        totals: { ...costs, bookings: 4, playerAiMicros: 1_600_000, whatsappMessageMicros: 500_000, whatsappTemplateMicros: 250_000, totalMicros: 2_350_000 },
      },
    });
    renderAdmin(<AdminReport />, { path: "/admin/report", route: "/admin/report?vista=strutture" });
    expect(await screen.findByText("Campo Verde")).toBeInTheDocument();
    expect(screen.getByText("Non attribuito")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /WhatsApp · template/ })).toBeInTheDocument();
    const foot = screen.getAllByRole("row").at(-1)!;
    expect(within(foot).getByText("Totale")).toBeInTheDocument();
    expect(last(calls, "GET", "/admin/api/report/structures")?.search).toContain("dataMode=real");
    expect(last(calls, "GET", "/admin/api/report/sessions")).toBeUndefined();
  });

  test("senza costi: messaggio vuoto", async () => {
    mockFetch({
      ...ME,
      "GET /admin/api/report/structures": { filters: { from: iso, to: iso }, rows: [], unattributed: { structureId: null, name: null, ...costs }, totals: costs },
    });
    renderAdmin(<AdminReport />, { path: "/admin/report", route: "/admin/report?vista=strutture" });
    expect(await screen.findByText("Nessun costo nel periodo.")).toBeInTheDocument();
  });
});
