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
const calls = (fn: ReturnType<typeof stubFetch>, path: string) => fn.mock.calls.filter(([u]) => String(u).includes(path));
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

afterEach(() => vi.unstubAllGlobals());

const me = (phone: boolean) => ({
  user: { id: uuid(1), name: "Nome", email: "g@example.com", role: "gestore", phone: "+393331112233" },
  verification: { email: true, phone, identity: false, identityMethod: null },
  missing: [],
  canBook: false,
  primaryChannel: "phone",
  authMethods: [],
  structures: [{ id: uuid(2), name: "Circolo degli Ulivi", status: phone ? "active" : "draft", serviceState: "trial" }],
});

const invite = { email: "gestore@example.com", structureName: "Circolo degli Ulivi", street: "Via degli Ulivi", streetNumber: "24", postalCode: "00100", city: "Roma", province: "RM", lat: 41.9, lng: 12.5 };
const pick = { label: "Via Roma, Napoli", lat: 40.84, lng: 14.25, street: "Via Roma", houseNumber: null, postalCode: "80132", city: "Napoli", province: "NA" };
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
    const street = screen.getByRole("combobox", { name: "Via / piazza e numero civico" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi 24"));
    expect(street).not.toHaveAttribute("readonly");
    // l'indirizzo dell'invito ha le coordinate: vale come scelto, CAP, Comune e Provincia sono bloccati
    expect(screen.getByLabelText("CAP")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Comune")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Provincia (sigla)")).toHaveAttribute("readonly");
    // cambiare solo il civico mantiene la scelta
    fireEvent.change(street, { target: { value: "Via degli Ulivi 5" } });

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
    expect(body.address).toEqual({ street: "Via degli Ulivi", streetNumber: "5", postalCode: "00100", city: "Roma", province: "RM", lat: 41.9, lng: 12.5 });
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

describe("indirizzo da elenco", () => {
  const fill = () => {
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.change(screen.getByLabelText("Ripeti password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));
  };

  test("senza invito: un testo non scelto dall'elenco non si invia; scelto, parte con via, CAP, Comune e coordinate", async () => {
    const f = stubFetch((url) => {
      if (url.includes("/api/geo/suggest")) return { results: [pick] };
      if (url.includes("/api/gestore/register")) return me(false);
      if (url.endsWith("/api/me")) return me(false);
      if (url.includes("/api/gestore")) return { checks: [] };
      return undefined;
    });
    renderRoutes("/gestore/registrazione");
    fireEvent.change(await screen.findByLabelText("Nome della struttura"), { target: { value: "Circolo Nuovo" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "g@example.com" } });
    const street = screen.getByRole("combobox", { name: "Via / piazza e numero civico" });
    expect(street).toHaveAttribute("role", "combobox");
    expect(screen.getByLabelText("Comune")).toHaveAttribute("readonly");

    fireEvent.change(street, { target: { value: "Via Roma 4 Novembre" } });
    fill();
    expect(await screen.findByText("Scegli un indirizzo dall'elenco")).toBeInTheDocument();
    expect(calls(f, "/api/gestore/register")).toHaveLength(0);

    fireEvent.click(await screen.findByRole("option", { name: "Via Roma, Napoli" }));
    expect(street).toHaveValue("Via Roma");
    expect(screen.queryByText("Scegli un indirizzo dall'elenco")).toBeNull();
    expect(screen.getByLabelText("CAP")).toHaveValue("80132");
    expect(screen.getByLabelText("Comune")).toHaveValue("Napoli");
    expect(screen.getByLabelText("Provincia (sigla)")).toHaveValue("NA");
    // il civico si aggiunge a mano senza perdere la scelta
    fireEvent.change(street, { target: { value: "Via Roma 12b" } });
    expect(screen.getByLabelText("Comune")).toHaveValue("Napoli");
    fireEvent.click(screen.getByText("Continua con la verifica OTP"));

    await waitFor(() => expect(calls(f, "/api/gestore/register")).toHaveLength(1));
    expect(bodyOf(calls(f, "/api/gestore/register")[0]!).structure).toEqual({ name: "Circolo Nuovo", street: "Via Roma", streetNumber: "12b", postalCode: "80132", city: "Napoli", province: "NA", lat: 40.84, lng: 14.25 });
  });

  test("invito senza coordinate: l'indirizzo va riscelto; modificare la via svuota Comune e CAP", async () => {
    const f = stubFetch((url) => {
      if (url.includes("/api/gestore/invite")) return { ...invite, lat: null, lng: null };
      if (url.includes("/api/gestore/register")) return me(false);
      if (url.endsWith("/api/me")) return me(false);
      if (url.includes("/api/gestore")) return { checks: [] };
      return undefined;
    });
    renderRoutes("/gestore/registrazione?invite=tok123");
    const street = await screen.findByRole("combobox", { name: "Via / piazza e numero civico" });
    await waitFor(() => expect(street).toHaveValue("Via degli Ulivi 24"));
    // senza coordinate l'indirizzo non e' scelto, ma CAP, Comune e Provincia dell'invito restano visibili (sola lettura)
    expect(screen.getByLabelText("Comune")).toHaveValue("Roma");
    expect(screen.getByLabelText("CAP")).toHaveValue("00100");
    expect(screen.getByLabelText("Comune")).toHaveAttribute("readonly");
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
