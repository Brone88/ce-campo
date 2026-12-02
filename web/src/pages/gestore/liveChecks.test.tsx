import "@testing-library/jest-dom/vitest";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildRoutes } from "../../App";
import { Dialog } from "../../components/Dialog/Dialog";
import { openDialogCount, registerDialog } from "../../components/Dialog/openDialogs";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { ME_KEY } from "../../core/session";
import { SHELL_QUERY } from "../../lib/useMediaQuery";
import { t } from "../../copy/it";
import { testConfig } from "../../test/helpers";
import { stubQueries } from "../../test/media";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HOUR = 3_600_000;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const me = (phone = true, userId = uuid(1)) => ({
  user: { id: userId, name: "Nome", email: "n@example.com", role: "gestore", phone: null },
  verification: { email: true, phone, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "phone",
  authMethods: [],
  structures: [{ id: uuid(2), name: "Circolo", status: "active", serviceState: "active" }],
});
const mkCheck = (n: number, over: Record<string, unknown> = {}) => ({
  id: uuid(n),
  status: "CHECKING",
  structureId: uuid(2),
  structureName: "Circolo",
  fieldId: uuid(3),
  fieldName: `Campo ${n}`,
  footballType: 5,
  candidates: [{ fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true }],
  yesAt: null,
  startAt: new Date(Date.now() + 2 * HOUR).toISOString(),
  endAt: new Date(Date.now() + 3 * HOUR).toISOString(),
  requestedAt: new Date().toISOString(),
  answer: null,
  ...over,
});
const booking = (id: string) => ({ id, code: "CC-1", status: "BOOKED", origin: "cecampo", structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", startAt: new Date(Date.now() + 2 * HOUR).toISOString(), endAt: new Date(Date.now() + 3 * HOUR).toISOString(), priceCents: 0, createdAt: new Date().toISOString(), player: { name: "Marco Rossi", phone: null }, conflicts: [], cancellation: null, notes: [], timeline: [] });

/** EventSource finto: `emit` consegna un evento nominato come farebbe il server. */
class FakeEventSource {
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState = 1;
  onopen?: () => void;
  onerror?: () => void;
  private handlers = new Map<string, Array<(ev: { data: string }) => void>>();
  constructor() {
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: (ev: { data: string }) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  close() {}
  emit(type: string, data: unknown) {
    for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
  }
}
const es = () => FakeEventSource.all.at(-1)!;
const created = (n: number) => act(() => es().emit("check.created", { structureId: uuid(2), checkId: uuid(n) }));

type Reply = () => Response | Promise<Response>;
interface Api {
  /** Letture di GET /checks/:id, per id: ogni chiamata consuma la prima risposta (l'ultima si ripete). */
  reads: Record<string, Reply[]>;
  readCalls: string[];
  /** POST …/answer. */
  answer: Reply;
  answers: Array<{ id: string; body: Record<string, unknown> }>;
  /** Elenco in attesa (GET /checks). */
  pending: unknown[];
}
function stubApi(opts: { phone?: boolean; userId?: () => string } = {}): Api {
  const state: Api = { reads: {}, readCalls: [], answer: () => json({ status: "applied" }), answers: [], pending: [] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/me")) return json(me(opts.phone ?? true, opts.userId?.() ?? uuid(1)));
      if (url.includes("/api/chat/history")) return json({ messages: [], nextBefore: null });
      const one = /\/api\/gestore\/checks\/([^/?]+)(\/answer)?/.exec(url);
      if (one && one[2]) {
        state.answers.push({ id: one[1]!, body: JSON.parse(String(init?.body)) });
        return state.answer();
      }
      if (one) {
        state.readCalls.push(one[1]!);
        const list = state.reads[one[1]!];
        if (!list?.length) return json({ error: "not_found" }, 404);
        return (list.length > 1 ? list.shift()! : list[0]!)();
      }
      if (url.includes("/api/gestore/checks")) return json({ checks: state.pending, total: state.pending.length });
      const bk = /\/api\/gestore\/bookings\/([^/?]+)/.exec(url);
      if (bk) return json({ booking: booking(bk[1]!) });
      if (url.includes("/api/gestore/bookings")) return json({ bookings: [] });
      return json({ error: "not_found" }, 404);
    }),
  );
  return state;
}
const found = (c: unknown): Reply => () => json({ check: c });

/** showModal/close finti: close() toglie `open` e accoda l'evento `close`, come il browser. */
function stubDialog() {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    setTimeout(() => this.dispatchEvent(new Event("close")), 0);
  };
}
const esc = (d: HTMLElement) => {
  const ev = new Event("cancel", { cancelable: true });
  d.dispatchEvent(ev);
  if (!ev.defaultPrevented) (d as HTMLDialogElement).close();
  return ev;
};

const TITLE = t("gestore.calendar.verifica-disponibilita");
const dialog = () => screen.queryByRole("dialog", { name: TITLE });
const flush = () => act(() => new Promise((r) => setTimeout(r, 30)));
/** Il dialog è aperto da più di 500 ms: le risposte contano. */
const arm = () => vi.setSystemTime(Date.now() + 600);
const hidden = (v: boolean) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (v ? "hidden" : "visible") });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};

