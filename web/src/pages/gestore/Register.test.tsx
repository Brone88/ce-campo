import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { GestoreHome } from "./Home";
import { GestoreRegister } from "./Register";
import { GestoreVerifiche } from "./Verifiche";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderRoutes(route: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[route]}>
            <Routes>
              <Route path="/gestore/registrazione" element={<GestoreRegister />} />
              <Route path="/gestore/verifiche" element={<GestoreVerifiche />} />
              <Route path="/gestore" element={<GestoreHome />} />
            </Routes>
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
    return new Response(JSON.stringify(out), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
function stubFetchError(status: number, error: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("/api/gestore/register")) return new Response(JSON.stringify({ error }), { status });
      if (u.includes("/api/gestore/invite")) return new Response(JSON.stringify(invite), { status: 200 });
      if (u.includes("/api/geo/suggest")) return new Response(JSON.stringify({ results: [pick] }), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
}
const calls = (fn: ReturnType<typeof stubFetch>, path: string) => fn.mock.calls.filter(([u]) => String(u).includes(path));
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

afterEach(() => vi.unstubAllGlobals());

const me = (phone: boolean) => ({
  user: { id: uuid(1), name: "Nome", email: "g@example.com", role: "gestore", phone: "+393331112233" },
  verification: { email: true, phone, identity: false, identityMethod: null },
  missing: [],
  canBook: false,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: [{ id: uuid(2), name: "Circolo degli Ulivi", status: phone ? "active" : "draft", serviceState: "trial" }],
});

const invite = { email: "gestore@example.com", structureName: "Circolo degli Ulivi", street: "Via degli Ulivi", streetNumber: "24", postalCode: "00186", city: "Roma", province: "RM", lat: 41.9, lng: 12.5 };
const pick = { label: "Via Roma, Napoli (NA)", lat: 40.84, lng: 14.25, street: "Via Roma", houseNumber: null, postalCode: "80132", city: "Napoli", province: "NA" };
const senzaComune = { label: "Via Persa", lat: 40.84, lng: 14.25, street: "Via Persa", houseNumber: null, postalCode: null, city: null, province: null };
const channels = { channels: [{ provider: "telegram", linked: false, available: true, isPrimary: false }, { provider: "whatsapp", linked: false, available: true, isPrimary: false }], phone: null, contactPhone: null, callWindows: { windows: [], exceptions: [] } };

describe("registrazione da invito", () => {
  test("mostra struttura ed email in sola lettura, indirizzo modificabile; invia inviteToken e address", async () => {
    let loggedIn = false;
    const f = stubFetch((url) => {
      if (url.includes("/api/gestore/invite")) return invite;
      if (url.includes("/api/gestore/register")) {
        loggedIn = true;
        return me(false);
      }
      if (url.includes("/api/gestore/phone/otp/request")) return { ok: true, expiresAt: "2026-11-10T10:00:00.000Z" };
      if (url.includes("/api/gestore/phone/otp/verify")) return { ok: true, expiresAt: "2026-11-10T10:00:00.000Z" };
      if (url.endsWith("/api/me")) return loggedIn ? me(true) : undefined;
      if (url.includes("/api/gestore/channels")) return channels;
      return undefined;
    });
    renderRoutes("/gestore/registrazione?invite=tok123");

    const name = await screen.findByLabelText("Nome della struttura");
    expect(name).toHaveValue("Circolo degli Ulivi");
    expect(name).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Email invitata")).toHaveValue("gestore@example.com");
    expect(screen.getByLabelText("Email invitata")).toHaveAttribute("readonly");
    const street = screen.getByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma (RM)"));
    expect(street).not.toHaveAttribute("readonly");
    // l'indirizzo dell'invito ha le coordinate: vale come scelto; il CAP è un campo con quello dell'invito, Comune e Provincia no
    expect(screen.getByLabelText("Civico")).toHaveValue("24");
    expect(screen.getByLabelText("CAP")).toHaveValue("00186");
    expect(screen.queryByLabelText("Comune")).toBeNull();
    expect(screen.queryByLabelText("Provincia (sigla)")).toBeNull();
    // cambiare solo il civico mantiene la scelta
    fireEvent.change(screen.getByLabelText("Civico"), { target: { value: "5" } });

    expect(screen.queryByLabelText("Telefono")).toBeNull();
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.change(screen.getByLabelText("Ripeti password"), { target: { value: "password124" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));
    expect(await screen.findByText("Le password non coincidono.")).toBeInTheDocument();
    expect(calls(f, "/api/gestore/register")).toHaveLength(0);

    // l'errore sparisce modificando il campo; senza username il nome non viene inviato
    fireEvent.change(screen.getByLabelText("Ripeti password"), { target: { value: "password123" } });
    expect(screen.queryByText("Le password non coincidono.")).toBeNull();
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));

    await waitFor(() => expect(calls(f, "/api/gestore/register")).toHaveLength(1));
    const body = bodyOf(calls(f, "/api/gestore/register")[0]!);
    expect(body.inviteToken).toBe("tok123");
    expect(body.address).toEqual({ street: "Via degli Ulivi", streetNumber: "5", postalCode: "00186", city: "Roma", province: "RM", lat: 41.9, lng: 12.5 });
    expect(body.structure).toBeUndefined();
    expect(body).not.toHaveProperty("phone");
    expect(body).not.toHaveProperty("name");
    expect(body).not.toHaveProperty("passwordRepeat");

    // dopo la registrazione si va alle verifiche, che chiedono numero e codice
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/gestore/verifiche"));
    expect(await screen.findByLabelText("Telefono")).toBeInTheDocument();
    expect(calls(f, "/api/gestore/phone/otp/request")).toHaveLength(0);
  });

  test("con lo username compilato il nome viene inviato", async () => {
    const f = stubFetch((url) => {
      if (url.includes("/api/gestore/invite")) return invite;
      if (url.includes("/api/gestore/register")) return me(false);
      if (url.endsWith("/api/me")) return me(false);
      if (url.includes("/api/gestore")) return { checks: [] };
      return undefined;
    });
    renderRoutes("/gestore/registrazione?invite=tok123");
    fireEvent.change(await screen.findByLabelText("Username (facoltativo)"), { target: { value: "Mario" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.change(screen.getByLabelText("Ripeti password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));
    await waitFor(() => expect(calls(f, "/api/gestore/register")).toHaveLength(1));
    expect(bodyOf(calls(f, "/api/gestore/register")[0]!).name).toBe("Mario");
  });
});

describe("errori di registrazione", () => {
  const boxOf = (label: string) => screen.getByLabelText(label).closest("[class*=box]") as HTMLElement;
  const submitInvited = async () => {
    renderRoutes("/gestore/registrazione?invite=tok123");
    await screen.findByLabelText("Email invitata");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Indirizzo" })).toHaveValue("Via degli Ulivi, Roma (RM)"));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.change(screen.getByLabelText("Ripeti password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));
  };
  const submitNew = async (username?: string) => {
    renderRoutes("/gestore/registrazione");
    if (username !== undefined) fireEvent.change(await screen.findByLabelText("Username (facoltativo)"), { target: { value: username } });
    fireEvent.change(await screen.findByLabelText("Nome della struttura"), { target: { value: "Circolo Nuovo" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "g@example.com" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Indirizzo" }), { target: { value: "Via Roma" } });
    fireEvent.click(await screen.findByRole("option", { name: "Via Roma, Napoli (NA)" }));
    fireEvent.change(screen.getByLabelText("CAP"), { target: { value: "80132" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.change(screen.getByLabelText("Ripeti password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));
  };

  test("email_in_use senza invito: errore sull'email, sparisce modificando un campo", async () => {
    stubFetchError(409, "email_in_use");
    await submitNew();
    const alert = await screen.findByRole("alert");
    expect(boxOf("Email")).toContainElement(alert);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "altra@example.com" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("email_in_use con invito: errore sull'email invitata", async () => {
    stubFetchError(409, "email_in_use");
    await submitInvited();
    const alert = await screen.findByRole("alert");
    expect(boxOf("Email invitata")).toContainElement(alert);
    expect(screen.getByRole("link", { name: "Accedi" })).toHaveAttribute("href", "/accedi");
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("structure_name_taken: errore sul nome della struttura; sparisce cambiando l'indirizzo", async () => {
    stubFetchError(409, "structure_name_taken");
    await submitNew();
    const alert = await screen.findByRole("alert");
    expect(boxOf("Nome della struttura")).toContainElement(alert);
    expect(boxOf("Password")).not.toContainElement(alert);
    fireEvent.change(screen.getByLabelText("Civico"), { target: { value: "9" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("username con caratteri non ammessi: errore sotto lo username, niente invio; sparisce correggendo (Trello #155)", async () => {
    stubFetchError(400, "invalid_body");
    await submitNew("Mario <script>");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Ci sono caratteri non ammessi. Usa lettere, numeri, spazi, apostrofi, trattini e punti.");
    expect(boxOf("Username (facoltativo)")).toContainElement(alert);
    expect(boxOf("Password")).not.toContainElement(alert);
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("/api/gestore/register"))).toBe(false);
    fireEvent.change(screen.getByLabelText("Username (facoltativo)"), { target: { value: "Mario" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("username rifiutato dal server (invalid_name): errore sotto lo username", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes("/api/gestore/register")) return new Response(JSON.stringify({ error: "invalid_request", issues: [{ path: "name", message: "invalid_name" }] }), { status: 400 });
        if (u.includes("/api/geo/suggest")) return new Response(JSON.stringify({ results: [pick] }), { status: 200 });
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }),
    );
    await submitNew("Mario");
    const alert = await screen.findByRole("alert");
    expect(boxOf("Username (facoltativo)")).toContainElement(alert);
  });

  test("errore generico 400: sulla password; sparisce modificandola", async () => {
    stubFetchError(400, "invalid_body");
    await submitNew();
    const alert = await screen.findByRole("alert");
    expect(boxOf("Password")).toContainElement(alert);
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password456" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("indirizzo da elenco", () => {
  const fill = () => {
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.change(screen.getByLabelText("Ripeti password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));
  };

  const fillBase = async () => {
    fireEvent.change(await screen.findByLabelText("Nome della struttura"), { target: { value: "Circolo Nuovo" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "g@example.com" } });
  };
  const stubGeo = (results: unknown[]) =>
    stubFetch((url) => {
      if (url.includes("/api/geo/suggest")) return { results };
      if (url.includes("/api/gestore/register")) return me(false);
      if (url.endsWith("/api/me")) return me(false);
      if (url.includes("/api/gestore")) return { checks: [] };
      return undefined;
    });

  test("senza invito: un testo non scelto dall'elenco non si invia; scelto, il campo mostra via, comune e sigla senza CAP; parte con civico, CAP scritto, comune e coordinate", async () => {
    const f = stubGeo([pick]);
    renderRoutes("/gestore/registrazione");
    await fillBase();
    const street = screen.getByRole("combobox", { name: "Indirizzo" });
    expect(screen.queryByLabelText("Comune")).toBeNull();

    fireEvent.change(street, { target: { value: "Via Roma 4 Novembre" } });
    fireEvent.change(screen.getByLabelText("CAP"), { target: { value: "80100" } });
    fill();
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(calls(f, "/api/gestore/register")).toHaveLength(0);

    fireEvent.click(await screen.findByRole("option", { name: "Via Roma, Napoli (NA)" }));
    expect(street).toHaveValue("Via Roma, Napoli (NA)");
    expect(screen.queryByText("Scegli un indirizzo dall'elenco")).toBeNull();
    // il CAP non è mai precompilato dalla scelta: vuoto e obbligatorio, senza non si invia
    const cap = screen.getByLabelText("CAP");
    expect(cap).toHaveValue("80100");
    fireEvent.change(cap, { target: { value: "" } });
    expect(cap).toBeRequired();
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));
    expect(calls(f, "/api/gestore/register")).toHaveLength(0);
    fireEvent.change(cap, { target: { value: "80132" } });
    fireEvent.change(screen.getByLabelText("Civico"), { target: { value: "12 bis" } });
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));

    await waitFor(() => expect(calls(f, "/api/gestore/register")).toHaveLength(1));
    expect(bodyOf(calls(f, "/api/gestore/register")[0]!).structure).toEqual({ name: "Circolo Nuovo", street: "Via Roma", streetNumber: "12 bis", postalCode: "80132", city: "Napoli", province: "NA", lat: 40.84, lng: 14.25 });
  });

  test("senza civico il campo non è inviato", async () => {
    const f = stubGeo([pick]);
    renderRoutes("/gestore/registrazione");
    await fillBase();
    fireEvent.change(screen.getByRole("combobox", { name: "Indirizzo" }), { target: { value: "Via Roma" } });
    fireEvent.click(await screen.findByRole("option", { name: "Via Roma, Napoli (NA)" }));
    fireEvent.change(screen.getByLabelText("CAP"), { target: { value: "80132" } });
    fill();
    await waitFor(() => expect(calls(f, "/api/gestore/register")).toHaveLength(1));
    expect(bodyOf(calls(f, "/api/gestore/register")[0]!).structure).not.toHaveProperty("streetNumber");
  });

  test("un CAP già scritto resta quando si sceglie l'indirizzo e quando si modifica il testo", async () => {
    stubGeo([pick]);
    renderRoutes("/gestore/registrazione");
    await fillBase();
    fireEvent.change(screen.getByLabelText("CAP"), { target: { value: "80100" } });
    const street = screen.getByRole("combobox", { name: "Indirizzo" });
    fireEvent.change(street, { target: { value: "Via Roma" } });
    fireEvent.click(await screen.findByRole("option", { name: "Via Roma, Napoli (NA)" }));
    expect(screen.getByLabelText("CAP")).toHaveValue("80100");
    fireEvent.change(street, { target: { value: "Via Roma, Napoli (NA) 2" } });
    expect(screen.getByLabelText("CAP")).toHaveValue("80100");
  });

  test("una scelta senza comune mostra l'errore invece di non fare nulla", async () => {
    const f = stubGeo([senzaComune]);
    renderRoutes("/gestore/registrazione");
    await fillBase();
    fireEvent.change(screen.getByRole("combobox", { name: "Indirizzo" }), { target: { value: "Via Persa" } });
    fireEvent.click(await screen.findByRole("option", { name: "Via Persa" }));
    fireEvent.change(screen.getByLabelText("CAP"), { target: { value: "80132" } });
    fill();
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(calls(f, "/api/gestore/register")).toHaveLength(0);
  });

  test("invito senza coordinate: l'indirizzo è testo da riscegliere, il civico è precompilato", async () => {
    const f = stubFetch((url) => {
      if (url.includes("/api/gestore/invite")) return { ...invite, lat: null, lng: null };
      if (url.includes("/api/gestore/register")) return me(false);
      if (url.endsWith("/api/me")) return me(false);
      if (url.includes("/api/gestore")) return { checks: [] };
      return undefined;
    });
    renderRoutes("/gestore/registrazione?invite=tok123");
    const street = await screen.findByRole("combobox", { name: "Indirizzo" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi, Roma"));
    expect(screen.getByLabelText("Civico")).toHaveValue("24");
    expect(screen.queryByLabelText("Comune")).toBeNull();
    fill();
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(calls(f, "/api/gestore/register")).toHaveLength(0);
  });
});

describe("/gestore/verifiche", () => {
  test("«Salta» porta a /gestore senza rimbalzi", async () => {
    stubFetch((url) => (url.endsWith("/api/me") ? me(true) : url.includes("/api/gestore/channels") ? channels : url.includes("/api/gestore") ? { checks: [] } : undefined));
    renderRoutes("/gestore/verifiche");
    fireEvent.click(await screen.findByText("Salta"));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/gestore$/));
  });

  test("telefono non verificato: la home rimanda a /gestore/verifiche, che chiede il codice e non rimanda indietro", async () => {
    const f = stubFetch((url) => (url.endsWith("/api/me") ? me(false) : url.includes("/api/gestore/phone/otp/request") ? { ok: true, expiresAt: "2026-11-10T10:00:00.000Z" } : url.includes("/api/gestore") ? { checks: [] } : undefined));
    renderRoutes("/gestore");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/gestore/verifiche"));
    expect(await screen.findByLabelText("Telefono")).toHaveValue("+393331112233");
    fireEvent.click(screen.getByText("Invia il codice"));
    await waitFor(() => expect(calls(f, "/api/gestore/phone/otp/request")).toHaveLength(1));
    await screen.findByLabelText("Codice di verifica");
    expect(screen.getByTestId("where")).toHaveTextContent("/gestore/verifiche");
  });
});
