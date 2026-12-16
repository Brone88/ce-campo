import type { ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { pickEvent, useEventNav } from "./eventNav";
import { useAllStructures } from "./hooks";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FIELD = uuid(3);
const FIELD_B = uuid(4);
const S1 = uuid(2);
const S2 = uuid(5);

const ev = (id: number, over: Record<string, unknown> = {}) => ({
  id: uuid(id),
  fieldId: FIELD,
  startAt: "2026-11-11T17:00:00.000Z",
  endAt: "2026-11-11T19:00:00.000Z",
  kind: "busy" as "busy" | "closed",
  note: null,
  source: "gestore" as string | null,
  structureWide: false,
  wholeDay: false,
  ...over,
});
type Ev = ReturnType<typeof ev>;
const at = (iso: string) => Date.parse(iso);

describe("pickEvent: la scelta dell'evento", () => {
  test("stesso id: vince, anche se altri eventi coprono l'istante", () => {
    expect(pickEvent([ev(10), ev(11, { structureWide: true, kind: "closed" })], at("2026-11-11T18:00:00Z"), uuid(11))).toBe(uuid(11));
  });

  test("evento modificato (nuovo id): il primo che copre l'istante e non è di tutta la struttura", () => {
    expect(pickEvent([ev(12, { structureWide: true, kind: "closed" }), ev(13)], at("2026-11-11T18:00:00Z"), uuid(99))).toBe(uuid(13));
  });

  test("occupazione liberata e poi struttura chiusa: mai la chiusura", () => {
    expect(pickEvent([ev(12, { structureWide: true, kind: "closed" })], at("2026-11-11T18:00:00Z"), uuid(99))).toBeNull();
  });

  test("scheda di chiusura: prima quella di tutta la struttura, poi quella del campo", () => {
    const field = ev(20, { kind: "closed" });
    const wide = ev(21, { kind: "closed", structureWide: true });
    expect(pickEvent([field, wide], at("2026-11-11T18:00:00Z"))).toBe(uuid(21));
    expect(pickEvent([field], at("2026-11-11T18:00:00Z"))).toBe(uuid(20));
    expect(pickEvent([ev(22)], at("2026-11-11T18:00:00Z"))).toBeNull();
  });

  test("move_hold ignorato, anche con lo stesso id", () => {
    expect(pickEvent([ev(30, { source: "move_hold" })], at("2026-11-11T18:00:00Z"), uuid(30))).toBeNull();
    expect(pickEvent([ev(31, { source: "move_hold", kind: "closed" })], at("2026-11-11T18:00:00Z"))).toBeNull();
  });

  test("estremi: l'inizio è incluso, la fine è esclusa", () => {
    const events = [ev(40)];
    expect(pickEvent(events, at("2026-11-11T17:00:00.000Z"), uuid(99))).toBe(uuid(40));
    expect(pickEvent(events, at("2026-11-11T16:59:59.999Z"), uuid(99))).toBeNull();
    expect(pickEvent(events, at("2026-11-11T19:00:00.000Z"), uuid(99))).toBeNull();
    expect(pickEvent(events, at("2026-11-11T18:59:59.999Z"), uuid(99))).toBe(uuid(40));
  });

  test("istanti in formati diversi si confrontano come numeri, non come stringhe", () => {
    // come stringa «2026-11-11T19:00:00+02:00» è dopo «2026-11-11T18:00:00Z», come istante no
    const events = [ev(50, { startAt: "2026-11-11T19:00:00+02:00", endAt: "2026-11-11T21:00:00+02:00" })];
    expect(pickEvent(events, at("2026-11-11T17:30:00Z"), uuid(99))).toBe(uuid(50));
    expect(pickEvent(events, at("2026-11-11T19:30:00Z"), uuid(99))).toBeNull();
    const noMillis = [ev(51, { startAt: "2026-11-11T17:00:00Z", endAt: "2026-11-11T19:00:00Z" })];
    expect(pickEvent(noMillis, at("2026-11-11T17:00:00.000Z"), uuid(99))).toBe(uuid(51));
  });
});

/* ───────── L'hook: campo, giorno, richiesta al calendario ───────── */

const structure = (id: string, timezone: string) => ({ id, name: `Struttura ${id.slice(-1)}`, status: "active", serviceState: "active", timezone, street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null, lat: null, lng: null, coordinatesVerified: false, contactName: null, contactPhone: null, openingTime: "08:00", closingTime: "23:00", cancellationFreeWindowMinutes: null, playerCalendarVisible: true, geocoded: false });
const field = (id: string, structureId: string) => ({ id, structureId, name: "Campo", footballType: 5, environment: "outdoor", surface: "erba", price90Cents: 6000, status: "active", photoUrl: null, preferred: false });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

interface Setup {
  tz?: string;
  events?: Ev[];
  twoStructures?: boolean;
  calendarStatus?: number;
  structuresStatus?: number;
}

function setup(opts: Setup = {}) {
  const calendarUrls: URL[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/me") {
      return json({
        user: { id: uuid(1), name: "N", email: "n@example.com", role: "gestore", phone: null },
        verification: { email: true, phone: true, identity: true, identityMethod: null },
        missing: [],
        canBook: true,
        primaryChannel: "phone",
        authMethods: [], tutorialHidden: true,
        structures: [
          { id: S1, name: "A", status: "active", serviceState: "active" },
          ...(opts.twoStructures ? [{ id: S2, name: "B", status: "active", serviceState: "active" }] : []),
        ],
      });
    }
    if (url.pathname === "/api/gestore/structure") {
      if (opts.structuresStatus) return json({ error: "boom" }, opts.structuresStatus);
      const sid = url.searchParams.get("structureId") ?? S1;
      return json({ structure: structure(sid, sid === S2 ? "America/New_York" : (opts.tz ?? "Europe/Rome")), fields: [field(sid === S2 ? FIELD_B : FIELD, sid)], callWindows: { timezone: "Europe/Rome", windows: [], exceptions: [] } });
    }
    if (url.pathname === "/api/gestore/calendar") {
      calendarUrls.push(url);
      if (opts.calendarStatus) return json({ error: "boom" }, opts.calendarStatus);
      return json({ fieldId: url.searchParams.get("fieldId"), structureId: url.searchParams.get("structureId"), timezone: opts.tz ?? "Europe/Rome", openingTime: "14:00", closingTime: "23:00", slots: [], externalEvents: opts.events ?? [] });
    }
    return json({ error: "not_found" }, 404);
  });
  vi.stubGlobal("fetch", fn);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <MemoryRouter>{children}</MemoryRouter>
      </StaticConfigProvider>
    </QueryClientProvider>
  );
  return { calendarUrls, wrapper };
}

