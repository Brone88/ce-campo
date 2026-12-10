import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { saveDraft } from "../../core/draft";
import { testConfig } from "../../test/helpers";
import { SearchRecap } from "./SearchRecap";

const pid = "10000000-0000-4000-8000-000000000001";
const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cand = (n: number) => ({ structureId: sid(40 + n), structureName: `Struttura ${n}`, fieldIds: [sid(20 + n)], fieldNames: ["Campo"], minPriceCents: 8000, maxPriceCents: 8000, environments: ["outdoor"], distanceKm: 1, photoUrl: null, availability: null, closedReason: null, included: true });
const preview = (profile: { id: string; name: string } | null, over2: Record<string, unknown> = {}) => ({
  startAt: "2099-10-30T19:00:00.000Z",
  endAt: "2099-10-30T20:30:00.000Z",
  mode: "manual",
  criteria: { footballType: 5, radiusKm: 10 },
  profile,
  effectiveFirstChoiceStructureId: sid(41),
  orderedStructureIds: [sid(41), sid(42)],
  excludedStructureIds: [],
  list: [],
  candidates: [cand(1), { ...cand(2), ...over2 }],
  fullOrder: [sid(41), sid(42)],
  verification: { ok: true, missing: [] },
});

function mount(profiles: { id: string; name: string }[], profileId?: string, previewGone = false, over2: Record<string, unknown> = {}) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/api/me/profiles")) return json({ profiles: profiles.map((p) => ({ ...p, orderedStructureIds: [], excludedStructureIds: [] })) });
    if (url.includes("/searches/preview") && previewGone) return json({ error: "unknown_profile" }, 404);
    if (url.includes("/searches/preview")) return json(preview(profiles.find((p) => p.id === profileId) ?? null, over2));
    if (url.endsWith("/api/searches") && init?.method === "POST") return json({ error: "boom" }, 500);
    return json({ error: "not_found" }, 404);
  });
  vi.stubGlobal("fetch", fn);
  saveDraft({ request: { startAt: "2099-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "manual", ...(profileId ? { profileId } : {}) } } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={["/prenota/riepilogo"]}>
            <Routes>
              <Route path="/prenota/riepilogo" element={<SearchRecap />} />
              <Route path="/prenota/modulo" element={<p>modulo</p>} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("SearchRecap: strutture non disponibili", () => {
  test("#125: con il motivo si legge «Non disponibile · motivo», senza «Non disponibile»", async () => {
    mount([], undefined, false, { availability: "unavailable", unavailableReason: "Lavori al campo" });
    expect(await screen.findByText("Non disponibile · Lavori al campo")).toBeInTheDocument();
  });

  test("#125: senza motivo resta «Non disponibile»", async () => {
    mount([], undefined, false, { availability: "unavailable", unavailableReason: null });
    expect(await screen.findByText("Non disponibile")).toBeInTheDocument();
  });
});

describe("SearchRecap: profilo", () => {
  test("senza profili il campo non c'è", async () => {
    mount([]);
    expect(await screen.findByText("Struttura 1")).toBeInTheDocument();
    expect(screen.queryByText("Profilo")).toBeNull();
  });

  test("con profili mostra «Preferenza personale» o il nome, e la richiesta vera porta profileId", async () => {
    const fn = mount([{ id: pid, name: "Calcetto" }], pid);
    expect(await screen.findByText("Calcetto")).toBeInTheDocument();
    expect(screen.getByText("Profilo")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Avvia|Cerca|Inizia/i }));
    await waitFor(() => expect(fn.mock.calls.some(([u, init]) => String(u).endsWith("/api/searches") && init?.method === "POST")).toBe(true));
    const post = fn.mock.calls.find(([u, init]) => String(u).endsWith("/api/searches") && init?.method === "POST")!;
    expect(JSON.parse(String(post[1]!.body)).overrides.profileId).toBe(pid);
  });

  test("con profili ma nessuno scelto vale «Preferenza personale»", async () => {
    mount([{ id: pid, name: "Calcetto" }]);
    expect(await screen.findByText("Preferenza personale")).toBeInTheDocument();
  });

  test("profilo della bozza eliminato (anteprima 404 unknown_profile): avviso e ritorno al modulo", async () => {
    mount([], pid, true);
    expect(await screen.findByText("Questo profilo non esiste più.")).toBeInTheDocument();
    expect(await screen.findByText("modulo")).toBeInTheDocument();
  });
});
