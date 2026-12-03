import { describe, expect, test } from "vitest";
import { isGridSlot } from "./time";

// Europe/Rome in inverno è UTC+1: 08:00 locali = 07:00Z
const structure = { openingTime: "08:00", closingTime: "23:00", timezone: "Europe/Rome" };
const at = (hhmm: string) => `2026-11-12T${hhmm}:00.000Z`;

describe("isGridSlot", () => {
  test("uno slot di 90 minuti che parte a apertura + k·90' è della griglia", () => {
    expect(isGridSlot(at("07:00"), at("08:30"), structure)).toBe(true); // 08:00–09:30
    expect(isGridSlot(at("08:30"), at("10:00"), structure)).toBe(true); // 09:30–11:00
  });

  test("l'ultimo slot che finisce alla chiusura è della griglia; uno che la supera no", () => {
    expect(isGridSlot(at("20:30"), at("22:00"), { ...structure, closingTime: "23:00" })).toBe(true); // 21:30–23:00
    expect(isGridSlot(at("22:00"), at("23:30"), structure)).toBe(false); // 23:00–00:30
    expect(isGridSlot(at("19:00"), at("20:30"), { ...structure, closingTime: "21:00" })).toBe(false); // 20:00–21:30, oltre la chiusura
  });

  test("un orario fuori dai multipli di 90 minuti non è della griglia", () => {
    expect(isGridSlot(at("20:00"), at("21:30"), structure)).toBe(false); // 21:00–22:30
    expect(isGridSlot(at("07:15"), at("08:45"), structure)).toBe(false); // 08:15–09:45
  });

  test("una durata diversa da 90 minuti non è della griglia; prima dell'apertura nemmeno", () => {
    expect(isGridSlot(at("07:00"), at("08:00"), structure)).toBe(false);
    expect(isGridSlot(at("05:30"), at("07:00"), structure)).toBe(false); // 06:30–08:00
  });
});
