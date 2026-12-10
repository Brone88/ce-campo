import { describe, expect, test } from "vitest";
import type { Booking } from "@cecampo/shared";
import { t } from "../../copy/it";
import type { SearchOption } from "../searchOption";
import type { ResultCardWidget } from "./buttonsUsable";
import { liveStatus } from "./liveStatus";

const widget = (over: Partial<ResultCardWidget> = {}): ResultCardWidget => ({ type: "result_card", state: "pending", title: "Sporting Club", ...over }) as ResultCardWidget;
const option = (over: Partial<SearchOption>): SearchOption => ({ state: "pending", progress: null, outcome: null, closedReason: null, ...over }) as SearchOption;
const booking = (status: Booking["status"]) => ({ status }) as Booking;

describe("liveStatus", () => {
  test("senza sorgente vale lo stato salvato, con la sua etichetta", () => {
    expect(liveStatus(widget({ state: "unavailable", statusLabel: "Chiuso · Ferie" }), undefined, t)).toEqual({ state: "unavailable", label: "Chiuso · Ferie" });
  });

  test("ricerca: lo stato è quello dell'opzione; l'etichetta solo se non disponibile", () => {
    expect(liveStatus(widget({ statusLabel: "vecchia" }), { option: option({ state: "available" }), status: "OPTIONS_AVAILABLE" }, t)).toEqual({ state: "available", label: undefined });
    expect(liveStatus(widget(), { option: option({ state: "unavailable", outcome: "closed", closedReason: "Ferie" }), status: "NO_AVAILABILITY" }, t)).toEqual({ state: "unavailable", label: "Chiuso · Ferie" });
    expect(liveStatus(widget(), { option: option({ state: "external", unavailableReason: "Lavori al campo" }), status: "SEARCHING" }, t)).toEqual({ state: "external", label: "Non disponibile · Lavori al campo" });
  });

  test("ricerca chiusa senza disponibilità: una scheda in attesa non lo è più", () => {
    expect(liveStatus(widget(), { option: option({ state: "pending" }), status: "NO_AVAILABILITY" }, t).state).toBe("unavailable");
  });

  test("prenotazione: l'etichetta salvata resta se lo stato è lo stesso, altrimenti «Annullata» per CANCELLED", () => {
    expect(liveStatus(widget({ state: "unavailable", statusLabel: "Annullata dalla struttura" }), { booking: booking("CANCELLED") }, t)).toEqual({ state: "unavailable", label: "Annullata dalla struttura" });
    expect(liveStatus(widget({ state: "booked", statusLabel: "x" }), { booking: booking("CANCELLED") }, t)).toEqual({ state: "unavailable", label: t("history.cancelled") });
    expect(liveStatus(widget({ state: "booked" }), { booking: booking("CONFLICT_REPORTED") }, t)).toEqual({ state: "conflict", label: undefined });
  });
});
