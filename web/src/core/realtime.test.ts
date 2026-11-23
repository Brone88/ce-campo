import { QueryClient } from "@tanstack/react-query";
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
