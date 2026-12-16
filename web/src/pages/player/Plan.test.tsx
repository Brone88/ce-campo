import type { ReactElement } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { Account } from "./Account";
import { Channels } from "./Channels";
import { PlayerHome } from "./Home";
import { Plan } from "./Plan";

const me = {
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Luca Rossi", email: "l@example.it", role: "player", phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "pwa",
  authMethods: [], tutorialHidden: true,
  structures: [],
};

const PERIOD_END = "2027-02-12T10:00:00.000Z";
type Over = Record<string, unknown>;
const plan = (over: Over = {}) => ({
  plan: "free",
  planChangedAt: null,
  trialStartedAt: null,
  trialDays: 30,
  trialEndsAt: null,
  daysRemaining: null,
  priceEur: 4.99,
  whatsappIncluded: false,
  dailyTokenCap: 1000,
  usage: { pct: 40, reached: false, resetsAt: "2027-01-02T23:00:00.000Z" },
  billing: { available: false, subscription: null },
  ...over,
});
const trial = (daysRemaining: number) => plan({ plan: "trial", trialDays: 30, daysRemaining, usage: null, whatsappIncluded: true });
const paid = (sub: Over = {}) =>
  plan({ plan: "paid", usage: null, dailyTokenCap: null, whatsappIncluded: true, billing: { available: true, subscription: { status: "active", currentPeriodEnd: PERIOD_END, cancelAtPeriodEnd: false, ...sub } } });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function stub(planBody: unknown, extra?: (url: string) => Response | undefined) {
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    const custom = extra?.(url);
    if (custom) return custom;
    if (url.endsWith("/api/me/plan")) return json(planBody);
    if (url.endsWith("/api/me")) return json(me);
    if (url.includes("/api/chat/history")) return json({ messages: [], nextBefore: null });
    if (url.includes("/searches/active")) return json({ search: null });
    if (url.includes("/api/me/prefs")) return json({ orderedStructureIds: [], excludedStructureIds: [], automaticBookingDefault: false, footballType: 5, radiusKm: 10, environment: null, maxPriceCents: null, home: null });
    return json({ error: "not_found" }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function mount(element: ReactElement, entry = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "/", element }], { initialEntries: [entry] });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("pagina «Il tuo piano»", () => {
  test("prova: badge coi giorni, barra del tempo trascorso, nessuna scheda corrente; acquisto disattivato con la nota", async () => {
    stub(trial(24));
    mount(<Plan />);
    expect(await screen.findByText("Prova gratuita · 24 giorni rimanenti")).toBeInTheDocument();
    expect(screen.getByText(/Durante la prova hai tutto/)).toBeInTheDocument();
    const bar = screen.getByLabelText("Tempo di prova trascorso");
    expect(bar).toHaveAttribute("max", "30");
    expect(bar).toHaveAttribute("value", "6");
    expect(screen.queryByText("Il tuo piano attuale")).toBeNull();
    expect(screen.getByRole("button", { name: "Passa a Completo" })).toBeDisabled();
    expect(screen.getByText("I pagamenti non sono ancora attivi. Riprova più avanti.")).toBeInTheDocument();
    expect(screen.getByText(/4,99.*al mese, IVA inclusa/)).toBeInTheDocument();
  });

  test("ultimo giorno di prova", async () => {
    stub(trial(1));
    mount(<Plan />);
    expect(await screen.findByText("Prova gratuita · ultimo giorno")).toBeInTheDocument();
    expect(screen.getByText("Ultimo giorno di prova")).toBeInTheDocument();
  });

  test("Free: utilizzo di oggi in percentuale, «Il tuo piano attuale» sulla scheda Free; a 100% stato raggiunto", async () => {
    stub(plan());
    const { unmount } = mount(<Plan />);
    expect(await screen.findByText("40% del limite di oggi · si azzera a mezzanotte")).toBeInTheDocument();
    expect(screen.getByLabelText("Utilizzo di oggi")).toHaveAttribute("value", "40");
    expect(screen.getAllByText("Il tuo piano attuale")).toHaveLength(1);
    unmount();
    stub(plan({ usage: { pct: 100, reached: true, resetsAt: "2027-01-02T23:00:00.000Z" } }));
    mount(<Plan />);
    expect(await screen.findByText("Limite di oggi raggiunto · si azzera a mezzanotte")).toBeInTheDocument();
  });

  test("Completo: rinnovo con data e prezzo, nessun misuratore, «Gestisci pagamento e ricevute» abilitato", async () => {
    stub(paid());
    mount(<Plan />);
    expect(await screen.findByText(/Si rinnova il 12 febbraio a .*4,99.* al mese\./)).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByRole("button", { name: "Gestisci pagamento e ricevute" })).toBeEnabled();
    expect(screen.getByText("Le ricevute ti arrivano per email.")).toBeInTheDocument();
  });

  test("Completo senza abbonamento: nessuna riga di rinnovo", async () => {
    stub(plan({ plan: "paid", usage: null, dailyTokenCap: null, whatsappIncluded: true, billing: { available: true, subscription: null } }));
    mount(<Plan />);
    expect((await screen.findAllByText("Completo")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Gestisci pagamento e ricevute" })).toBeNull();
    expect(screen.queryByText(/Si rinnova/)).toBeNull();
  });

  test("disdetto: badge con la data e «Riattiva il rinnovo»", async () => {
    stub(paid({ cancelAtPeriodEnd: true }));
    mount(<Plan />);
    expect(await screen.findByText("Completo fino al 12 febbraio")).toBeInTheDocument();
    expect(screen.getByText("Hai disdetto il rinnovo. Dal 12 febbraio passi al piano Free.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riattiva il rinnovo" })).toBeEnabled();
  });

  test("pagamento non riuscito: nota in cima e «Aggiorna il pagamento»", async () => {
    stub(paid({ status: "past_due" }));
    mount(<Plan />);
    expect(await screen.findByText(/Non siamo riusciti ad addebitare il rinnovo\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aggiorna il pagamento" })).toBeEnabled();
  });

  describe("verso Stripe", () => {
    const assign = vi.fn();
    const ready = (p: unknown) => stub(p, (url) => (url.endsWith("/api/billing/checkout") || url.endsWith("/api/billing/portal") ? json({ url: "https://stripe.test/go" }) : undefined));
    const billing = (over: Over = {}) => plan({ billing: { available: true, subscription: null }, ...over });
    const postOf = (fn: ReturnType<typeof stub>, path: string) => fn.mock.calls.find(([u, init]) => String(u).endsWith(path) && init?.method === "POST");
    afterEach(() => assign.mockReset());

    test("«Passa a Completo» chiede il Checkout del piano giocatore e apre l'indirizzo di Stripe", async () => {
      vi.stubGlobal("location", { ...window.location, assign });
      const fn = ready(billing());
      mount(<Plan />);
      const button = await screen.findByRole("button", { name: "Passa a Completo" });
      expect(button).toBeEnabled();
      button.click();
      await waitFor(() => expect(assign).toHaveBeenCalledWith("https://stripe.test/go"));
      expect(JSON.parse(String(postOf(fn, "/api/billing/checkout")![1]!.body))).toEqual({ plan: "player" });
    });

    test("«Gestisci pagamento e ricevute» e «Aggiorna il pagamento» aprono il portale", async () => {
      vi.stubGlobal("location", { ...window.location, assign });
      const fn = ready(paid({ status: "past_due" }));
      mount(<Plan />);
      (await screen.findByRole("button", { name: "Aggiorna il pagamento" })).click();
      await waitFor(() => expect(assign).toHaveBeenCalledWith("https://stripe.test/go"));
      expect(postOf(fn, "/api/billing/portal")).toBeDefined();
      expect(postOf(fn, "/api/billing/checkout")).toBeUndefined();
    });

    test("se la richiesta fallisce resta nella pagina con una nota e il pulsante torna attivo", async () => {
      vi.stubGlobal("location", { ...window.location, assign });
      stub(billing(), (url) => (url.endsWith("/api/billing/checkout") ? json({ error: "billing_unavailable" }, 503) : undefined));
      mount(<Plan />);
      (await screen.findByRole("button", { name: "Passa a Completo" })).click();
      expect(await screen.findByText("I pagamenti non sono ancora attivi. Riprova più avanti.")).toBeInTheDocument();
      expect(assign).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Passa a Completo" })).toBeEnabled();
    });
  });

  test("ritorno da Checkout: annullato, ok con piano attivo e ok ancora in attesa", async () => {
    stub(plan());
    const a = mount(<Plan />, "/?esito=annullato");
    expect(await screen.findByText("Pagamento annullato. Non ti è stato addebitato nulla.")).toBeInTheDocument();
    a.unmount();
    stub(paid());
    const b = mount(<Plan />, "/?esito=ok");
    expect(await screen.findByText("Pagamento ricevuto. Il piano Completo è attivo.")).toBeInTheDocument();
    b.unmount();
    stub(plan());
    mount(<Plan />, "/?esito=ok");
    expect(await screen.findByText("Pagamento ricevuto. Stiamo attivando il piano: ci vuole qualche istante.")).toBeInTheDocument();
  });
});

describe("riga «Il tuo piano» nell'account", () => {
  test.each([
    [trial(24), "Prova gratuita · 24 giorni rimanenti"],
    [plan({ usage: { pct: 40, reached: false, resetsAt: "x" } }), "Free · 40% del limite di oggi"],
    [paid(), "Completo"],
  ])("sottotitolo per stato", async (body, subtitle) => {
    stub(body);
    mount(<Account />);
    const link = await screen.findByRole("link", { name: /Il tuo piano/ });
    expect(link).toHaveAttribute("href", "/account/piano");
    await waitFor(() => expect(link).toHaveTextContent(subtitle));
  });
});

describe("canali: WhatsApp fuori dal piano", () => {
  const channels = (whatsapp: Over) => ({
    channels: [
      { provider: "whatsapp", linked: false, isPrimary: false, linkedAt: null, available: true, ...whatsapp },
      { provider: "telegram", linked: false, isPrimary: false, linkedAt: null, available: true },
      { provider: "email", linked: true, isPrimary: true, linkedAt: null, available: true },
    ],
    primary: "email",
    phone: null,
  });

  test("planExcluded: «Compreso nel piano Completo» e «Vedi i piani», al posto del collegamento", async () => {
    stub(plan(), (url) => (url.includes("/api/me/channels") ? json(channels({ planExcluded: true })) : undefined));
    mount(<Channels />);
    expect(await screen.findByText("Compreso nel piano Completo")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Vedi i piani" })).toHaveAttribute("href", "/account/piano");
    expect(screen.queryByRole("button", { name: "Collega WhatsApp" })).toBeNull();
  });

  test("collegato ma escluso: niente «Collegato» né «Usa come principale» per WhatsApp", async () => {
    stub(plan(), (url) => (url.includes("/api/me/channels") ? json(channels({ planExcluded: true, linked: true, available: false })) : undefined));
    mount(<Channels />);
    expect(await screen.findByText("Compreso nel piano Completo")).toBeInTheDocument();
    const card = screen.getByRole("heading", { name: "WhatsApp" }).closest("section") as HTMLElement;
    expect(within(card).queryByText("Collegato")).toBeNull();
    expect(within(card).queryByRole("button", { name: "Usa come principale" })).toBeNull();
  });
});

describe("chat: striscia del piano", () => {
  test("prova: compare solo negli ultimi 3 giorni", async () => {
    stub(trial(3));
    const a = mount(<PlayerHome />);
    const line = await screen.findByText("Prova gratuita · 3 giorni rimanenti");
    expect(screen.getByRole("main")).not.toContainElement(line);
    expect(screen.getByRole("link", { name: "Vedi i piani" })).toHaveAttribute("href", "/account/piano");
    a.unmount();
    const fn = stub(trial(4));
    mount(<PlayerHome />);
    await screen.findByRole("heading", { name: "Che partita organizziamo?" });
    await waitFor(() => expect(fn.mock.calls.some(([u]) => String(u).endsWith("/api/me/plan"))).toBe(true));
    expect(screen.queryByText(/giorni rimanenti/)).toBeNull();
  });

  test("Free: da 70% in su; sotto niente. Completo: niente. Pagamento non riuscito: una riga e il link", async () => {
    stub(plan({ usage: { pct: 70, reached: false, resetsAt: "x" } }));
    const a = mount(<PlayerHome />);
    expect(screen.getByRole("main")).not.toContainElement(await screen.findByText("70% del limite di oggi · si azzera a mezzanotte"));
    a.unmount();
    const fn = stub(plan({ usage: { pct: 69, reached: false, resetsAt: "x" } }));
    const b = mount(<PlayerHome />);
    await screen.findByRole("heading", { name: "Che partita organizziamo?" });
    await waitFor(() => expect(fn.mock.calls.some(([u]) => String(u).endsWith("/api/me/plan"))).toBe(true));
    expect(screen.queryByText(/del limite di oggi/)).toBeNull();
    b.unmount();
    stub(paid({ status: "past_due" }));
    mount(<PlayerHome />);
    const due = await screen.findByText("Pagamento non riuscito");
    expect(screen.getByRole("main")).not.toContainElement(due);
    expect(due.closest("[data-state]")).toHaveAttribute("data-state", "alert");
    expect(screen.getByRole("link", { name: "Aggiorna il pagamento" })).toHaveAttribute("href", "/account/piano");
  });

  test("con messaggi in cronologia la striscia c'è comunque, fuori da main; ultimo giorno di prova", async () => {
    stub(trial(1), (url) => (url.includes("/api/chat/history") ? json({ messages: [{ id: "00000000-0000-4000-8000-000000000009", role: "user", text: "Ciao a tutti", widgets: [], createdAt: "2026-01-01T10:00:00.000Z" }], nextBefore: null }) : undefined));
    mount(<PlayerHome />);
    expect(await screen.findByText("Ciao a tutti")).toBeInTheDocument();
    const line = await screen.findByText("Prova gratuita · ultimo giorno");
    expect(screen.getByRole("main")).not.toContainElement(line);
  });
});