function mount(route = "/gestore/calendario", strict = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [route] });
  const tree = (
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <RouterProvider router={router} />
      </StaticConfigProvider>
    </QueryClientProvider>
  );
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return { qc, router, view, go: (to: string) => act(async () => void (await router.navigate(to))) };
}
/** Monta e aspetta che il canale sia aperto. */
async function ready(route?: string, strict = false) {
  const m = mount(route, strict);
  await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(FakeEventSource.all.length).toBeGreaterThan(0));
  act(() => es().onopen?.());
  await flush();
  return m;
}

beforeEach(() => {
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  stubQueries({ [SHELL_QUERY]: true });
  stubDialog();
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).showModal;
  delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).close;
  document.body.querySelectorAll("textarea.outside").forEach((n) => n.remove());
});

describe("dialog in diretta: apertura e coda", () => {
  test("una check.created dal vivo apre il dialog senza cambiare pagina, con titolo, struttura · campo e il testo della chiave; il focus è sul titolo", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    const { router } = await ready();
    expect(dialog()).toBeNull();
    await created(5);
    const d = await screen.findByRole("dialog", { name: TITLE });
    expect(d).toHaveTextContent("Circolo · Campo 5");
    expect(d).toHaveTextContent(t("gestore.calendar.il-campo-e-libero"));
    expect(d).not.toHaveTextContent(t("gestore.calendar.torna-alle-notifiche"));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: TITLE }));
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    expect(router.state.location.search).toBe("");
  });

  test("le verifiche già in attesa al caricamento e dopo una riconnessione non aprono niente", async () => {
    const api = stubApi();
    api.pending = [mkCheck(5)];
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready();
    act(() => es().onerror?.());
    act(() => es().onopen?.());
    await flush();
    expect(dialog()).toBeNull();
    expect(api.readCalls).toEqual([]);
  });

  test("due eventi: una alla volta, la seconda dopo la chiusura della prima; un id ripetuto conta una volta", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    api.reads[uuid(6)] = [found(mkCheck(6))];
    await ready();
    await created(5);
    await created(6);
    await created(5);
    const d = await screen.findByRole("dialog", { name: TITLE });
    expect(d).toHaveTextContent("Campo 5");
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    arm();
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 6"));
    arm();
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await flush();
    expect(dialog()).toBeNull();
    expect(api.readCalls.filter((x) => x === uuid(5))).toHaveLength(1);
  });

  test("X: la verifica resta in attesa e un evento ripetuto non la riapre; la successiva sì", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    api.reads[uuid(6)] = [found(mkCheck(6))];
    await ready();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await flush();
    expect(dialog()).toBeNull();
    await created(5);
    await flush();
    expect(dialog()).toBeNull();
    expect(api.readCalls).toEqual([uuid(5)]);
    await created(6);
    expect(await screen.findByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 6");
  });

  test("una verifica chiusa con X si apre comunque da un link (la push): il registro delle già viste vale solo per gli eventi dal vivo", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5)), found(mkCheck(5))];
    const { go } = await ready();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await flush();
    expect(dialog()).toBeNull();
    await go(`/gestore/calendario?verifica=${uuid(5)}`);
    expect(await screen.findByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 5");
  });

  test("pagina nascosta: aspetta e apre al ritorno se è ancora in attesa; salta se nel frattempo è stata risposta o è iniziata", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5, { status: "ANSWERED" }))];
    api.reads[uuid(6)] = [found(mkCheck(6, { startAt: new Date(Date.now() - 1000).toISOString() }))];
    api.reads[uuid(7)] = [found(mkCheck(7))];
    await ready();
    hidden(true);
    await created(5);
    await created(6);
    await created(7);
    await flush();
    expect(api.readCalls).toEqual([]);
    expect(dialog()).toBeNull();
    hidden(false);
    // 5 risulta già risposta e 6 è iniziata: si salta fino alla 7
    expect(await screen.findByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 7");
    expect(api.readCalls).toEqual([uuid(5), uuid(6), uuid(7)]);
  });

  test("un altro dialog aperto: aspetta e apre alla chiusura; se si apre durante la lettura aspetta e la rilegge", async () => {
    const api = stubApi();
    let release: () => void = () => {};
    api.reads[uuid(5)] = [() => new Promise<Response>((r) => (release = () => r(json({ check: mkCheck(5) }))))];
    await ready();
    const off = registerDialog();
    await created(5);
    await flush();
    expect(api.readCalls).toEqual([]);
    off();
    await waitFor(() => expect(api.readCalls).toEqual([uuid(5)]));
    // un altro dialog si apre mentre la lettura è in corso
    const off2 = registerDialog();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await act(async () => release());
    await flush();
    expect(dialog()).toBeNull();
    off2();
    expect(await screen.findByRole("dialog", { name: TITLE })).toBeInTheDocument();
    expect(api.readCalls).toEqual([uuid(5), uuid(5)]);
  });

  test("la stessa verifica già aperta con ?verifica non si apre dal vivo", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready(`/gestore/calendario?verifica=${uuid(5)}`);
    await created(5);
    await flush();
    expect(screen.getAllByRole("dialog", { name: TITLE, hidden: true })).toHaveLength(1);
    // chiuso il dialog del Calendario il live non parte: la verifica non è mai entrata in coda
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await flush();
    await flush();
    expect(dialog()).toBeNull();
  });

  test("?verifica=<id> compare mentre il dialog in diretta mostra la stessa verifica: resta solo quello del link, senza ripristino in coda", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    const { go } = await ready();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    await go(`/gestore/calendario?verifica=${uuid(5)}`);
    await flush();
    await waitFor(() => expect(screen.getAllByRole("dialog", { name: TITLE, hidden: true })).toHaveLength(1));
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await flush();
    await flush();
    expect(dialog()).toBeNull();
  });
});

