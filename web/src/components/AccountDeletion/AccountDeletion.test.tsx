import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import * as push from "../../core/push";
import { ME_KEY, RequireAccess } from "../../core/session";
import { STATUS_KEY } from "../../core/maintenance";
import { AccountDeleted } from "../../pages/AccountDeleted";
import { Landing } from "../../pages/Landing";
import { Login } from "../../pages/player/Login";
import { testConfig } from "../../test/helpers";
import { AccountDeletion, DeletionCancelledNote } from "./AccountDeletion";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = (role: "player" | "gestore") => ({
  user: { id: uuid(1), name: "Nome", email: "n@example.com", role, phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: role === "gestore" ? [{ id: uuid(2), name: "Sporting Centro", status: "active", serviceState: "trial" }] : [],
});

function stubFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const out = handler(String(input), init);
    if (out === undefined) return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
    return new Response(JSON.stringify(out), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
afterEach(() => vi.unstubAllGlobals());

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}

function renderApp(route: string, routes: React.ReactNode, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[route]}>
            <Routes>{routes}</Routes>
            <Where />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return qc;
}

const account = (role: "giocatore" | "gestore", name?: string) => <Route path="/account" element={<AccountDeletion role={role} structureName={name} />} />;
const sent = <Route path="/account/eliminato" element={<AccountDeleted />} />;

describe("eliminazione account", () => {
  test("il pulsante apre il dialog, «Mantieni account» lo chiude senza chiamare l'API", () => {
    const f = stubFetch(() => ({ ok: true }));
    renderApp("/account", account("giocatore"));
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    const dialog = screen.getByRole("dialog", { name: "Eliminare il tuo account?" });
    expect(dialog).toHaveTextContent("ACCOUNT GIOCATORE");
    expect(dialog).toHaveTextContent("La chiusura dell’account è definitiva.");
    expect(within(dialog).queryByRole("button", { name: "Chiudi" })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Mantieni account" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });

  test("il gestore vede il nome della struttura nel testo", () => {
    renderApp("/account", account("gestore", "Sporting Centro"));
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    const dialog = screen.getByRole("dialog", { name: "Eliminare il tuo account?" });
    expect(dialog).toHaveTextContent("ACCOUNT GESTORE");
    expect(dialog).toHaveTextContent("Sporting Centro smetterà di accettare nuove operazioni per la struttura.");
  });

  test("«Conferma eliminazione» chiama DELETE /api/me, svuota la sessione e porta a /account/eliminato", async () => {
    const f = stubFetch(() => ({ ok: true }));
    const qc = renderApp("/account", [account("gestore", "Sporting Centro"), sent]);
    qc.setQueryData(ME_KEY, me("gestore"));
    qc.setQueryData(["gestore", "calendar"], { x: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Conferma eliminazione" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/account/eliminato?ruolo=gestore"));
    expect(f.mock.calls.filter(([u, i]) => String(u).endsWith("/api/me") && (i as RequestInit).method === "DELETE")).toHaveLength(1);
    expect(qc.getQueryData(ME_KEY)).toBeNull();
    expect(qc.getQueryData(["gestore", "calendar"])).toBeUndefined();
    expect(screen.getByText("ACCOUNT GESTORE")).toBeInTheDocument();
  });

  test("gestore: dopo l'eliminazione l'iscrizione push del browser si toglie; giocatore e errore: no", async () => {
    const spy = vi.spyOn(push, "removePushSubscriptionForLogout").mockResolvedValue(undefined);
    stubFetch(() => ({ ok: true }));
    renderApp("/account", [account("gestore", "Sporting Centro"), sent]);
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Conferma eliminazione" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("eliminato"));
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    cleanup();
    stubFetch(() => ({ ok: true }));
    renderApp("/account", [account("giocatore"), sent]);
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Conferma eliminazione" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("eliminato"));
    expect(spy).not.toHaveBeenCalled();
    cleanup();
    stubFetch(() => undefined);
    renderApp("/account", [account("gestore"), sent]);
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Conferma eliminazione" }));
    await screen.findByRole("alert");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test("errore: messaggio nel dialog e nessuna navigazione", async () => {
    stubFetch(() => undefined);
    renderApp("/account", [account("giocatore"), sent]);
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Conferma eliminazione" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Qualcosa non ha funzionato. Riprova.");
    expect(screen.getByTestId("where")).toHaveTextContent("/account");
    expect(screen.getByTestId("where")).not.toHaveTextContent("eliminato");
  });
});

describe("dentro RequireAccess", () => {
  test("dopo la conferma si arriva a /account/eliminato, non a /accedi", async () => {
    stubFetch((url) => (url.endsWith("/api/me") ? { ok: true } : undefined));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(ME_KEY, me("player"));
    // RequireAccess aspetta anche lo stato della manutenzione (#130): gia' noto, nessuna attesa
    qc.setQueryData(STATUS_KEY, { player: false, gestore: false });
    renderApp(
      "/account",
      [
        <Route key="g" element={<RequireAccess access="player" />}>{account("giocatore")}</Route>,
        sent,
        <Route key="l" path="/accedi" element={<p>login</p>} />,
      ],
      qc,
    );
    fireEvent.click(screen.getByRole("button", { name: "Elimina account" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Conferma eliminazione" }));
    expect(await screen.findByRole("heading", { name: "Richiesta di eliminazione inviata" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/account/eliminato?ruolo=giocatore");
  });
});

describe("esito /account/eliminato", () => {
  test("senza sessione mostra la card e «Esci» porta ad /accedi", () => {
    renderApp("/account/eliminato?ruolo=giocatore", [sent, <Route key="l" path="/accedi" element={<p>login</p>} />]);
    expect(screen.getByText("ACCOUNT GIOCATORE")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Richiesta di eliminazione inviata" })).toBeInTheDocument();
    expect(screen.getByText("Ti aggiorneremo sul completamento attraverso il tuo recapito verificato.")).toBeInTheDocument();
    expect(screen.queryByText("Torna all’account demo")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Esci" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/accedi");
  });
});

describe("avviso di richiesta annullata", () => {
  const NOTE = "La richiesta di eliminazione dell’account è stata annullata.";
  const home = <Route path="/prenota" element={<DeletionCancelledNote />} />;

  test("dopo il login con deletionCancelled la home mostra l'avviso", async () => {
    stubFetch((url) => (url.endsWith("/api/auth/login") ? { ...me("player"), deletionCancelled: true } : undefined));
    renderApp("/accedi", [<Route key="a" path="/accedi" element={<Login />} />, home]);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "n@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("button", { name: "Accedi" }));
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
  });

  test("senza deletionCancelled nessun avviso", async () => {
    stubFetch((url) => (url.endsWith("/api/auth/login") ? me("player") : undefined));
    renderApp("/accedi", [<Route key="a" path="/accedi" element={<Login />} />, home]);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "n@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("button", { name: "Accedi" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/prenota"));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  test("dopo Google (/?notice=deletion_cancelled) la home mostra l'avviso", async () => {
    stubFetch((url) => (url.endsWith("/api/me") ? me("player") : undefined));
    renderApp("/?notice=deletion_cancelled", [<Route key="l" path="/" element={<Landing />} />, home]);
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
  });
});
