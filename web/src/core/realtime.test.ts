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
