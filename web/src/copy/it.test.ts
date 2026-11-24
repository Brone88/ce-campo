import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it as test } from "vitest";
import { it, interpolate, pendingCopy, t } from "./it";

describe("catalogo dei testi", () => {
  test("interpola i segnaposto", () => {
    expect(t("composer.placeholder", { agentName: "Ada" })).toBe("Scrivi a Ada…");
    expect(interpolate("{x} e {y}", { x: 1 })).toBe("1 e {y}");
  });

  test("nessun nome di brand scritto come letterale", () => {
    const bad = Object.entries(it).filter(([, v]) => /orietta|c.è campo|digital mop/i.test(v));
    expect(bad).toEqual([]);
  });

  test("pendingCopy elenca solo chiavi esistenti, senza doppioni", () => {
    expect(new Set(pendingCopy).size).toBe(pendingCopy.length);
    for (const k of pendingCopy) expect(it).toHaveProperty([k]);
  });

  test("le voci completate a mano sono marcate TODO(copy) nel sorgente generato", () => {
    const src = readFileSync(join(__dirname, "generated.ts"), "utf8");
    expect((src.match(/TODO\(copy:/g) ?? []).length).toBeGreaterThanOrEqual(44);
  });

  test("segnaposto ammessi", () => {
    const allowed = new Set(["agentName", "serviceName", "n", "used", "cap", "name", "email", "field", "when", "min", "max", "km", "mode", "range", "status", "from", "to", "old", "new", "state", "channel", "code", "city", "active", "suspended", "draft", "types", "until", "phone", "time", "env", "surface", "price", "days", "total", "reason", "slot", "note", "target", "day", "text", "date", "amount"]);
    for (const v of Object.values(it)) for (const m of v.matchAll(/\{(\w+)\}/g)) expect(allowed.has(m[1]!)).toBe(true);
  });
});
