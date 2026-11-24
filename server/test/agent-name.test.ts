import { describe, expect, it } from "vitest";
import { agentForms } from "@cecampo/shared";

describe("agentForms", () => {
  it("«Il Joker»: maschile dall'articolo", () => {
    expect(agentForms("Il Joker")).toEqual({
      agentName: "Il Joker",
      agentNameMid: "il Joker",
      alAgent: "al Joker",
      delAgent: "del Joker",
      conAgent: "con il Joker",
      agentO: "o",
    });
  });
  it("«Orietta»: nome proprio, genere dal parametro (predefinito f)", () => {
    expect(agentForms("Orietta")).toEqual({
      agentName: "Orietta",
      agentNameMid: "Orietta",
      alAgent: "a Orietta",
      delAgent: "di Orietta",
      conAgent: "con Orietta",
      agentO: "a",
    });
    expect(agentForms("Orietta", "m").agentO).toBe("o");
  });
  it("«Lo Gnomo»", () => {
    const f = agentForms("Lo Gnomo");
    expect([f.agentNameMid, f.alAgent, f.delAgent, f.conAgent, f.agentO]).toEqual(["lo Gnomo", "allo Gnomo", "dello Gnomo", "con lo Gnomo", "o"]);
  });
  it("«L'Oracolo» (anche con apostrofo tipografico): genere dal parametro", () => {
    const f = agentForms("L'Oracolo", "m");
    expect([f.agentNameMid, f.alAgent, f.delAgent, f.conAgent, f.agentO]).toEqual(["l'Oracolo", "all'Oracolo", "dell'Oracolo", "con l'Oracolo", "o"]);
    expect(agentForms("L’Oracolo").alAgent).toBe("all’Oracolo");
    expect(agentForms("L’Oracolo").agentNameMid).toBe("l’Oracolo");
    expect(agentForms("L'Aquila").agentO).toBe("a");
  });
  it("«La Volpe»: femminile dall'articolo anche con genere m", () => {
    const f = agentForms("La Volpe", "m");
    expect([f.agentNameMid, f.alAgent, f.delAgent, f.conAgent, f.agentO]).toEqual(["la Volpe", "alla Volpe", "della Volpe", "con la Volpe", "a"]);
  });
  it("plurali e maiuscole dell'articolo", () => {
    expect(agentForms("I Tre").alAgent).toBe("ai Tre");
    expect(agentForms("GLI Amici").delAgent).toBe("degli Amici");
    expect(agentForms("Le Muse").conAgent).toBe("con le Muse");
  });
  it("un nome che comincia come un articolo ma senza separatore resta nome proprio", () => {
    expect(agentForms("Ilaria").alAgent).toBe("a Ilaria");
    expect(agentForms("Lea").delAgent).toBe("di Lea");
  });
});
