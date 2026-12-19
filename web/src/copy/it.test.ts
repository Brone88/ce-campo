import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it as test } from "vitest";
import { agentForms } from "@cecampo/shared";
import { it, interpolate, pendingCopy, t } from "./it";

describe("catalogo dei testi", () => {
  test("interpola i segnaposto", () => {
    expect(t("composer.placeholder", agentForms("Ada"))).toBe("Scrivi a Ada…");
    expect(interpolate("{x} e {y}", { x: 1 })).toBe("1 e {y}");
  });

  test("nessun nome di brand scritto come letterale", () => {
    const bad = Object.entries(it).filter(([, v]) => /orietta|joker|c.è campo|digital mop/i.test(v));
    expect(bad).toEqual([]);
  });

  test("pendingCopy elenca solo chiavi esistenti, senza doppioni", () => {
    expect(new Set(pendingCopy).size).toBe(pendingCopy.length);
    for (const k of pendingCopy) expect(it).toHaveProperty([k]);
  });

  test("le voci completate a mano sono marcate TODO(copy) nel sorgente generato", () => {
    const src = readFileSync(join(__dirname, "generated.ts"), "utf8");
    expect((src.match(/TODO\(copy:/g) ?? []).length).toBeGreaterThanOrEqual(41);
  });

  test("segnaposto ammessi", () => {
    const allowed = new Set(["agentName", "agentNameMid", "alAgent", "delAgent", "conAgent", "agentO", "serviceName", "n", "used", "cap", "name", "email", "field", "when", "min", "max", "km", "mode", "range", "status", "from", "to", "old", "new", "state", "channel", "code", "city", "active", "suspended", "draft", "types", "until", "phone", "time", "env", "surface", "price", "days", "total", "reason", "slot", "note", "target", "day", "text", "date", "amount", "checks", "moves", "pending", "bookings", "duration", "h", "m", "requestedTime", "structure", "pct", "title", "period", "seconds"]);
    for (const v of Object.values(it)) for (const m of v.matchAll(/\{(\w+)\}/g)) expect(allowed.has(m[1]!)).toBe(true);
  });
});

describe("forme del nome dell'agente", () => {
  const render = (key: Parameters<typeof t>[0], name: string, gender: "m" | "f" = "f") => t(key, agentForms(name, gender));

  test("con un nome senza articolo («Ada») le frasi restano quelle di sempre", () => {
    expect(render("composer.placeholder", "Ada")).toBe("Scrivi a Ada…");
    expect(render("chat.heading", "Ada")).toBe("Chat con Ada");
    expect(render("gestore.home.impostazioni-di-agentname", "Ada")).toBe("Impostazioni di Ada");
    expect(render("gestore.subscription.agentname-e-attiva-per-la-tua-strutt", "Ada")).toBe("Ada è attiva per la tua struttura.");
    expect(render("gestore.channels.quando-puo-chiamarti-agentname", "Ada")).toBe("Quando può chiamarti Ada?");
    expect(render("gestore.call.agentname-ti-informa", "Ada")).toBe("Ada ti informa");
  });

  test("con «Il Joker» articolo e genere concordano", () => {
    expect(render("composer.placeholder", "Il Joker")).toBe("Scrivi al Joker…");
    expect(render("chat.heading", "Il Joker")).toBe("Chat con il Joker");
    expect(render("gestore.home.impostazioni-di-agentname", "Il Joker")).toBe("Impostazioni del Joker");
    expect(render("gestore.subscription.agentname-e-attiva-per-la-tua-strutt", "Il Joker")).toBe("Il Joker è attivo per la tua struttura.");
    expect(render("gestore.channels.quando-puo-chiamarti-agentname", "Il Joker")).toBe("Quando può chiamarti il Joker?");
    expect(render("gestore.call.agentname-ti-informa", "Il Joker")).toBe("Il Joker ti informa");
  });
});
