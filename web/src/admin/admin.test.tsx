import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Checklist } from "./Checklist";
import { mockFetch, err, renderAdmin, type Call } from "./testing";
import { readFilters, toParams } from "./report";
import { Fields } from "./tabs/Fields";
import { untilParts } from "./tabs/Cancellation";
import { AdminLogin } from "../pages/admin/AdminLogin";
import { AdminCycle } from "../pages/admin/AdminCycle";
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
    lat: null, lng: null, coordinatesVerified: false, timezone: "Europe/Rome", internalNotes: null, contactName: null, contactPhone: null, preferredChannel: null, cancellationFreeWindowMinutes: 1440,
    operationalAuthorizationAt: iso, managerUserId: null, version: 1, createdAt: iso, updatedAt: iso,
  };
  const detail = { structure, fields: [], manager: null, callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] }, checklist: { canActivate: true, blocking: [], warnings: [] } };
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
    lat: null, lng: null, coordinatesVerified: false, timezone: "Europe/Rome", internalNotes: null, contactName: null, contactPhone: null, preferredChannel: null, cancellationFreeWindowMinutes: 1440,
    operationalAuthorizationAt: iso, managerUserId: null, version: 1, createdAt: iso, updatedAt: iso,
  };
  const detail = { structure, fields: [], manager: null, callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] }, checklist: { canActivate: true, blocking: [], warnings: [] } };
  const render = (query = "") => renderAdmin(<AdminStructure />, { path: "/admin/strutture/:id", route: `/admin/strutture/${structure.id}${query}` });

  test("non c'e' il tab «Storico»", async () => {
    mockFetch({ ...ME, [`GET /admin/api/structures/${structure.id}`]: detail });
    render();
    expect(await screen.findByRole("link", { name: "Panoramica" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Storico" })).not.toBeInTheDocument();
  });

  test("?tab=storico ricade su Panoramica", async () => {
    mockFetch({ ...ME, [`GET /admin/api/structures/${structure.id}`]: detail });
    render("?tab=storico");
    expect(await screen.findByRole("button", { name: "Elimina struttura e gestore" })).toBeInTheDocument();
    expect(screen.queryByText("Storico delle modifiche")).not.toBeInTheDocument();
  });
});

describe("report: i filtri diventano parametri di query", () => {
  const bucket = { operations: 2, completed: 1, notCompleted: 1, noBooking: 0, open: 0, costMicros: 1500, priceMicros: 3000, credits: 1, events: 3, missingEvents: 0, byType: {}, byGroup: { prenotazione: { count: 2, costMicros: 1500 } }, coverage: 1, completeCostPercent: 100 };
  const perBooking = { bookings: 1, directMicros: 1500, fullMicros: 1500 };
  const sid = "33333333-3333-4333-8333-333333333333";
  const routes = {
    ...ME,
    "GET /admin/api/structures": { stats: { total: 1, byStatus: { active: 1 }, fields: 1, footballTypes: [5], toComplete: { count: 0, firstReason: null } }, page: 1, pageSize: 100, total: 1, items: [{ id: sid, name: "Circolo Prova", city: "Roma", address: "Via Roma 1", status: "active", serviceState: "trial", fieldCount: 1, footballTypes: [5], incomplete: null, updatedAt: iso }] },
    "GET /admin/api/report/summary": {
      filters: { dataMode: "real", from: iso, to: iso, structureId: null, channel: null, markup: 2 },
      totals: bucket,
      structures: [{ ...bucket, structureId: sid, name: "Circolo Prova", costPerCompletedBooking: perBooking }],
      unattributed: { ...bucket, operations: 0, costMicros: 0 },
      costPerCompletedBooking: perBooking,
      conversations: {},
    },
  };

  test("dati, struttura, non attribuiti, canale, moltiplicatore e periodo", async () => {
    const calls = mockFetch(routes);
    const user = userEvent.setup();
    renderAdmin(<AdminReport />, { path: "/admin/report", route: "/admin/report" });

    expect(await screen.findByRole("heading", { name: "Riepilogo per struttura e periodo" })).toBeInTheDocument();
    const first = last(calls, "GET", "/admin/api/report/summary");
    expect(first?.search).toContain("dataMode=real");
    expect(first?.search).toMatch(/from=\d{4}-\d{2}-\d{2}/);

    expect(screen.queryByLabelText("Dati")).toBeNull();

    await user.selectOptions(screen.getByLabelText("Struttura"), sid);
    await waitFor(() => expect(last(calls, "GET", "/admin/api/report/summary")?.search).toContain(`structureId=${sid}`));

    await user.selectOptions(screen.getByLabelText("Struttura"), "unattributed");
    await waitFor(() => {
      const s = last(calls, "GET", "/admin/api/report/summary")?.search ?? "";
      expect(s).toContain("unattributed=1");
      expect(s).not.toContain("structureId");
    });

    await user.selectOptions(screen.getByLabelText("Canale"), "whatsapp");
    await user.type(screen.getByLabelText("Moltiplicatore"), "1.5");
    await user.selectOptions(screen.getByLabelText("Periodo"), "today");
    await waitFor(() => {
      const s = new URLSearchParams(last(calls, "GET", "/admin/api/report/summary")?.search);
      expect(s.get("channel")).toBe("whatsapp");
      expect(s.get("markup")).toBe("1.5");
      expect(s.get("from")).toBe(s.get("to"));
    });

    expect(screen.getByRole("link", { name: "Esporta CSV" }).getAttribute("href")).toContain("dataMode=real");
    expect(screen.getByRole("link", { name: "Esporta CSV per evento" }).getAttribute("href")).toContain("level=event");
  });

  test("l'elenco operazioni usa filtri tipo ed esito e la query dell'URL", async () => {
    const calls = mockFetch({ ...routes, "GET /admin/api/report/operations": { items: [], nextCursor: null } });
    renderAdmin(<AdminReport />, { path: "/admin/report", route: `/admin/report?vista=ops&structureId=${sid}&dataMode=real&type=search&outcome=completed` });
    expect(await screen.findByText("Nessuna operazione per questi filtri.")).toBeInTheDocument();
    const s = new URLSearchParams(last(calls, "GET", "/admin/api/report/operations")?.search);
    expect(Object.fromEntries(["structureId", "dataMode", "type", "outcome"].map((k) => [k, s.get(k)]))).toEqual({ structureId: sid, dataMode: "real", type: "search", outcome: "completed" });
  });

  test("toParams: preset di periodo e mappatura di «non attribuiti»", () => {
    const now = new Date(2026, 9, 15);
    const f = readFilters(new URLSearchParams("periodo=7&structureId=unattributed&markup=2"));
    expect(toParams(f, now)).toMatchObject({ from: "2026-10-09", to: "2026-10-15", unattributed: true, structureId: undefined, markup: 2, dataMode: "real" });
    expect(toParams(readFilters(new URLSearchParams("periodo=range&from=2026-01-01&to=2026-01-31")), now)).toMatchObject({ from: "2026-01-01", to: "2026-01-31", dataMode: "real" });
  });
});

describe("disdette", () => {
  test("esempio calcolato: sabato 21:00 con 24 ore di preavviso è venerdì 21:00", () => {
    expect(untilParts(24)).toEqual({ day: 5, time: "21:00" });
    expect(untilParts(0)).toEqual({ day: 6, time: "21:00" });
  });
});

describe("report: ciclo di prenotazione (docs/07 §11)", () => {
  const sid = "44444444-4444-4444-8444-444444444444";
  const items = { request: 400, searching: 70, check_unanswered: 0, check_yes: 1000, check_no: 0, fallback_call: 0, confirmation: 400, notice: 600, conflict: 0 };
  const cycle = { searchId: sid, searchedAt: iso, channel: "pwa", outcome: "auto_first_choice", lostInArbitration: true, structureName: "Circolo Prova", costMicros: 2470, items, checksOpened: 1, checksReused: 2, events: 6, missingEvents: 1, coverage: 5 / 6 };
  const routes = {
    ...ME,
    "GET /admin/api/report/cycles": { items: [cycle], nextCursor: null, totals: { cycles: 1, costMicros: 2470, events: 6, missingEvents: 1, coverage: 5 / 6 } },
    "GET /admin/api/report/use-cases": {
      cycles: 1,
      byItem: Object.keys(items).map((item) => ({ item, cycles: item === "request" ? 1 : 0, costMicros: 10, avgMicros: 10, medianMicros: 10, minMicros: 10, maxMicros: 10, events: 1, missingEvents: 0, coverage: 1, byChannel: item === "check_yes" ? { whatsapp: 1000 } : {} })),
      byOutcome: [{ outcome: "auto_first_choice", cycles: 1, costMicros: 2470, avgMicros: 2470, medianMicros: 2470, avgByItem: items }],
      lostInArbitration: 1,
      reusedChecks: 2,
      outOfCycle: [{ kind: "conversation_player", operations: 3, costMicros: 120, events: 3, missingEvents: 0 }],
      reconciliation: { periodMicros: 150, periodEvents: 5, periodMissingEvents: 0, outOfCycleMicros: 120, cyclesInPeriodMicros: 20, otherCyclesMicros: 10, diffMicros: 0 },
    },
  };

  test("«Per prenotazione»: una riga per ciclo con esito, flag, voci, filtro esito e CSV per ciclo", async () => {
    const calls = mockFetch(routes);
    const user = userEvent.setup();
    renderAdmin(<AdminReport />, { path: "/admin/report", route: "/admin/report?vista=cycles&markup=3&structureId=abc" });

    expect(await screen.findByText("Prenotata · prima scelta automatica")).toBeInTheDocument();
    expect(screen.getByText("persa in arbitraggio")).toBeInTheDocument();
    expect(screen.getByText("Circolo Prova")).toBeInTheDocument();
    for (const voce of ["Richiesta e riepilogo", "Verifica · Sì", "Verifica · No e intervallo occupato", "Telefonata di fallback", "Conferma al giocatore", "Avviso al gestore", "Problema e alternative"]) {
      expect(screen.getByRole("columnheader", { name: voce })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "Dettaglio" }).getAttribute("href")).toBe(`/admin/report/cicli/${sid}`);
    // le viste per ciclo filtrano solo per dati, periodo e canale
    const first = new URLSearchParams(last(calls, "GET", "/admin/api/report/cycles")?.search);
    expect(first.get("dataMode")).toBe("real");
    expect(first.has("markup")).toBe(false);
    expect(first.has("structureId")).toBe(false);
    expect(screen.queryByLabelText("Moltiplicatore")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Esporta CSV per prenotazione" }).getAttribute("href")).toContain("level=cycle");

    await user.selectOptions(screen.getByLabelText("Esito"), "replaced");
    await waitFor(() => expect(new URLSearchParams(last(calls, "GET", "/admin/api/report/cycles")?.search).get("outcome")).toBe("replaced"));
    expect(screen.getByRole("link", { name: "Esporta CSV per prenotazione" }).getAttribute("href")).toContain("outcome=replaced");
  });

  test("«Per caso d'uso»: per voce, per esito e righe «fuori ciclo»", async () => {
    const calls = mockFetch(routes);
    renderAdmin(<AdminReport />, { path: "/admin/report", route: "/admin/report?vista=usecases" });
    expect(await screen.findByRole("heading", { name: "Per voce" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Per esito" })).toBeInTheDocument();
    expect(screen.getByText(/· WhatsApp/)).toBeInTheDocument();
    expect(screen.getByText("fuori ciclo · Conversazioni libere del giocatore")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Riconciliazione delle operazioni iniziate nel periodo" })).toBeInTheDocument();
    expect(screen.getByText("Operazioni di cicli non in questa vista")).toBeInTheDocument();
    expect(last(calls, "GET", "/admin/api/report/use-cases")).toBeDefined();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("riconciliazione con differenza diversa da zero: avviso ben visibile e copertura", async () => {
    mockFetch({ ...routes, "GET /admin/api/report/use-cases": { ...routes["GET /admin/api/report/use-cases"], outOfCycle: [{ kind: "conversation_player", operations: 3, costMicros: 120, events: 3, missingEvents: 0 }, { kind: "other_cycles", operations: 2, costMicros: 10, events: 2, missingEvents: 0 }], reconciliation: { periodMicros: 150, periodEvents: 9, periodMissingEvents: 4, outOfCycleMicros: 100, cyclesInPeriodMicros: 20, otherCyclesMicros: 10, diffMicros: 20 } } });
    renderAdmin(<AdminReport />, { path: "/admin/report", route: "/admin/report?vista=usecases" });
    expect(await screen.findByRole("alert")).toHaveTextContent("La riconciliazione non torna");
    expect(screen.getByText("su 9 eventi del periodo")).toBeInTheDocument();
    expect(screen.getByText("Eventi con costo mancante").parentElement?.querySelector("strong")?.textContent).toBe("4");
    // la riga di altri cicli sta a parte, senza il prefisso «fuori ciclo»
    expect(screen.queryByText(/fuori ciclo · Operazioni di cicli/)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Operazioni di cicli non in questa vista" })).toBeInTheDocument();
  });

  test("dettaglio ciclo: albero delle operazioni, eventi per voce e verifiche riusate", async () => {
    const op = (id: string, type: string, depth: number) => ({ id, type, outcome: "completed", channel: "pwa", structureName: null, startedAt: iso, parentOperationId: null, depth, costMicros: 10, events: 1, missingEvents: 0 });
    mockFetch({
      ...ME,
      [`GET /admin/api/report/cycles/${sid}`]: {
        cycle,
        operations: [op("o1", "search", 0), op("o2", "conversation_free", 1)],
        groups: [{ item: "request", costMicros: 400, missingEvents: 0, events: [{ id: "e1", at: iso, operationId: "o2", operationType: "conversation_free", provider: "openai", metric: "input_tokens", quantity: 12, unit: "token", costMicros: 400, missing: false, missingReason: null, channel: null }] }],
        reusedChecks: [{ checkId: "c9", openedBySearchId: "55555555-5555-4555-8555-555555555555", structureName: "Altro Circolo", channel: "whatsapp", status: "CHECKING", answer: null }],
      },
    });
    renderAdmin(<AdminCycle />, { path: "/admin/report/cicli/:searchId", route: `/admin/report/cicli/${sid}` });
    expect(await screen.findByRole("heading", { name: "Prenotata · prima scelta automatica" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Richiesta e riepilogo · / })).toBeInTheDocument();
    expect(screen.getAllByText("Conversazione libera").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Verifiche riusate" })).toBeInTheDocument();
    expect(screen.getAllByText("verifica riusata").length).toBeGreaterThan(0);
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

describe("impostazioni", () => {
  const values = { gestoreCheckFallbackMinutes: 15, gestoreFieldChoiceMinutes: 10, phoneRetryIntervalMin: 10, phoneRetryMax: 3, accountDeletionGraceDays: 30, agentTurnsPerHour: 60, agentTurnsPerDay: 200, noticeAlertDays: 3, phoneConcurrentCalls: 3, phoneBusyDeferSec: 90, usdEurRate: 0.92 };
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

  test("salva con la versione e mostra il messaggio", async () => {
    const user = userEvent.setup();
    const calls = mockFetch({ ...ME, "GET /admin/api/settings": data, "PUT /admin/api/settings": { ...data, version: 5 } });
    render();
    const hour = await screen.findByLabelText("Messaggi in un'ora");
    await user.clear(hour);
    await user.type(hour, "80");
    await user.click(screen.getByRole("button", { name: "Salva impostazioni" }));
    await waitFor(() => expect(last(calls, "PUT", "/admin/api/settings")?.body).toEqual({ ...data.settings, agentTurnsPerHour: 80, version: 4 }));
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
    await waitFor(() => expect(last(calls, "PUT", "/admin/api/settings")?.body).toEqual({ ...data.settings, usdEurRate: 0.95, version: 4 }));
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
