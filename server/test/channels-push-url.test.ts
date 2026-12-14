/** Dove porta il clic sulla Web Push del giocatore (Trello #87). Funzione pura: nessun DB. */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PLAYER_KIND_LIST, playerPushUrl, type PlayerKind } from "../src/channels/dispatcher";

describe("playerPushUrl", () => {
  const searchId = randomUUID();
  const bookingId = randomUUID();
  const SEARCH_KINDS: PlayerKind[] = ["player.option_available", "player.option_lost", "player.search_exhausted"];
  // avvisi del piano (Trello #115): aprono la pagina «Il tuo piano»
  const PLAN_KINDS: PlayerKind[] = ["player.trial_ended", "player.payment_failed", "player.subscription_ended", "player.price_change"];

  it("ogni kind del giocatore ha una destinazione: ricerca, prenotazione o piano", () => {
    expect(PLAYER_KIND_LIST.length).toBeGreaterThan(0);
    for (const kind of PLAYER_KIND_LIST) {
      const url = playerPushUrl(kind, { bookingId }, { searchId });
      const expected = PLAN_KINDS.includes(kind) ? "/account/piano" : SEARCH_KINDS.includes(kind) ? `/prenota/ricerca/${searchId}` : `/storico/${bookingId}`;
      expect(url, kind).toBe(expected);
    }
  });

  it("la prenotazione si legge dalla colonna dell'outbox o dal payload; senza id si ripiega su /storico", () => {
    expect(playerPushUrl("player.booked", { bookingId: null }, { bookingId })).toBe(`/storico/${bookingId}`);
    expect(playerPushUrl("player.conflict", {}, {})).toBe("/storico");
    expect(playerPushUrl("player.option_lost", { bookingId }, {})).toBe("/storico");
  });

  it("un id che non sembra un id non entra nell'indirizzo", () => {
    expect(playerPushUrl("player.move_request", {}, { bookingId: "../x?y" })).toBe("/storico");
    expect(playerPushUrl("player.move_request", {}, { bookingId: "deadbeef" })).toBe("/storico");
    expect(playerPushUrl("player.option_lost", {}, { searchId: "deadbeef" })).toBe("/storico");
  });
});
