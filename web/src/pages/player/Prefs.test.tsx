import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { Prefs } from "./Prefs";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const field = (n: number, structure: number, name: string) => ({
  fieldId: uuid(n),
  fieldName: `Campo ${n}`,
  structureId: uuid(structure),
  structureName: name,
  footballType: 5,
  environment: "outdoor",
  priceCents: 8000,
  lat: null,
  lng: null,
  city: null,
  address: null,
});
const prefs = { orderedStructureIds: [uuid(41), uuid(42), uuid(43)], excludedStructureIds: [uuid(42), uuid(99)], automaticBookingDefault: false, footballType: 5, radiusKm: 10, environment: null, maxPriceCents: null, home: null };

/** Prefs a «/» e una pagina d'arrivo a «/account» per provare l'uscita. */
const routerOf = () =>
  createMemoryRouter([
    { path: "/", element: <Prefs /> },
    { path: "/account", element: <p>Pagina account</p> },
  ]);

function stub() {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void init;
    const url = String(input);
    if (url.includes("/api/catalog")) return new Response(JSON.stringify({ fields: [field(1, 41, "Alfa"), field(2, 42, "Beta"), field(3, 43, "Gamma")] }), { status: 200 });
    if (url.includes("/api/me/prefs")) return new Response(JSON.stringify(prefs), { status: 200 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => vi.stubGlobal("EventSource", class { addEventListener() {} close() {} }));
afterEach(() => vi.unstubAllGlobals());

describe("Preferenze: lista delle strutture", () => {
  test("ogni riga ha il suo numero, la casella al posto di Escludi/Riattiva e il salvataggio manda ordine ed esclusioni", async () => {
    const fn = stub();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <RouterProvider router={routerOf()} />
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
    expect(box("Alfa").checked).toBe(true);
    expect(box("Beta").checked).toBe(false); // esclusa dal profilo: spenta ma numerata
    expect(screen.getAllByText(/^0\d$/).map((e) => e.textContent)).toEqual(["01", "02", "03"]);
    expect(screen.queryByText("Riattiva")).toBeNull();

    fireEvent.click(box("Beta")); // riattivata
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" }));
    fireEvent.click(screen.getByText("Salva preferenze"));
    await waitFor(() => expect(fn.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const put = fn.mock.calls.find(([, init]) => init?.method === "PUT")!;
    const body = JSON.parse(String(put[1]!.body));
    expect(body.orderedStructureIds).toEqual([uuid(42), uuid(41), uuid(43)]);
    expect(body.excludedStructureIds).toEqual([uuid(99)]); // quella di una struttura fuori dal catalogo resta
  });

  test("niente select dell'ambiente: «Prezzo massimo» e «Tipologia di campi», e si salva environment null", async () => {
    const fn = stub();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaticConfigProvider config={testConfig()}>
          <ToastProvider>
            <RouterProvider router={routerOf()} />
          </ToastProvider>
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    expect(screen.getByLabelText("Tipologia di campi")).toBeInTheDocument();
    expect(screen.getByLabelText("Prezzo massimo")).toBeInTheDocument();
    expect(screen.queryByText("Ambiente e budget")).toBeNull();
    expect(screen.queryByRole("option", { name: "Indoor" })).toBeNull();
    fireEvent.click(screen.getByText("Salva preferenze"));
    await waitFor(() => expect(fn.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const body = JSON.parse(String(fn.mock.calls.find(([, init]) => init?.method === "PUT")![1]!.body));
    expect(body.environment).toBeNull();
  });
});

const pid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const profileOf = (n: number, name: string, ordered: string[], excl: string[] = []) => ({ id: pid(n), name, orderedStructureIds: ordered, excludedStructureIds: excl });

/** Server finto con i profili: tiene l'elenco in memoria e risponde a create / update / remove. */
function stubWithProfiles(initial: ReturnType<typeof profileOf>[], opts: { takenName?: string } = {}) {
  let list = [...initial];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.includes("/api/catalog")) return json({ fields: [field(1, 41, "Alfa"), field(2, 42, "Beta"), field(3, 43, "Gamma")] });
    if (url.endsWith("/api/me/profiles") && method === "GET") return json({ profiles: list });
    if (url.endsWith("/api/me/profiles") && method === "POST") {
      const body = JSON.parse(String(init!.body));
      if (body.name === opts.takenName) return json({ error: "profile_name_taken" }, 409);
      const created = profileOf(50, body.name, prefs.orderedStructureIds, prefs.excludedStructureIds);
      list = [...list, created];
      return json(created);
    }
    if (url.includes("/api/me/profiles/") && method === "PUT") {
      const id = url.split("/").pop()!;
      const body = JSON.parse(String(init!.body));
      list = list.map((p) => (p.id === id ? { ...p, ...body } : p));
      return json(list.find((p) => p.id === id));
    }
    if (url.includes("/api/me/profiles/") && method === "DELETE") {
      const id = url.split("/").pop()!;
      list = list.filter((p) => p.id !== id);
      return json({ ok: true });
    }
    if (url.includes("/api/me/prefs")) return json(prefs);
    return json({ error: "not_found" }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const calls = (fn: ReturnType<typeof stubWithProfiles>, method: string) => fn.mock.calls.filter(([, init]) => init?.method === method);

function mount() {
  const router = routerOf();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return router;
}

describe("Preferenze: profili con nome", () => {
  test("senza profili: solo la frase e «Nuovo profilo», nessun select", async () => {
    stubWithProfiles([]);
    mount();
    expect(await screen.findByText(/Crea un profilo per ogni gruppo/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Nuovo profilo" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Profilo")).toBeNull();
    expect(screen.getByText("Salva preferenze")).toBeInTheDocument();
  });

  test("crea: manda solo il nome, sceglie il nuovo profilo e ne mostra la lista", async () => {
    const fn = stubWithProfiles([]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Nuovo profilo" }));
    const name = await screen.findByLabelText("Nome");
    fireEvent.change(name, { target: { value: "  Giovedì  " } });
    fireEvent.click(screen.getByRole("button", { name: "Crea profilo" }));
    await waitFor(() => expect(screen.getByLabelText("Profilo")).toHaveValue(pid(50)));
    expect(JSON.parse(String(calls(fn, "POST")[0]![1]!.body))).toEqual({ name: "Giovedì" });
    expect(screen.getByText("Alfa")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salva profilo" })).toBeInTheDocument();
    expect(screen.queryByText("Salva preferenze")).toBeNull(); // filtri e modalità restano personali
    expect(screen.queryByText("Salva modalità")).toBeNull();
    expect(screen.getByText(/Formato, raggio, prezzo e modalità restano/)).toBeInTheDocument();
  });

  test("salva il profilo: PUT con nome, ordine ed esclusioni; le preferenze personali non si toccano", async () => {
    const fn = stubWithProfiles([profileOf(1, "Calcetto", [uuid(41), uuid(42), uuid(43)])]);
    mount();
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText("Profilo"), { target: { value: pid(1) } });
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Gamma" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva profilo" }));
    await waitFor(() => expect(calls(fn, "PUT")).toHaveLength(1));
    const [url, init] = calls(fn, "PUT")[0]!;
    expect(String(url)).toContain(`/api/me/profiles/${pid(1)}`);
    expect(JSON.parse(String(init!.body))).toEqual({ name: "Calcetto", orderedStructureIds: [uuid(42), uuid(41), uuid(43)], excludedStructureIds: [uuid(43)] });
    expect(await screen.findByText("Profilo salvato.")).toBeInTheDocument();
    expect(screen.queryByText("✓ Preferenze sincronizzate")).toBeNull();
  });

  test("nome già usato: errore sotto il campo, il dialog resta aperto", async () => {
    stubWithProfiles([], { takenName: "Doppio" });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Nuovo profilo" }));
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Doppio" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea profilo" }));
    expect(await screen.findByText("Hai già un profilo con questo nome.")).toBeInTheDocument();
    expect(screen.getByLabelText("Nome")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Doppio2" } });
    expect(screen.queryByText("Hai già un profilo con questo nome.")).toBeNull();
  });

  test("elimina: conferma e si torna alla preferenza personale", async () => {
    const fn = stubWithProfiles([profileOf(1, "Calcetto", [uuid(41), uuid(42), uuid(43)])]);
    mount();
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText("Profilo"), { target: { value: pid(1) } });
    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    expect(await screen.findByText(/«Calcetto» viene eliminato/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Elimina profilo" }));
    await waitFor(() => expect(calls(fn, "DELETE")).toHaveLength(1));
    await waitFor(() => expect(screen.getByText("Salva preferenze")).toBeInTheDocument());
    expect(screen.queryByLabelText("Profilo")).toBeNull();
  });

  test("modifiche non salvate: cambiando vista compare il dialog, «Continua senza salvare» passa oltre", async () => {
    stubWithProfiles([profileOf(1, "Calcetto", [uuid(41), uuid(42), uuid(43)])]);
    mount();
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    const select = await screen.findByLabelText("Profilo");
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" })); // personale modificata
    fireEvent.change(select, { target: { value: pid(1) } });
    expect(await screen.findByText("Hai modificato la preferenza personale senza salvare.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continua senza salvare" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Salva profilo" })).toBeInTheDocument());
    expect(screen.getByLabelText("Profilo")).toHaveValue(pid(1));
  });

  test("il link «Torna all'account» porta a /account", async () => {
    stubWithProfiles([]);
    mount();
    expect(await screen.findByRole("link", { name: "Torna all’account" })).toHaveAttribute("href", "/account");
  });

  test("con un profilo scelto restano «Rinomina», «Elimina» e «Nuovo profilo»", async () => {
    stubWithProfiles([profileOf(1, "Calcetto", [uuid(41), uuid(42), uuid(43)])]);
    mount();
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText("Profilo"), { target: { value: pid(1) } });
    expect(screen.getByRole("button", { name: "Rinomina" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Elimina" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Nuovo profilo" })).toBeInTheDocument();
  });

  test("errore generico alla creazione: toast e il dialog resta aperto", async () => {
    const fn = stubWithProfiles([]);
    const base = fn.getMockImplementation()!;
    fn.mockImplementation(async (input, init) => (String(input).endsWith("/api/me/profiles") && init?.method === "POST" ? new Response(JSON.stringify({ error: "boom" }), { status: 500, headers: { "content-type": "application/json" } }) : base(input, init)));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Nuovo profilo" }));
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Giovedì" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea profilo" }));
    await waitFor(() => expect(calls(fn, "POST")).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Crea profilo" })).toBeEnabled());
    expect(screen.getByLabelText("Nome")).toBeInTheDocument();
  });

  test("modifiche non salvate sulla preferenza personale: testo dedicato", async () => {
    stubWithProfiles([profileOf(1, "Calcetto", [uuid(41), uuid(42), uuid(43)])]);
    mount();
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    const select = await screen.findByLabelText("Profilo");
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" }));
    fireEvent.change(select, { target: { value: pid(1) } });
    expect(await screen.findByText("Hai modificato la preferenza personale senza salvare.")).toBeInTheDocument();
  });

  test("uscita con modifiche: il link apre il dialog, «Annulla» resta, «Continua senza salvare» esce", async () => {
    stubWithProfiles([]);
    const router = mount();
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" }));
    fireEvent.click(screen.getByRole("link", { name: "Torna all’account" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Hai modificato la preferenza personale senza salvare.")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/");
    fireEvent.click(screen.getByRole("link", { name: "Torna all’account" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continua senza salvare" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/account"));
  });

  test("uscita fermata e profilo sparito al salvataggio: il blocco si scioglie, l'uscita successiva richiede di nuovo conferma", async () => {
    const fn = stubWithProfiles([profileOf(1, "Calcetto", [uuid(41), uuid(42), uuid(43)])]);
    const base = fn.getMockImplementation()!;
    let goneNow = false;
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    fn.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/me/profiles/") && init?.method === "PUT") {
        goneNow = true;
        return json({ error: "unknown_profile" }, 404);
      }
      if (goneNow && url.endsWith("/api/me/profiles")) return json({ profiles: [] });
      return base(input, init);
    });
    const router = mount();
    expect(await screen.findByText("Alfa")).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText("Profilo"), { target: { value: pid(1) } });
    fireEvent.click(screen.getByRole("button", { name: "Sposta giù Alfa" }));
    fireEvent.click(screen.getByRole("link", { name: "Torna all’account" }));
    fireEvent.click(await screen.findByRole("button", { name: "Salva e continua" }));
    expect(await screen.findByText("Questo profilo non esiste più.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.blockers.size === 0 || [...router.state.blockers.values()].every((b) => b.state === "unblocked")).toBe(true);
    // di nuovo modifiche (ora sulla preferenza personale): il link deve riaprire il dialog, non restare muto
    fireEvent.click(await screen.findByRole("button", { name: "Sposta giù Alfa" }));
    fireEvent.click(screen.getByRole("link", { name: "Torna all’account" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});
