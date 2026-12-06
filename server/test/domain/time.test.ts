import { describe, expect, it } from "vitest";
import { localToUtc, utcToLocal, isoWeekday, addDays } from "../../src/domain/time";
import { anchoredGridForDay } from "../../src/domain/grid";

describe("Europe/Rome time helpers (DST-correct)", () => {
  it("converts winter and summer wall-clock times", () => {
    expect(localToUtc(2026, 1, 15, 20, 0).toISOString()).toBe("2026-01-15T19:00:00.000Z"); // CET
    expect(localToUtc(2026, 7, 15, 20, 0).toISOString()).toBe("2026-07-15T18:00:00.000Z"); // CEST
  });

  it("spring-forward on 2026-03-29: the day before is CET, the day after CEST", () => {
    expect(localToUtc(2026, 3, 28, 20, 0).toISOString()).toBe("2026-03-28T19:00:00.000Z");
    expect(localToUtc(2026, 3, 30, 20, 0).toISOString()).toBe("2026-03-30T18:00:00.000Z");
    // 12:00 on the transition day is already CEST
    expect(localToUtc(2026, 3, 29, 12, 0).toISOString()).toBe("2026-03-29T10:00:00.000Z");
    // 02:30 does not exist: shifted forward to 03:30 CEST
    expect(localToUtc(2026, 3, 29, 2, 30).toISOString()).toBe("2026-03-29T01:30:00.000Z");
  });

  it("fall-back on 2026-10-25: the day before is CEST, the day after CET; 02:30 is ambiguous (earlier wins)", () => {
    expect(localToUtc(2026, 10, 24, 20, 0).toISOString()).toBe("2026-10-24T18:00:00.000Z");
    expect(localToUtc(2026, 10, 26, 20, 0).toISOString()).toBe("2026-10-26T19:00:00.000Z");
    expect(localToUtc(2026, 10, 25, 12, 0).toISOString()).toBe("2026-10-25T11:00:00.000Z");
    expect(localToUtc(2026, 10, 25, 2, 30).toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("round-trips and handles overflowing days", () => {
    const d = localToUtc(2026, 6, 10, 18, 45);
    expect(utcToLocal(d)).toMatchObject({ year: 2026, month: 6, day: 10, hour: 18, minute: 45 });
    expect(localToUtc(2026, 3, 32, 0, 0).toISOString()).toBe(localToUtc(2026, 4, 1, 0, 0).toISOString());
  });

  it("ISO weekdays and date arithmetic", () => {
    expect(isoWeekday({ year: 2037, month: 6, day: 1 })).toBe(1); // Monday
    expect(isoWeekday({ year: 2037, month: 6, day: 7 })).toBe(7); // Sunday
    expect(addDays({ year: 2026, month: 12, day: 31 }, 1)).toEqual({ year: 2027, month: 1, day: 1 });
  });

  it("the 90-minute grid is 14:00-23:00 (six slots) on every day, including DST days", () => {
    for (const day of [
      { year: 2026, month: 3, day: 29 },
      { year: 2026, month: 10, day: 25 },
      { year: 2026, month: 6, day: 10 },
    ]) {
      const grid = anchoredGridForDay(day, { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" }, [], new Date());
      expect(grid).toHaveLength(6);
      expect(utcToLocal(grid[0]!.start)).toMatchObject({ hour: 14, minute: 0 });
      expect(utcToLocal(grid[5]!.end)).toMatchObject({ hour: 23, minute: 0 });
      for (const g of grid) expect(g.end.getTime() - g.start.getTime()).toBe(90 * 60_000);
    }
  });
});
