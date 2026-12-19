import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MeResponse } from "@cecampo/shared";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { clearDraft, clearResume, markResume, saveDraft, setVerifyContext, takeVerifyContext } from "../../core/draft";
import { testConfig } from "../../test/helpers";
import { Verify } from "./Verify";

let me: MeResponse;
vi.mock("../../core/session", async (orig) => ({
  ...(await orig<typeof import("../../core/session")>()),
  useMe: () => ({ data: me }),
}));

function meWith(v: { email: boolean; phone: boolean; identity: boolean }): MeResponse {
  return {
    user: { id: "00000000-0000-4000-8000-000000000001", name: "Luca Rossi", email: "luca@example.com", role: "player", phone: null },
    verification: { ...v, identityMethod: null },
    missing: [],
    canBook: v.email && v.phone && v.identity,
    primaryChannel: "pwa",
    authMethods: [], tutorialHidden: true,
    structures: [],
  } as unknown as MeResponse;
}

function Where() {
  const l = useLocation();
  return <div data-testid="where" data-state={JSON.stringify(l.state ?? null)}>{l.pathname + l.search}</div>;
}

/** Le due route sotto un layout comune (come RequireAccess in App.tsx); senza le key di routes.tsx, così il componente
 * stesso deve reggere il passaggio dal wizard all'account sulla stessa istanza. */
function renderVerify(url: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[url]}>
            <Routes>
              <Route element={<Outlet />}>
                <Route path="/verifiche" element={<Verify />} />
                <Route path="/account/verifiche" element={<Verify context="account" />} />
                <Route path="*" element={null} />
              </Route>
            </Routes>
            <Where />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

const where = () => screen.getByTestId("where").textContent;
const SKIP = "Salta";
const CONTINUE = "Continua";
const READY = "Sei pronto a prenotare.";

beforeEach(() => {
  takeVerifyContext();
  clearResume();
  clearDraft();
  me = meWith({ email: false, phone: false, identity: false });
});
afterEach(() => {
  takeVerifyContext();
  clearResume();
  clearDraft();
});

describe("Verify: wizard", () => {
  test("passo 1: solo il telefono, Continua disabilitato finché non è verificato", () => {
    renderVerify("/verifiche");
    expect(screen.getByText("Conferma il telefono")).toBeInTheDocument();
    expect(screen.queryByText("Verifica identità")).not.toBeInTheDocument();
    expect(screen.queryByText(SKIP)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: CONTINUE })).toBeDisabled();
  });

  test("con il telefono verificato Continua porta al passo 2", () => {
    me = meWith({ email: false, phone: true, identity: false });
    renderVerify("/verifiche");
    expect(screen.getByText("Telefono verificato")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: CONTINUE }));
    expect(where()).toBe("/verifiche?passo=altre");
    expect(screen.queryByRole("button", { name: CONTINUE })).not.toBeInTheDocument();
  });

  test("passo 2: email e identità, Salta attivo porta a /prenota", () => {
    me = meWith({ email: false, phone: true, identity: false });
    renderVerify("/verifiche?passo=altre");
    expect(screen.queryByText("Telefono verificato")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: CONTINUE })).not.toBeInTheDocument();
    expect(screen.getByText("Senza email e identità verificate non potrai prenotare. Puoi completarle anche più tardi dal tuo account.")).toBeInTheDocument();
    const skip = screen.getByRole("button", { name: SKIP });
    expect(skip).toBeEnabled();
    fireEvent.click(skip);
    expect(where()).toBe("/prenota");
  });

  test("passo 2 senza telefono rimanda al passo 1", async () => {
    renderVerify("/verifiche?passo=altre");
    await waitFor(() => expect(where()).toBe("/verifiche"));
    expect(screen.getByRole("button", { name: CONTINUE })).toBeDisabled();
  });

  test("senza menu di navigazione", () => {
    renderVerify("/verifiche");
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  test("con tutto verificato resta lo Stato 3, senza Salta", () => {
    me = meWith({ email: true, phone: true, identity: true });
    renderVerify("/verifiche");
    expect(screen.getByText(READY)).toBeInTheDocument();
    expect(screen.queryByText(SKIP)).not.toBeInTheDocument();
  });
});

describe("Verify: account", () => {
  test("ha il menu e nessun Salta", () => {
    me = meWith({ email: false, phone: true, identity: false });
    renderVerify("/account/verifiche");
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    expect(screen.queryByText(SKIP)).not.toBeInTheDocument();
    expect(screen.queryByText(CONTINUE)).not.toBeInTheDocument();
    expect(screen.getByText("Telefono verificato")).toBeInTheDocument();
    expect(screen.getByText("Verifica la tua email")).toBeInTheDocument();
    expect(screen.getByText("Verifica identità")).toBeInTheDocument();
  });

  test("con canBook mostra l'elenco, non lo Stato 3", () => {
    me = meWith({ email: true, phone: true, identity: true });
    renderVerify("/account/verifiche");
    expect(screen.queryByText(READY)).not.toBeInTheDocument();
    expect(screen.getByText("Email verificata")).toBeInTheDocument();
    expect(screen.getByText("Telefono verificato")).toBeInTheDocument();
    expect(screen.getByText("Identità verificata")).toBeInTheDocument();
  });
});