/** Monta l'hook e aspetta che le strutture siano arrivate (n), salvo `wait: false`. */
async function mountNav(opts: Setup = {}, n = opts.twoStructures ? 2 : 1, wait = true) {
  const { wrapper, calendarUrls } = setup(opts);
  const view = renderHook(() => ({ nav: useEventNav(), loaded: useAllStructures().data.length }), { wrapper });
  if (wait) await waitFor(() => expect(view.result.current.loaded).toBe(n));
  return { view, calendarUrls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useEventNav: dove porta «Vedi evento»", () => {
  const target = (iso: string, f = FIELD) => `calendar:${f}:${iso}`;
  const detail = (id: string, day = "2026-11-11", f = FIELD) => `/gestore/eventi/${id}?campo=${f}&giorno=${day}`;
  const calendar = (day = "2026-11-11", f = FIELD) => `/gestore/calendario?campo=${f}&giorno=${day}`;

  test("stesso id: il dettaglio dell'evento, con campo e giorno; la richiesta è quella del Calendario (giorno ±1)", async () => {
    const { view, calendarUrls } = await mountNav({ events: [ev(10)] });
    expect(await view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(10))).toBe(detail(uuid(10)));
    expect(calendarUrls).toHaveLength(1);
    expect(Object.fromEntries(calendarUrls[0]!.searchParams)).toEqual({ fieldId: FIELD, structureId: S1, from: "2026-11-10", to: "2026-11-12" });
  });

  test("evento modificato (nuovo id): il dettaglio del nuovo evento", async () => {
    const { view } = await mountNav({ events: [ev(13)] });
    expect(await view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(99))).toBe(detail(uuid(13)));
  });

  test("evento liberato: il Calendario sullo stesso campo e giorno", async () => {
    const { view } = await mountNav({ events: [] });
    expect(await view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(99))).toBe(calendar());
  });

  test("occupazione liberata e poi struttura chiusa: il Calendario, mai la chiusura", async () => {
    const { view } = await mountNav({ events: [ev(12, { kind: "closed", structureWide: true })] });
    expect(await view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(99))).toBe(calendar());
  });

  test("card di chiusura: prima quella di tutta la struttura, poi quella del campo", async () => {
    const wideAndField = await mountNav({ events: [ev(20, { kind: "closed" }), ev(21, { kind: "closed", structureWide: true })] });
    expect(await wideAndField.view.result.current.nav(target("2026-11-11T18:00:00.000Z"))).toBe(detail(uuid(21)));
    cleanup();
    const onlyField = await mountNav({ events: [ev(20, { kind: "closed" })] });
    expect(await onlyField.view.result.current.nav(target("2026-11-11T18:00:00.000Z"))).toBe(detail(uuid(20)));
  });

  test("move_hold ignorato: il Calendario", async () => {
    const { view } = await mountNav({ events: [ev(30, { source: "move_hold" })] });
    expect(await view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(30))).toBe(calendar());
  });

  test("estremi: inizio incluso, fine esclusa", async () => {
    const { view } = await mountNav({ events: [ev(40)] });
    expect(await view.result.current.nav(target("2026-11-11T17:00:00.000Z"), uuid(99))).toBe(detail(uuid(40)));
    expect(await view.result.current.nav(target("2026-11-11T19:00:00.000Z"), uuid(99))).toBe(calendar());
  });

  test("date ISO in formati diversi nel target e negli eventi", async () => {
    const { view } = await mountNav({ events: [ev(50, { startAt: "2026-11-11T19:00:00+02:00", endAt: "2026-11-11T21:00:00+02:00" })] });
    expect(await view.result.current.nav(target("2026-11-11T17:30:00Z"), uuid(99))).toBe(detail(uuid(50)));
    expect(await view.result.current.nav(target("2026-11-11T19:30:00+00:00"), uuid(99))).toBe(calendar());
  });

  test("secondo giorno di una chiusura di più giorni: il giorno è quello dell'istante della card e il dettaglio si trova", async () => {
    const closure = ev(60, { kind: "closed", structureWide: true, startAt: "2026-11-10T07:00:00.000Z", endAt: "2026-11-13T07:00:00.000Z", wholeDay: true });
    const { view, calendarUrls } = await mountNav({ events: [closure] });
    expect(await view.result.current.nav(target("2026-11-12T10:00:00.000Z"))).toBe(detail(uuid(60), "2026-11-12"));
    expect(calendarUrls[0]!.searchParams.get("from")).toBe("2026-11-11");
  });

  test("due strutture: la richiesta usa la struttura del campo giusto", async () => {
    const { view, calendarUrls } = await mountNav({ twoStructures: true, events: [] });
    await view.result.current.nav(target("2026-11-11T18:00:00.000Z", FIELD_B), uuid(99));
    await view.result.current.nav(target("2026-11-11T18:00:00.000Z", FIELD), uuid(99));
    expect(calendarUrls.map((u) => [u.searchParams.get("fieldId"), u.searchParams.get("structureId")])).toEqual([[FIELD_B, S2], [FIELD, S1]]);
  });

  test("fuso diverso da Roma, vicino a mezzanotte: il giorno è quello della struttura", async () => {
    // 2026-11-12T04:30Z: a New York (UTC-5) sono le 23:30 dell'11, a Roma le 05:30 del 12
    const { view } = await mountNav({ twoStructures: true, events: [] });
    expect(await view.result.current.nav(target("2026-11-12T04:30:00.000Z", FIELD_B), uuid(99))).toBe(calendar("2026-11-11", FIELD_B));
    expect(await view.result.current.nav(target("2026-11-12T04:30:00.000Z", FIELD), uuid(99))).toBe(calendar("2026-11-12", FIELD));
  });

  test("campo sconosciuto: il ripiego di sempre (giorno a Roma), senza richieste al calendario", async () => {
    const { view, calendarUrls } = await mountNav({ events: [ev(10)] });
    expect(await view.result.current.nav(target("2026-11-11T22:30:00.000Z", uuid(77)), uuid(10))).toBe(calendar("2026-11-11", uuid(77)));
    expect(calendarUrls).toHaveLength(0);
  });

  test("strutture non ancora arrivate: il ripiego di sempre, senza richieste al calendario", async () => {
    const { view, calendarUrls } = await mountNav({ structuresStatus: 500 }, 0);
    expect(await view.result.current.nav(target("2026-11-11T22:30:00.000Z"), uuid(10))).toBe(calendar("2026-11-11"));
    expect(calendarUrls).toHaveLength(0);
  });

  test("data non valida o assente: il Calendario sul campo, senza giorno, e nessuna richiesta", async () => {
    const { view, calendarUrls } = await mountNav({ events: [ev(10)] });
    expect(await view.result.current.nav(target("non-una-data"), uuid(10))).toBe(`/gestore/calendario?campo=${FIELD}`);
    expect(await view.result.current.nav(`calendar:${FIELD}`, uuid(10))).toBe(`/gestore/calendario?campo=${FIELD}`);
    expect(calendarUrls).toHaveLength(0);
  });

  test("errore della richiesta: la promessa si rifiuta (la chat ripiega sul Calendario)", async () => {
    const { view } = await mountNav({ calendarStatus: 500 });
    await expect(view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(10))).rejects.toBeDefined();
  });

  test("ogni «Vedi evento» rilegge il calendario (staleTime 0) e la callback resta la stessa quando arrivano le strutture", async () => {
    const { view, calendarUrls } = await mountNav({ events: [ev(10)] }, 1, false);
    const before = view.result.current.nav;
    await waitFor(() => expect(view.result.current.loaded).toBe(1));
    expect(view.result.current.nav).toBe(before);
    await view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(10));
    await view.result.current.nav(target("2026-11-11T18:00:00.000Z"), uuid(10));
    expect(calendarUrls).toHaveLength(2);
  });
});
