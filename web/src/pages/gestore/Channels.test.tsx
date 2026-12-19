import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { GestoreChannels } from "./Channels";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const me = {
  user: { id: uuid(1), name: "Nome", email: "g@example.com", role: "gestore", phone: "+393331112233" },
  verification: { email: true, phone: true, identity: false, identityMethod: null },
  missing: [],
  canBook: false,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: [{ id: uuid(2), name: "Circolo degli Ulivi", status: "active", serviceState: "trial" }],
};

type EmailState = { linked: boolean; available: boolean };

const channelsOf = (primary: "whatsapp" | "phone", email: EmailState = { linked: false, available: true }) => ({
  channels: [
    { provider: "whatsapp", linked: true, available: true, isPrimary: primary === "whatsapp", linkedAt: "2026-11-01T10:00:00.000Z" },
    { provider: "telegram", linked: false, available: true, isPrimary: false, linkedAt: null },
    { provider: "email", ...email, isPrimary: false, linkedAt: email.linked ? "2026-11-01T10:00:00.000Z" : null },
  ],
  primary,
  phone: { verified: true, isPrimary: primary === "phone" },
  contactPhone: "+393331112233",
  callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] },
});

function stubFetch(primary: "whatsapp" | "phone", email?: EmailState) {
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/me")) return new Response(JSON.stringify(me), { status: 200 });
    if (url.includes("/api/gestore/channels")) return new Response(JSON.stringify(channelsOf(primary, email)), { status: 200 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function renderChannels() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>
            <GestoreChannels />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

const phoneCard = async () => {
  await screen.findByText("Telefono");
  const card = document.querySelector<HTMLElement>('[data-provider="phone"]');
  expect(card).not.toBeNull();
  return within(card!);
};

afterEach(() => vi.unstubAllGlobals());

describe("canali del gestore: telefono come principale", () => {
  test("telefono verificato con WhatsApp principale: il pulsante è attivo e manda primary phone", async () => {
    const f = stubFetch("whatsapp");
    renderChannels();
    const card = await phoneCard();
    expect(card.getByText("Fallback · verificato")).toBeInTheDocument();
    const button = card.getByRole("button", { name: "Usa come principale" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => {
      const put = f.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PUT");
      expect(put).toBeDefined();
      expect(String(put![0])).toContain("/api/gestore/channels");
      expect(JSON.parse(String((put![1] as RequestInit).body))).toMatchObject({ primary: "phone" });
    });
  });

  test("telefono principale: pulsante disabilitato, badge principale, nessun badge fallback", async () => {
    stubFetch("phone");
    renderChannels();
    const card = await phoneCard();
    expect(await card.findByText("✓ Canale principale")).toBeInTheDocument();
    expect(card.queryByText("Fallback · verificato")).toBeNull();
    expect(card.getByRole("button", { name: "Usa come principale" })).toBeDisabled();
    expect(screen.getByText(/Queste fasce riguardano solo le chiamate/)).not.toBeVisible();
    expect(screen.getAllByRole("button", { name: "Informazioni" }).length).toBeGreaterThan(0);
  });
});

const emailCard = async () => {
  await screen.findByText("Telefono");
  const card = document.querySelector<HTMLElement>('[data-provider="email"]');
  expect(card).not.toBeNull();
  return card!;
};

describe("canali del gestore: email", () => {
  test("email non verificata: «Da verificare», link alla sicurezza, niente «Non disponibile»", async () => {
    stubFetch("phone", { linked: false, available: false });
    renderChannels();
    const card = await emailCard();
    expect(card).toHaveTextContent("Da verificare");
    expect(card).not.toHaveTextContent("Non disponibile");
    expect(card).not.toHaveTextContent("Opzionale");
    const link = card.querySelector("a");
    expect(link).toHaveTextContent("Verifica la tua email");
    expect(link).toHaveAttribute("href", "/gestore/account/sicurezza");
    expect(within(card).getByRole("button", { name: "Usa come principale" })).toBeDisabled();
  });

  test("email collegata, non principale: «Collegato» e «Usa come principale» attivo", async () => {
    stubFetch("phone", { linked: true, available: true });
    renderChannels();
    const card = await emailCard();
    expect(card).toHaveTextContent("Collegato");
    expect(card).not.toHaveTextContent("Da verificare");
    expect(card.querySelector("a")).toBeNull();
    await waitFor(() => expect(within(card).getByRole("button", { name: "Usa come principale" })).toBeEnabled());
  });
});