describe("dialog in diretta: errori di lettura", () => {
  test("un 500 si riprova 3 volte (1s, 3s, 9s) e poi si lascia", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = stubApi();
    api.reads[uuid(5)] = [() => json({ error: "boom" }, 500)];
    await ready();
    await created(5);
    await waitFor(() => expect(api.readCalls).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await waitFor(() => expect(api.readCalls).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(api.readCalls).toHaveLength(3));
    await act(() => vi.advanceTimersByTimeAsync(9000));
    await waitFor(() => expect(api.readCalls).toHaveLength(4));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(api.readCalls).toHaveLength(4);
    expect(dialog()).toBeNull();
  });

  test.each([403, 404])("%i non si riprova", async (status) => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = stubApi();
    api.reads[uuid(5)] = [() => json({ error: "x" }, status)];
    await ready();
    await created(5);
    await waitFor(() => expect(api.readCalls).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(api.readCalls).toHaveLength(1);
    expect(dialog()).toBeNull();
  });
});

describe("dialog in diretta: quando è attivo", () => {
  test("su /gestore/verifiche e senza telefono verificato non si apre; con il logout (utente cambiato) si azzera", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready("/gestore/verifiche");
    await created(5);
    await flush();
    expect(api.readCalls).toEqual([]);
    cleanup();
    FakeEventSource.all = [];
    const api2 = stubApi({ phone: false });
    api2.reads[uuid(5)] = [found(mkCheck(5))];
    await ready();
    await created(5);
    await flush();
    expect(api2.readCalls).toEqual([]);
  });

  test("il dialog aperto si chiude andando su /gestore/verifiche e la verifica torna in testa alla coda", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    const { go } = await ready();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    await go("/gestore/verifiche");
    await flush();
    expect(dialog()).toBeNull();
    await go("/gestore/calendario");
    expect(await screen.findByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 5");
  });

  test("su una pagina inattiva con l'invio in corso il dialog aspetta; se l'invio fallisce si chiude e la verifica torna in coda", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    let fail: () => void = () => {};
    api.answer = () => new Promise<Response>((r) => (fail = () => r(json({ error: "boom" }, 500))));
    const { go } = await ready();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(screen.getByRole("button", { name: t("action.si-libero") }));
    await waitFor(() => expect(api.answers).toHaveLength(1));
    await go("/gestore/verifiche");
    await flush();
    expect(dialog()).toBeInTheDocument();
    await act(async () => fail());
    await waitFor(() => expect(dialog()).toBeNull());
    await go("/gestore/calendario");
    expect(await screen.findByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 5");
  });

  test("una pagina senza navigazione (PlainFrame) non lo mostra", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready("/gestore/account");
    // dalla pagina senza navigazione: si smonta il frame del gestore
    const { PlainFrame } = await import("../frames");
    const { RequireAccess } = await import("../../core/session");
    const { ChatDockLayout } = await import("./ChatDockLayout");
    cleanup();
    FakeEventSource.all = [];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(ME_KEY, me());
    const router = createMemoryRouter([{ element: <RequireAccess access="gestore" />, children: [{ element: <ChatDockLayout />, children: [{ path: "/x", element: <PlainFrame><h1>Pagina</h1></PlainFrame> }] }] }], { initialEntries: ["/x"] });
    render(
      <QueryClientProvider client={qc}>
        <StaticConfigProvider config={testConfig()}>
          <RouterProvider router={router} />
        </StaticConfigProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { level: 1, name: "Pagina" });
    await waitFor(() => expect(FakeEventSource.all.length).toBeGreaterThan(0));
    await created(5);
    await flush();
    expect(api.readCalls).toEqual([]);
    expect(dialog()).toBeNull();
  });

  test("su /gestore (chat grande sotto 1280px) il dialog si apre e la bozza resta", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready("/gestore");
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "bozza in corso" } });
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    expect((screen.getByRole("textbox", { hidden: true }) as HTMLTextAreaElement).value).toBe("bozza in corso");
  });

  test("cambiando utente nella stessa sessione coda e dialog si azzerano", async () => {
    let user = uuid(1);
    const api = stubApi({ userId: () => user });
    api.reads[uuid(5)] = [found(mkCheck(5))];
    api.reads[uuid(6)] = [found(mkCheck(6))];
    const { qc } = await ready();
    await created(5);
    await created(6);
    await screen.findByRole("dialog", { name: TITLE });
    user = uuid(99);
    await act(async () => void qc.setQueryData(ME_KEY, me(true, uuid(99))));
    await flush();
    await flush();
    expect(dialog()).toBeNull();
    expect(api.readCalls).not.toContain(uuid(6));
    // la coda nuova è vuota e l'insieme dei già visti pure: la 5 si può riaprire
    await created(5);
    expect(await screen.findByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 5");
  });

  test("risposta in ritardo dopo lo smontaggio dell'host: niente toast e niente apertura doppia", async () => {
    let user = uuid(1);
    const api = stubApi({ userId: () => user });
    api.reads[uuid(5)] = [found(mkCheck(5))];
    api.reads[uuid(6)] = [found(mkCheck(6))];
    let done: () => void = () => {};
    api.answer = () => new Promise<Response>((r) => (done = () => r(json({ status: "applied" }))));
    const { qc } = await ready();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(screen.getByRole("button", { name: t("action.si-libero") }));
    await waitFor(() => expect(api.answers).toHaveLength(1));
    user = uuid(99);
    await act(async () => void qc.setQueryData(ME_KEY, me(true, uuid(99))));
    await flush();
    expect(dialog()).toBeNull();
    await created(6);
    await screen.findByRole("dialog", { name: TITLE });
    await act(async () => done());
    await flush();
    expect(screen.queryByText(t("gestore.yes.disponibilita-registrata"))).toBeNull();
    // la 6 è ancora lì, aperta una sola volta
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(api.readCalls.filter((x) => x === uuid(6))).toHaveLength(1);
  });

  test("StrictMode: un solo dialog, nessuna chiusura spuria", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready("/gestore/calendario", true);
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    await flush();
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(api.readCalls).toEqual([uuid(5)]);
    expect(openDialogCount(true)).toBe(1);
  });
});