describe("Verify: cambio recapiti", () => {
  test("nell'account email e telefono verificati hanno «Cambia»", () => {
    me = meWith({ email: true, phone: true, identity: false });
    renderVerify("/account/verifiche");
    expect(screen.getByRole("button", { name: "Cambia email" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cambia telefono" })).toBeInTheDocument();
    expect(screen.queryByText("Inserisci il codice ricevuto")).not.toBeInTheDocument();
  });

  test("con l'email non verificata «Cambia email» sta sotto il modulo del codice", () => {
    me = meWith({ email: false, phone: true, identity: false });
    renderVerify("/account/verifiche");
    expect(screen.getByRole("button", { name: "Cambia email" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia il codice" })).toBeInTheDocument();
  });

  test("il wizard non ha «Cambia»", () => {
    me = meWith({ email: true, phone: true, identity: false });
    renderVerify("/verifiche?passo=altre");
    expect(screen.queryByRole("button", { name: /^Cambia/ })).not.toBeInTheDocument();
    me = meWith({ email: false, phone: false, identity: false });
    renderVerify("/verifiche");
    expect(screen.queryByRole("button", { name: /^Cambia/ })).not.toBeInTheDocument();
  });
});

describe("Verify: ritorno da SPID", () => {
  test("partito dall'account, /verifiche?identity=ok torna su /account/verifiche con il menu", async () => {
    setVerifyContext();
    renderVerify("/verifiche?identity=ok");
    await waitFor(() => expect(where()).toBe("/account/verifiche"));
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    expect(screen.queryByText(SKIP)).not.toBeInTheDocument();
  });

  test("partito dall'account, con identity=error mostra l'errore su /account/verifiche", async () => {
    setVerifyContext();
    renderVerify("/verifiche?identity=error");
    await waitFor(() => expect(where()).toBe("/account/verifiche"));
    expect(screen.getByText("Verifica dell’identità non riuscita. Riprova.")).toBeInTheDocument();
  });

  test("il segno si consuma: il ritorno successivo resta nel wizard", async () => {
    me = meWith({ email: false, phone: true, identity: false });
    setVerifyContext();
    renderVerify("/verifiche?identity=ok").unmount();
    renderVerify("/verifiche?identity=ok");
    await waitFor(() => expect(where()).toBe("/verifiche?passo=altre"));
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  test("senza il segno resta nel wizard, sul passo 2", async () => {
    me = meWith({ email: false, phone: true, identity: false });
    renderVerify("/verifiche?identity=ok");
    await waitFor(() => expect(where()).toBe("/verifiche?passo=altre"));
    expect(screen.getByRole("button", { name: SKIP })).toBeEnabled();
  });
});

describe("Verify: ripresa della prenotazione", () => {
  const draft = { structureId: "00000000-0000-4000-8000-000000000040", footballType: 5, week: "2030-01-07" };

  test("canBook, segno di ripresa e bozza portano al calendario", () => {
    me = meWith({ email: true, phone: true, identity: true });
    saveDraft(draft);
    markResume();
    renderVerify("/account/verifiche");
    expect(where()).toBe("/prenota/calendario");
    expect(JSON.parse(screen.getByTestId("where").getAttribute("data-state")!)).toEqual({ fromDraft: true });
  });

  test("senza il segno di ripresa nessun reindirizzamento", () => {
    me = meWith({ email: true, phone: true, identity: true });
    saveDraft(draft);
    renderVerify("/account/verifiche");
    expect(where()).toBe("/account/verifiche");
  });
});

describe("Verify: conferma con Google dall'account", () => {
  test("senza password e con email non verificata, ?conferma=ok apre il nuovo recapito e toglie il parametro", async () => {
    me = meWith({ email: false, phone: true, identity: false });
    renderVerify("/account/verifiche?conferma=ok");
    expect(await screen.findByText("Nuova email")).toBeInTheDocument();
    await waitFor(() => expect(where()).toBe("/account/verifiche"));
  });

  test("«Cambia email» mostra «Conferma con Google» senza password", async () => {
    me = meWith({ email: false, phone: true, identity: false });
    renderVerify("/account/verifiche");
    const before = screen.getAllByRole("button", { name: "Invia il codice" }).length;
    fireEvent.click(await screen.findByRole("button", { name: "Cambia email" }));
    // il modulo del codice dell'email si nasconde: un solo pulsante primario nel passo
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Invia il codice" })).toHaveLength(before - 1));
    expect(await screen.findByRole("button", { name: "Conferma con Google" })).toBeInTheDocument();
  });
});
