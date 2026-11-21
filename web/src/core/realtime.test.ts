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
