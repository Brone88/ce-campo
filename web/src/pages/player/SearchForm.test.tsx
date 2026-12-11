import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { saveDraft } from "../../core/draft";
import { testConfig } from "../../test/helpers";
import { SearchForm } from "./SearchForm";

const prefsBody = { orderedStructureIds: [], excludedStructureIds: [], automaticBookingDefault: false, footballType: null, radiusKm: 10, environment: "indoor", maxPriceCents: null, home: null };

function renderForm(environment?: "indoor" | "outdoor", prefs?: object) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (prefs && String(url).includes("/api/me/prefs")) return new Response(JSON.stringify(prefs), { status: 200, headers: { "content-type": "application/json" } });
      if (String(url).includes("/searches/preview")) return new Response(JSON.stringify(previewOf([1, 2], null)), { status: 200 });
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
  saveDraft({ request: { startAt: "2099-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "manual" }, ...(environment ? { environment } : {}) } });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: "/prenota/modulo", state: { fromDraft: true } }]}>
            <SearchForm />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}
const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
/** Avvia la ricerca e restituisce l'ambiente della richiesta mandata (il server finto risponde 404). */
const submitted = async () => {
  const start = await screen.findByRole("button", { name: "Avvia ricerca disponibilità" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
  await waitFor(() => expect(calls.some(([u]) => String(u).endsWith("/api/searches"))).toBe(true));
  const post = calls.find(([u]) => String(u).endsWith("/api/searches"))!;
  return (JSON.parse(String(post[1].body)) as { environment?: string | null }).environment ?? null;
};

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("SearchForm: Indoor e Outdoor", () => {
  test("di default sono spuntate entrambe e vale nessun filtro", async () => {
    renderForm();
    expect(box("Indoor").checked).toBe(true);
    expect(box("Outdoor").checked).toBe(true);
    expect(box("Indoor").disabled).toBe(false);
    expect(box("Outdoor").disabled).toBe(false);
    expect(screen.getByLabelText("Prezzo massimo")).toBeInTheDocument();
    expect(screen.getByLabelText("Tipologia di campi")).toBeInTheDocument();
    expect(screen.queryByLabelText("Ambiente e budget")).toBeNull();
    expect(await submitted()).toBeNull();
  });

  test("spegnendone una resta solo l'altra, che non si può spegnere", async () => {
    renderForm();
    fireEvent.click(box("Indoor"));
    expect(box("Outdoor").checked).toBe(true);
    expect(box("Outdoor").disabled).toBe(true);
    expect(box("Indoor").disabled).toBe(false);
    expect(await submitted()).toBe("outdoor");
    fireEvent.click(box("Indoor"));
    expect(box("Outdoor").disabled).toBe(false);
  });

  test("con Outdoor spenta vale indoor", async () => {
    renderForm();
    fireEvent.click(box("Outdoor"));
    expect(box("Indoor").disabled).toBe(true);
    expect(await submitted()).toBe("indoor");
  });

  test("una bozza con l'ambiente spunta solo quella casella", async () => {
    renderForm("indoor");
    expect(box("Indoor").checked).toBe(true);
    expect(box("Outdoor").checked).toBe(false);
    expect(box("Indoor").disabled).toBe(true);
    expect(await submitted()).toBe("indoor");
  });

  test("le preferenze salvate con un ambiente non lo spuntano: vale solo la scelta della ricerca", async () => {
    renderForm(undefined, prefsBody);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(box("Indoor").checked).toBe(true);
    expect(box("Outdoor").checked).toBe(true);
    expect(await submitted()).toBeNull();
  });
});

const pidA = "10000000-0000-4000-8000-000000000001";
const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cand = (n: number) => ({ structureId: sid(40 + n), structureName: `Struttura ${n}`, fieldIds: [sid(20 + n)], fieldNames: ["Campo"], minPriceCents: 8000, maxPriceCents: 8000, environments: ["outdoor"], distanceKm: 1, photoUrl: null, availability: null, closedReason: null, included: true });
const previewOf = (order: number[], profile: { id: string; name: string } | null) => ({
  startAt: "2099-10-30T19:00:00.000Z",
  endAt: "2099-10-30T20:30:00.000Z",
  mode: "manual",
  criteria: { footballType: 5, radiusKm: 10 },
  profile,
  effectiveFirstChoiceStructureId: sid(40 + order[0]!),
  orderedStructureIds: order.map((n) => sid(40 + n)),
  excludedStructureIds: [],
  list: [],
  candidates: order.map(cand),
  fullOrder: order.map((n) => sid(40 + n)),
  verification: { ok: true, missing: [] },
});

/** Server finto: elenco profili e anteprima che segue il profilo chiesto. */
function stubProfiles(profiles: { id: string; name: string }[]) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/api/me/profiles")) return json({ profiles: profiles.map((p) => ({ ...p, orderedStructureIds: [], excludedStructureIds: [] })) });
    if (url.includes("/searches/preview")) {
      const body = JSON.parse(String(init!.body)) as { overrides?: { profileId?: string } };
      const hit = profiles.find((p) => p.id === body.overrides?.profileId);
      return json(hit ? previewOf([2, 1], hit) : previewOf([1, 2], null));
    }
    return json({ error: "not_found" }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const previewBodies = (fn: ReturnType<typeof stubProfiles>) => fn.mock.calls.filter(([u]) => String(u).includes("/searches/preview")).map(([, init]) => JSON.parse(String(init!.body)));

function mountForm() {
  saveDraft({ request: { startAt: "2099-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "manual" } } });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: "/prenota/modulo", state: { fromDraft: true } }]}>
            <SearchForm />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

describe("SearchForm: orario alla mezz'ora (#123)", () => {
  test("il campo data e ora va di 30 minuti; 422 start_not_aligned dall'anteprima: il messaggio sul campo", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      if (url.endsWith("/api/me/profiles")) return json({ profiles: [] });
      if (url.includes("/searches/preview")) return json({ error: "start_not_aligned" }, 422);
      return json({ error: "not_found" }, 404);
    }));
    mountForm();
    const field = await screen.findByLabelText("Data e ora esatta");
    expect(field).toHaveAttribute("step", "1800");
    expect(await screen.findByText("Scegli un orario alle :00 o alle :30.")).toBeInTheDocument();
  });
});

describe("SearchForm: profilo di strutture", () => {
  test("senza profili il select non c'è e l'anteprima non porta profileId", async () => {
    const fn = stubProfiles([]);
    mountForm();
    expect(await screen.findByText("Struttura 1")).toBeInTheDocument();
    expect(screen.queryByLabelText("Profilo")).toBeNull();
    expect(previewBodies(fn).every((b) => b.overrides?.profileId === undefined)).toBe(true);
  });

  test("scegliendo un profilo l'anteprima porta profileId e la lista riparte dal suo ordine; la ricerca lo porta", async () => {
    const fn = stubProfiles([{ id: pidA, name: "Calcetto" }]);
    mountForm();
    expect(await screen.findByText("Struttura 1")).toBeInTheDocument();
    const select = await screen.findByLabelText("Profilo");
    expect(select).toHaveValue("");
    fireEvent.change(select, { target: { value: pidA } });
    await waitFor(() => expect(previewBodies(fn).some((b) => b.overrides?.profileId === pidA)).toBe(true));
    await waitFor(() => expect(screen.getAllByText(/^Struttura \d$/).map((e) => e.textContent)).toEqual(["Struttura 2", "Struttura 1"]));
    fireEvent.click(await screen.findByRole("button", { name: "Avvia ricerca disponibilità" }));
    const calls = fn.mock.calls;
    await waitFor(() => expect(calls.some(([u]) => String(u).endsWith("/api/searches"))).toBe(true));
    const post = calls.find(([u]) => String(u).endsWith("/api/searches"))!;
    expect(JSON.parse(String(post[1]!.body)).overrides.profileId).toBe(pidA);
  });

  test("una bozza che nomina un profilo lo preseleziona; se non esiste più si torna al personale", async () => {
    stubProfiles([{ id: pidA, name: "Calcetto" }]);
    saveDraft({ request: { startAt: "2099-10-30T19:00:00.000Z", footballType: 5, overrides: { mode: "manual", profileId: pidA } } });
    const wrap = (ui: React.ReactElement) => (
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <MemoryRouter initialEntries={[{ pathname: "/prenota/modulo", state: { fromDraft: true } }]}>{ui}</MemoryRouter>
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>
    );
    const first = render(wrap(<SearchForm />));
    await waitFor(() => expect(screen.getByLabelText("Profilo")).toHaveValue(pidA));
    first.unmount();

    stubProfiles([{ id: "10000000-0000-4000-8000-000000000002", name: "Altro" }]);
    render(wrap(<SearchForm />));
    await waitFor(() => expect(screen.getByLabelText("Profilo")).toHaveValue(""));
  });
});
