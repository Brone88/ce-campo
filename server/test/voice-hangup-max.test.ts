import { describe, expect, it } from "vitest";
import { maxCallMs } from "../src/channels/voice-hangup";

describe("maxCallMs (Trello #136)", () => {
  it("le chiamate al gestore durano 330 s, lo spostamento al giocatore 150 s", () => {
    for (const mode of ["availability_check", "booking_notice", "booking_cancelled", "move_result"]) expect(maxCallMs(mode)).toBe(330_000);
    expect(maxCallMs(undefined, "check.fallback_call")).toBe(330_000);
    expect(maxCallMs("move_request", "move.fallback_call", "gestore")).toBe(330_000);
    expect(maxCallMs("move_request", "move.fallback_call")).toBe(330_000);
    expect(maxCallMs("move_request", "move.fallback_call", "player")).toBe(150_000);
    expect(maxCallMs(undefined, "move.fallback_call", "player")).toBe(150_000);
    expect(maxCallMs()).toBe(330_000);
  });
});