describe("dialog in diretta: esiti", () => {
  const open = async (n = 5, over: Record<string, unknown> = {}) => {
    const api = stubApi();
    api.reads[uuid(n)] = [found(mkCheck(n, over))];
    const m = await ready();
    return { api, ...m };
  };
  const yes = () => screen.getByRole("button", { name: t("action.si-libero") });

  test("applicata: si chiude, poi il toast, il focus torna dov'era e si passa alla successiva", async () => {
    const { api } = await open();
    api.reads[uuid(6)] = [found(mkCheck(6))];
    const outside = document.createElement("textarea");
    outside.className = "outside";
    document.body.append(outside);
    outside.value = "testo già scritto";
    outside.focus();
    outside.setSelectionRange(5, 5);
    await created(5);
    await created(6);
    await screen.findByRole("dialog", { name: TITLE });
    expect(document.activeElement).not.toBe(outside);
    arm();
    fireEvent.click(yes());
    await waitFor(() => expect(screen.getByRole("dialog", { name: TITLE })).toHaveTextContent("Campo 6"));
    expect(screen.getByText(t("gestore.yes.disponibilita-registrata"))).toBeInTheDocument();
    expect(api.answers[0]).toEqual({ id: uuid(5), body: { answer: "yes" } });
    // la seconda chiusa: testo, cursore e focus come prima
    arm();
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await flush();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(outside);
    expect(outside.value).toBe("testo già scritto");
    expect([outside.selectionStart, outside.selectionEnd]).toEqual([5, 5]);
  });

  test("«No» invia ifUnanswered e l'esito è il toast del calendario aggiornato", async () => {
    const { api } = await open();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(screen.getByRole("button", { name: t("action.no-occupato") }));
    fireEvent.click(await screen.findByRole("button", { name: t("action.registra-indisponibilita") }));
    await waitFor(() => expect(api.answers).toHaveLength(1));
    expect(api.answers[0]!.body).toMatchObject({ answer: "no", reason: "external", ifUnanswered: true });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.getByText(t("gestore.no.calendario-aggiornato"))).toBeInTheDocument();
  });

  test("già risolta altrove (409): si chiude con il toast «non più valida»", async () => {
    const { api } = await open();
    api.answer = () => json({ error: "stale" }, 409);
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(yes());
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.getByText(t("gestore.checks.no-longer-valid"))).toBeInTheDocument();
  });

  test("«Sì» che prenota: la conferma sta nello stesso dialog, il focus va sul titolo, la coda aspetta e «Segnala variazione» lo chiude", async () => {
    const { api, router } = await open();
    api.reads[uuid(6)] = [found(mkCheck(6))];
    api.answer = () => json({ status: "applied", booked: { bookingId: uuid(9), title: "x", text: "y" } });
    await created(5);
    await created(6);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(yes());
    const book = await screen.findByRole("dialog", { name: t("gestore.booking.prenotazione-effettuata") });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: t("gestore.booking.prenotazione-effettuata") }));
    expect(router.state.location.pathname).toBe("/gestore/calendario");
    await flush();
    expect(api.readCalls).not.toContain(uuid(6));
    fireEvent.click(await screen.findByRole("link", { name: t("action.segnala-variazione") }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/gestore/prenotazioni/${uuid(9)}/variazione`));
    await waitFor(() => expect(book).not.toBeInTheDocument());
  });

  test("errore del server: il dialog resta aperto con l'errore dentro; «campo non più libero» chiede di nuovo il campo", async () => {
    const { api } = await open();
    api.answer = () => json({ error: "boom" }, 500);
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(yes());
    expect(await screen.findByRole("alert")).toHaveTextContent(t("gestore.checks.failed"));
    expect(dialog()).toBeInTheDocument();
    api.answer = () => json({ error: "taken", needsField: { checkId: uuid(5), structureName: "Circolo", footballType: 5, startAt: "", endAt: "", choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }] } }, 409);
    fireEvent.click(yes());
    expect(await screen.findByText(t("gestore.checks.fieldTaken"))).toBeInTheDocument();
    expect(dialog()).toBeInTheDocument();
  });
});

describe("dialog in diretta: tastiera e guardia dei 500 ms", () => {
  const openIt = async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready();
    await created(5);
    const d = await screen.findByRole("dialog", { name: TITLE });
    return { api, d };
  };
  const yes = () => screen.getByRole("button", { name: t("action.si-libero") });

  test("nei primi 500 ms Esc, X e «Sì, libero» (anche da tastiera) non fanno niente; poi funzionano", async () => {
    const { api, d } = await openIt();
    expect(esc(d).defaultPrevented).toBe(true);
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    fireEvent.click(yes());
    fireEvent.click(yes(), { detail: 0 });
    await flush();
    expect(api.answers).toEqual([]);
    expect(dialog()).toBeInTheDocument();
    expect(yes()).not.toBeDisabled();
    arm();
    expect(esc(d).defaultPrevented).toBe(false);
    await flush();
    expect(dialog()).toBeNull();
  });

  test("una chiusura nativa dentro la guardia (Chrome senza cancel) non chiude: il dialog si riapre; dopo i 500 ms Esc e X chiudono", async () => {
    const { d } = await openIt();
    (d as HTMLDialogElement).close();
    await flush();
    expect(dialog()).toBeInTheDocument();
    expect(dialog()).toHaveAttribute("open");
    arm();
    esc(dialog()!);
    await flush();
    expect(dialog()).toBeNull();
  });

  test("passati i 500 ms «Sì, libero» risponde", async () => {
    const { api } = await openIt();
    arm();
    fireEvent.click(yes());
    await waitFor(() => expect(api.answers).toHaveLength(1));
  });

  test("un clic il cui pointerdown è iniziato prima dell'apertura è ignorato, anche dopo i 500 ms; il successivo no", async () => {
    // il pointerdown nasce prima dell'apertura
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready();
    fireEvent.pointerDown(document.body);
    vi.setSystemTime(Date.now() + 10);
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(yes());
    await flush();
    expect(api.answers).toEqual([]);
    fireEvent.pointerDown(yes());
    fireEvent.click(yes());
    await waitFor(() => expect(api.answers).toHaveLength(1));
  });

  test("premuto prima dell'apertura e rilasciato dopo: il suo click è ignorato; un gesto finito prima dell'apertura non blocca un clic senza eventi propri", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready();
    fireEvent.pointerDown(document.body);
    vi.setSystemTime(Date.now() + 10);
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.pointerUp(yes());
    fireEvent.click(yes());
    await flush();
    expect(api.answers).toEqual([]);
    // gesto già concluso: un clic nudo (lettore di schermo, voce) risponde
    fireEvent.click(yes());
    await waitFor(() => expect(api.answers).toHaveLength(1));
  });

  test("un gesto finito del tutto prima dell'apertura non blocca il clic nudo dopo i 500 ms", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready();
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    await flush();
    vi.setSystemTime(Date.now() + 10);
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    arm();
    fireEvent.click(yes());
    await waitFor(() => expect(api.answers).toHaveLength(1));
  });
});

describe("focus e selezione", () => {
  test("una textarea con testo e cursore a metà tiene valore, cursore e focus; due verifiche di fila ripristinano la prima posizione", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    api.reads[uuid(6)] = [found(mkCheck(6))];
    await ready();
    const box = document.createElement("textarea");
    box.className = "outside";
    document.body.append(box);
    box.value = "ciao mondo";
    box.focus();
    box.setSelectionRange(4, 4);
    await created(5);
    await created(6);
    await screen.findByRole("dialog", { name: TITLE });
    expect(document.activeElement).not.toBe(box);
    for (const n of ["Campo 5", "Campo 6"]) {
      expect(screen.getByRole("dialog", { name: TITLE })).toHaveTextContent(n);
      arm();
      fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
      await flush();
    }
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("ciao mondo");
    expect([box.selectionStart, box.selectionEnd]).toEqual([4, 4]);
  });

  test("se l'elemento non c'è più il focus va al titolo della pagina", async () => {
    const api = stubApi();
    api.reads[uuid(5)] = [found(mkCheck(5))];
    await ready();
    const box = document.createElement("textarea");
    box.className = "outside";
    document.body.append(box);
    box.focus();
    await created(5);
    await screen.findByRole("dialog", { name: TITLE });
    box.remove();
    arm();
    fireEvent.click(within(screen.getByRole("dialog", { name: TITLE })).getByRole("button", { name: t("ui.closeLabel") }));
    await flush();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });
});

describe("registro dei dialog aperti", () => {
  const Probe = ({ open, onClose = () => {} }: { open: boolean; onClose?: () => void }) => (
    <StaticConfigProvider config={testConfig()}>
      <Dialog open={open} title="Altro" onClose={onClose}>
        x
      </Dialog>
    </StaticConfigProvider>
  );

  test("si iscrive all'apertura e si cancella una sola volta alla chiusura; il dialog in diretta non conta come altro", () => {
    const { rerender } = render(<Probe open={false} />);
    expect(openDialogCount()).toBe(0);
    rerender(<Probe open />);
    expect(openDialogCount()).toBe(1);
    rerender(<Probe open={false} />);
    expect(openDialogCount()).toBe(0);
    const live = render(
      <StaticConfigProvider config={testConfig()}>
        <Dialog live open title="Live" onClose={() => {}}>
          x
        </Dialog>
      </StaticConfigProvider>,
    );
    expect(openDialogCount()).toBe(0);
    expect(openDialogCount(true)).toBe(1);
    live.unmount();
    expect(openDialogCount(true)).toBe(0);
  });

  test("StrictMode: un solo iscritto; la chiusura nativa (Esc) lo toglie anche se il padre non cambia open; smontando da aperto sparisce", async () => {
    const { unmount } = render(
      <StrictMode>
        <Probe open />
      </StrictMode>,
    );
    expect(openDialogCount()).toBe(1);
    const d = screen.getByRole("dialog", { name: "Altro" }) as HTMLDialogElement;
    d.close();
    await flush();
    expect(openDialogCount()).toBe(0);
    unmount();
    expect(openDialogCount()).toBe(0);
    const again = render(<Probe open />);
    expect(openDialogCount()).toBe(1);
    again.unmount();
    expect(openDialogCount()).toBe(0);
  });

  test("chiusura forzata: riaprendo lo stesso nodo c'è ancora un solo iscritto", async () => {
    const { rerender } = render(<Probe open />);
    rerender(<Probe open={false} />);
    rerender(<Probe open />);
    expect(openDialogCount()).toBe(1);
  });

  test("l'annullamento dell'iscrizione è idempotente", () => {
    const off = registerDialog();
    off();
    off();
    expect(openDialogCount()).toBe(0);
  });
});
