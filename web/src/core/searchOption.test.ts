import { describe, expect, test } from "vitest";
import type { SearchOption } from "./searchOption";
import { optionOutcomeLabel, optionProgressLabel } from "./searchOption";
import { t } from "../copy/it";

const option = (over: Partial<SearchOption>): SearchOption =>
  ({ state: "pending", progress: null, outcome: null, closedReason: null, ...over }) as SearchOption;

describe("etichette del contatto con la struttura", () => {
  const at = "2037-06-03T08:30:00.000Z";
  const label = (o: SearchOption, status: Parameters<typeof optionProgressLabel>[1] = "SEARCHING") => optionProgressLabel(o, status, t);

  test("un'etichetta per ogni passo", () => {
    expect(label(option({ progress: { step: "sending" } }))).toBe("Invio della richiesta alla struttura…");
    expect(label(option({ progress: { step: "sent" } }))).toBe("Messaggio inviato · in attesa di risposta");
    expect(label(option({ progress: { step: "calling", attempt: 2 } }))).toBe("Tentativo di chiamata n. 2");
    expect(label(option({ progress: { step: "choosingField" } }))).toBe("Campo libero · in attesa di sapere quale");
  });

  test("gli orari sono HH:MM", () => {
    expect(label(option({ progress: { step: "callScheduled", at } }))).toMatch(/^Chiamata prevista alle \d{2}:\d{2}$/);
    expect(label(option({ progress: { step: "noAnswerRetry", at } }))).toMatch(/^Nessuna risposta · nuovo tentativo alle \d{2}:\d{2}$/);
  });

  test("solo per un'opzione in attesa di una ricerca attiva", () => {
    const o = option({ progress: { step: "sent" } });
    expect(label(o, "OPTIONS_AVAILABLE")).toBeDefined();
    expect(label(o, "NO_AVAILABILITY")).toBeUndefined();
    expect(label(o, "CANCELLED")).toBeUndefined();
    expect(label(option({ state: "unavailable", progress: { step: "sent" } }))).toBeUndefined();
    expect(label(option({}))).toBeUndefined();
  });

  test("nessuna risposta: occhiello dedicato solo sulla card spenta", () => {
    expect(optionOutcomeLabel(option({ state: "unavailable", outcome: "noAnswer" }), t)).toBe("Nessuna risposta dalla struttura");
    expect(optionOutcomeLabel(option({ state: "unavailable" }), t)).toBeUndefined();
    expect(optionOutcomeLabel(option({ state: "pending", outcome: "noAnswer" }), t)).toBeUndefined();
  });

  test("chiuso: «Chiuso» o «Chiuso · motivo» solo sulla card spenta", () => {
    expect(optionOutcomeLabel(option({ state: "unavailable", outcome: "closed" }), t)).toBe("Chiuso");
    expect(optionOutcomeLabel(option({ state: "unavailable", outcome: "closed", closedReason: "Ferie" }), t)).toBe("Chiuso · Ferie");
    expect(optionOutcomeLabel(option({ state: "pending", outcome: "closed" }), t)).toBeUndefined();
  });

  test("#125: occupata con un motivo: «Non disponibile · motivo», «Chiuso» vince, senza motivo resta lo stato", () => {
    expect(optionOutcomeLabel(option({ state: "unavailable", unavailableReason: "Lavori al campo" }), t)).toBe("Non disponibile · Lavori al campo");
    expect(optionOutcomeLabel(option({ state: "unavailable", outcome: "closed", closedReason: "Ferie", unavailableReason: "Lavori al campo" }), t)).toBe("Chiuso · Ferie");
    expect(optionOutcomeLabel(option({ state: "unavailable", unavailableReason: null }), t)).toBeUndefined();
    expect(optionOutcomeLabel(option({ state: "pending", unavailableReason: "Lavori al campo" }), t)).toBeUndefined();
    // ricerca nuova su un orario occupato: l'opzione è «external», il motivo si legge lo stesso
    expect(optionOutcomeLabel(option({ state: "external", unavailableReason: "Lavori al campo" }), t)).toBe("Non disponibile · Lavori al campo");
    expect(optionOutcomeLabel(option({ state: "external", unavailableReason: null }), t)).toBeUndefined();
  });
});
