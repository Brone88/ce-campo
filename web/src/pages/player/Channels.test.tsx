import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { Channels } from "./Channels";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const me = {
  user: { id: uuid(1), name: "Nome", email: "p@example.com", role: "player", phone: "+393331112233" },
  verification: { email: false, phone: true, identity: false, identityMethod: null },
  missing: [],
  canBook: false,
  primaryChannel: "pwa",
  authMethods: [], tutorialHidden: true,
  structures: [],
};

type Email = { linked: boolean; available: boolean; isPrimary: boolean };

function stubFetch(email: Email) {
  const body = {
    channels: [
      { provider: "whatsapp", linked: false, available: true, isPrimary: false, linkedAt: null },
      { provider: "telegram", linked: false, available: true, isPrimary: false, linkedAt: null },
      { provider: "email", ...email, linkedAt: email.linked ? "2026-11-01T10:00:00.000Z" : null },
    ],
    primary: "pwa",
    phone: { verified: true, isPrimary: false },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/me")) return new Response(JSON.stringify(me), { status: 200 });
      if (url.endsWith("/channels/email/link")) return new Response(JSON.stringify({ error: "email_in_use" }), { status: 409 });
      if (url.includes("/api/me/channels")) return new Response(JSON.stringify(body), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
}

function renderChannels() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>
            <Channels />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

const emailCard = async () => {
  await screen.findByRole("heading", { name: "Email" });
  return screen.getByRole("heading", { name: "Email" }).closest("section") as HTMLElement;
};

afterEach(() => vi.unstubAllGlobals());

describe("canali del giocatore: email", () => {
  test("email non verificata: «Da verificare», link alle verifiche, niente «Non disponibile»", async () => {
    stubFetch({ linked: false, available: false, isPrimary: false });
    renderChannels();
    const card = await emailCard();
    expect(card).toHaveTextContent("Da verificare");
    expect(card).not.toHaveTextContent("Non disponibile");
    expect(card).not.toHaveTextContent("Da collegare");
    const link = card.querySelector("a");
    expect(link).toHaveTextContent("Verifica la tua email");
    expect(link).toHaveAttribute("href", "/account/verifiche");
  });

  test("«Collega Email» con indirizzo di un altro account: errore chiaro", async () => {
    stubFetch({ linked: false, available: true, isPrimary: false });
    renderChannels();
    fireEvent.click(await screen.findByRole("button", { name: "Collega Email" }));
    expect(await screen.findByText("Questa email è già collegata a un altro account.")).toBeInTheDocument();
  });

  test("email collegata, non principale: «Collegato» e «Usa come principale»", async () => {
    stubFetch({ linked: true, available: true, isPrimary: false });
    renderChannels();
    const card = await emailCard();
    expect(card).toHaveTextContent("Collegato");
    expect(card).not.toHaveTextContent("Da verificare");
    expect(card.querySelector("a")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Usa come principale" }).length).toBe(1);
  });
});
