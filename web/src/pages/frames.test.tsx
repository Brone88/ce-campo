import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../components/Toast/Toast";
import { StaticConfigProvider } from "../config/ConfigProvider";
import { ChatView } from "../core/chat/ChatView";
import { SHELL_QUERY } from "../lib/useMediaQuery";
import { stubQueries } from "../test/media";
import { testConfig } from "../test/helpers";
import { GestoreFrame, PlainFrame, PlayerFrame } from "./frames";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const STRUCTURES = [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "trial" }];

function renderUi(ui: ReactElement) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/me")) {
        const me = { user: { id: uuid(1), name: "Nome", email: "n@example.com", role: "gestore", phone: null }, verification: { email: true, phone: true, identity: true, identityMethod: null }, missing: [], canBook: true, primaryChannel: "phone", authMethods: [], tutorialHidden: true, structures: STRUCTURES };
        return new Response(JSON.stringify(me), { status: 200 });
      }
      if (url.includes("/api/gestore/service-state")) return new Response(JSON.stringify({ structureId: uuid(2), serviceState: "trial", changedAt: null, trialStartedAt: null, trialDays: 30, trialEndsAt: "2027-01-12T10:00:00.000Z", endedAfterPaid: false, priceEur: 9.99, billing: { available: false, subscription: null }, daysRemaining: 24 }), { status: 200 });
      if (url.includes("/api/chat/history")) return new Response(JSON.stringify({ messages: [], nextBefore: null }), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>{ui}</MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("frame: una sola navigazione e al massimo un composer", () => {
  test("GestoreFrame con composer", () => {
    renderUi(<GestoreFrame composer="default" width="wide">contenuto</GestoreFrame>);
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  test("GestoreFrame senza composer: nav sì, composer no", () => {
    renderUi(<GestoreFrame>contenuto</GestoreFrame>);
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("GestoreFrame: la card del piano è nella navigazione solo da 1024px", async () => {
    stubQueries({ [SHELL_QUERY]: true });
    const wide = renderUi(<GestoreFrame>contenuto</GestoreFrame>);
    expect(await within(screen.getByRole("navigation")).findByRole("region", { name: "Il tuo abbonamento" })).toBeInTheDocument();
    wide.unmount();
    stubQueries({ [SHELL_QUERY]: false });
    renderUi(<GestoreFrame>contenuto</GestoreFrame>);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole("region", { name: "Il tuo abbonamento" })).toBeNull();
  });

  test("ChatView gestore", async () => {
    renderUi(<ChatView variant="gestore" />);
    await waitFor(() => expect(screen.getAllByRole("textbox")).toHaveLength(1));
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
  });

  test("PlainFrame non ha né nav né composer", () => {
    renderUi(<PlainFrame>contenuto</PlainFrame>);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("shell gestore: solo gestore", () => {
  // senza asserire nomi di classe: la shell cambia la classe del contenitore, giocatore e frame semplice no
  const screenClass = (c: HTMLElement) => c.querySelector("main")!.parentElement!.className;

  test("PlayerFrame e PlainFrame hanno lo stesso contenitore, GestoreFrame uno diverso", () => {
    const player = renderUi(<PlayerFrame>contenuto</PlayerFrame>);
    const playerClass = screenClass(player.container);
    player.unmount();
    const plain = renderUi(<PlainFrame>contenuto</PlainFrame>);
    const plainClass = screenClass(plain.container);
    plain.unmount();
    const gestore = renderUi(<GestoreFrame>contenuto</GestoreFrame>);
    expect(playerClass).toBe(plainClass);
    expect(screenClass(gestore.container)).not.toBe(playerClass);
  });

  const classOf = (ui: ReactElement) => {
    const r = renderUi(ui);
    const c = screenClass(r.container);
    r.unmount();
    return c;
  };

  test("ChatView: shell solo per il gestore", () => {
    expect(classOf(<ChatView />)).toBe(classOf(<PlayerFrame>contenuto</PlayerFrame>));
    expect(classOf(<ChatView variant="gestore" />)).toBe(classOf(<GestoreFrame>contenuto</GestoreFrame>));
  });

  test("width=\"wide\" cambia la colonna della shell", () => {
    expect(classOf(<GestoreFrame width="wide">contenuto</GestoreFrame>)).not.toBe(classOf(<GestoreFrame>contenuto</GestoreFrame>));
  });
});
