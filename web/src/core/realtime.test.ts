import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import { applyRealtimeEvent, REALTIME_EVENTS } from "./realtime";

describe("realtime: booking.updated", () => {
  test("è tra gli eventi ascoltati e invalida prenotazioni del giocatore, del gestore e calendario", () => {
    expect(REALTIME_EVENTS).toContain("booking.updated");
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    applyRealtimeEvent(qc, { type: "booking.updated", bookingId: "b", structureId: "s", userId: null });
    expect(spy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([["bookings"], ["gestore", "bookings"], ["gestore", "calendar"]]);
  });
});

describe("realtime: spostamenti (#108)", () => {
  test("move.requested e move.updated sono ascoltati e invalidano richieste, prenotazioni e calendario del gestore", () => {
    for (const type of ["move.requested", "move.updated"] as const) {
      expect(REALTIME_EVENTS).toContain(type);
      const qc = new QueryClient();
      const spy = vi.spyOn(qc, "invalidateQueries");
      applyRealtimeEvent(qc, { type, structureId: "s", requestId: "r" });
      expect(spy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([["gestore", "move-requests"], ["gestore", "bookings"], ["gestore", "calendar"]]);
    }
  });
});

describe("realtime: bookings.seen (#119)", () => {
  test("è ascoltato e invalida le prenotazioni del gestore (elenco e numero della campanella)", () => {
    expect(REALTIME_EVENTS).toContain("bookings.seen");
    const qc = new QueryClient();
    qc.setQueryData(["gestore", "bookings", "unseen"], { total: 2 });
    qc.setQueryData(["gestore", "bookings"], { bookings: [] });
    const spy = vi.spyOn(qc, "invalidateQueries");
    applyRealtimeEvent(qc, { type: "bookings.seen", structureId: "s" });
    expect(spy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([["gestore", "bookings"]]);
    expect(qc.getQueryState(["gestore", "bookings", "unseen"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["gestore", "bookings"])?.isInvalidated).toBe(true);
  });
});

describe("realtime: notice.updated", () => {
  test("invalida solo le query degli avvisi che contengono la struttura, e quelli del gestore", () => {
    expect(REALTIME_EVENTS).toContain("notice.updated");
    const qc = new QueryClient();
    qc.setQueryData(["notices", "a", "s"], {});
    qc.setQueryData(["notices", "b"], {});
    qc.setQueryData(["bookings"], {});
    applyRealtimeEvent(qc, { type: "notice.updated", structureId: "s" });
    expect(qc.getQueryState(["notices", "a", "s"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["notices", "b"])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["bookings"])?.isInvalidated).toBe(false);
    const spy = vi.spyOn(qc, "invalidateQueries");
    applyRealtimeEvent(qc, { type: "notice.updated", structureId: "s" });
    expect(spy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([undefined, ["gestore", "notices"]]);
  });
});

describe("realtime: verifiche", () => {
  test("check.updated è ascoltato e invalida le verifiche del gestore, come check.created", () => {
    expect(REALTIME_EVENTS).toContain("check.updated");
    for (const type of ["check.created", "check.updated"] as const) {
      const qc = new QueryClient();
      const spy = vi.spyOn(qc, "invalidateQueries");
      applyRealtimeEvent(qc, { type, structureId: "s", checkId: "c" });
      expect(spy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([["gestore", "checks"]]);
    }
  });

  test("alla riapertura del canale dopo un'interruzione si ricaricano le verifiche, non alla prima apertura", async () => {
    const sources: Array<{ onopen?: () => void; onerror?: () => void; readyState: number; close: () => void; addEventListener: () => void }> = [];
    class FakeEventSource {
      static CLOSED = 2;
      onopen?: () => void;
      onerror?: () => void;
      readyState = 1;
      constructor() {
        sources.push(this);
      }
      close() {}
      addEventListener() {}
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    const qc = new QueryClient();
    qc.setQueryData(["gestore", "checks", "pending"], { checks: [], total: 0 });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { useRealtime } = await import("./realtime");
    renderHook(() => useRealtime(), { wrapper });
    act(() => sources[0]!.onopen?.());
    expect(qc.getQueryState(["gestore", "checks", "pending"])?.isInvalidated).toBe(false);
    act(() => sources[0]!.onerror?.());
    act(() => sources[0]!.onopen?.());
    expect(qc.getQueryState(["gestore", "checks", "pending"])?.isInvalidated).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe("realtime: ascolto degli eventi", () => {
  test("subscribe riceve solo gli eventi dal vivo, con l'annullamento ripetibile; un ascoltatore che fallisce non ferma gli altri", async () => {
    const handlers = new Map<string, (ev: { data: string }) => void>();
    class FakeEventSource {
      static CLOSED = 2;
      onopen?: () => void;
      onerror?: () => void;
      readyState = 1;
      close() {}
      addEventListener(type: string, fn: (ev: { data: string }) => void) {
        handlers.set(type, fn);
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { useRealtime } = await import("./realtime");
    const { result } = renderHook(() => useRealtime(), { wrapper });
    const got: unknown[] = [];
    const off = result.current.subscribe(() => {
      throw new Error("boom");
    });
    const off2 = result.current.subscribe((e) => got.push(e));
    act(() => handlers.get("check.created")!({ data: JSON.stringify({ checkId: "c" }) }));
    expect(got).toEqual([{ checkId: "c", type: "check.created" }]);
    off();
    off();
    off2();
    off2();
    act(() => handlers.get("check.created")!({ data: JSON.stringify({ checkId: "d" }) }));
    expect(got).toHaveLength(1);
    spy.mockRestore();
    vi.unstubAllGlobals();
  });
});
