import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { ToastProvider } from "../Toast/Toast";
import { TutorialHost } from "./Tutorial";
import { closeTutorial, openTutorial, tutorialSeen } from "./tutorialStore";

const json = {
  version: 3,
  series: "giocatore",
  aspect: "4:5",
  size: [720, 900],
  slides: [
    { id: "a", title: "Scrivi {alAgent} che partita vuoi", body: "{agentName} trova il campo.", media: { webm: "media/g-01-a.webm", mp4: "media/g-01-a.mp4", poster: "media/g-01-a.png", alt: "Alt {agentNameMid}" }, surfaces: ["app", "landing"], mediaWide: null },
    { id: "b", title: "Seconda", body: "Corpo due.", media: { poster: "media/g-02-b.png", alt: "Alt due" }, surfaces: ["app"], mediaWide: null },
    { id: "c", title: "Solo landing", body: "Non in app.", media: { poster: "media/g-03-c.png", alt: "Alt tre" }, surfaces: ["landing"], mediaWide: null },
    { id: "d", title: "Ultima", body: "Corpo ultima.", media: { poster: "media/g-04-d.png", alt: "Alt ultima" } },
  ],
};

const me = (tutorialHidden: boolean, role = "player") => ({
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Luca Rossi", email: "l@example.it", role, phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "pwa",
  authMethods: [],
  structures: [],
  tutorialHidden,
});

let puts: Array<{ hidden: boolean }>;

function setup(opts: { hidden?: boolean; jsonOk?: boolean; autoOpen?: boolean; ready?: boolean } = {}) {
  const { hidden = false, jsonOk = true, autoOpen = true, ready = true } = opts;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/me")) return new Response(JSON.stringify(me(hidden)), { status: 200 });
      if (url.endsWith("/api/me/tutorial")) {
        puts.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes("/tutorial/giocatore.json")) return jsonOk ? new Response(JSON.stringify(json), { status: 200 }) : new Response("nope", { status: 404 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>
            <TutorialHost serie="giocatore" autoOpen={autoOpen} ready={ready} />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  puts = [];
  sessionStorage.clear();
  closeTutorial();
  // il primo poster «si carica» subito
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});

afterEach(() => {
  closeTutorial();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const dialog = () => screen.findByRole("dialog", { name: "Tutorial" });

describe("Tutorial: carosello", () => {
  test("si apre da solo con schede filtrate per «app» e testi interpolati; solo «Avanti» alla prima", async () => {
    setup();
    await dialog();
    expect(screen.getByRole("heading", { name: "Scrivi a AgenteProva che partita vuoi" })).toBeInTheDocument();
    expect(screen.getByText("AgenteProva trova il campo.")).toBeInTheDocument();
    expect(screen.queryByText("Solo landing")).toBeNull();
    expect(screen.getByText("1 di 3")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Scheda \d di 3/ })).toHaveLength(3);
    expect(screen.getByRole("button", { name: /Scheda 1 di 3: Scrivi a AgenteProva/ })).toHaveAttribute("aria-current", "true");
    expect(screen.queryByRole("button", { name: "Indietro" })).toBeNull();
    expect(screen.getByRole("button", { name: "Avanti" })).toBeInTheDocument();
    // senza webm/mp4 c'è il poster, con ?v=<version>
    expect(document.querySelector("video source")?.getAttribute("src")).toMatch(/media\/g-01-a\.mp4\?v=3$/);
  });

  test("Avanti, Indietro, Inizia, pallini e tasti", async () => {
    const user = userEvent.setup();
    setup();
    await dialog();
    await user.click(screen.getByRole("button", { name: "Avanti" }));
    expect(screen.getByText("2 di 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Indietro" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Indietro" }));
    expect(screen.getByText("1 di 3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Scheda 3 di 3/ }));
    expect(screen.getByText("3 di 3")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Avanti" })).toBeNull();
    expect(screen.getByRole("button", { name: "Inizia" })).toBeInTheDocument();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByText("2 di 3")).toBeInTheDocument();
    await user.keyboard("{Home}");
    expect(screen.getByText("1 di 3")).toBeInTheDocument();
    await user.keyboard("{End}");
    expect(screen.getByText("3 di 3")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("3 di 3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Inizia" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("Esc e la X chiudono", async () => {
    const user = userEvent.setup();
    setup();
    await dialog();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tutorialSeen("giocatore")).toBe(true);
    act(() => openTutorial("giocatore", { fromAccount: true }));
    await dialog();
    await user.click(screen.getByRole("button", { name: "Chiudi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("Tutorial: casella «Non mostrarlo più all'apertura»", () => {
  test("cambiata: salva sul profilo alla chiusura", async () => {
    const user = userEvent.setup();
    setup();
    await dialog();
    await user.click(screen.getByRole("checkbox", { name: "Non mostrarlo più all’apertura" }));
    expect(puts).toEqual([]); // non salva finché è aperto
    await user.keyboard("{Escape}");
    await waitFor(() => expect(puts).toEqual([{ hidden: true }]));
  });

  test("invariata: nessun salvataggio", async () => {
    const user = userEvent.setup();
    setup();
    await dialog();
    await user.click(screen.getByRole("checkbox", { name: "Non mostrarlo più all’apertura" }));
    await user.click(screen.getByRole("checkbox", { name: "Non mostrarlo più all’apertura" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(puts).toEqual([]);
  });
});

describe("Tutorial: quando si apre", () => {
  test("una sola volta per sessione", async () => {
    const user = userEvent.setup();
    const first = setup();
    await dialog();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    first.unmount();
    setup();
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("non si apre se è nascosto sul profilo", async () => {
    setup({ hidden: true });
    await act(async () => void (await new Promise((r) => setTimeout(r, 40))));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("non si apre se la pagina non è pronta, o se il JSON non si carica", async () => {
    const a = setup({ ready: false });
    await act(async () => void (await new Promise((r) => setTimeout(r, 40))));
    expect(screen.queryByRole("dialog")).toBeNull();
    a.unmount();
    setup({ jsonOk: false });
    await act(async () => void (await new Promise((r) => setTimeout(r, 40))));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Tutorial non disponibile. Riprova.")).toBeNull();
  });

  test("da Account si apre anche se già visto e senza toccare il flag di sessione; la casella mostra il valore salvato", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem("cc.tutorial.seen.giocatore", "1");
    setup({ hidden: true, autoOpen: false });
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    act(() => openTutorial("giocatore", { fromAccount: true }));
    await dialog();
    expect(screen.getByRole("checkbox", { name: "Non mostrarlo più all’apertura" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Non mostrarlo più all’apertura" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(puts).toEqual([{ hidden: false }]));
    sessionStorage.removeItem("cc.tutorial.seen.giocatore");
    act(() => openTutorial("giocatore", { fromAccount: true }));
    await dialog();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tutorialSeen("giocatore")).toBe(false);
  });

  test("da Account, se il JSON non si carica, un avviso e niente dialog", async () => {
    setup({ jsonOk: false, autoOpen: false });
    act(() => openTutorial("giocatore", { fromAccount: true }));
    expect(await screen.findByText("Tutorial non disponibile. Riprova.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
