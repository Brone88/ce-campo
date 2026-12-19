/**
 * Limiti alle ricerche di un giocatore (Trello #155): ogni ricerca scrive ai gestori e puo' farli chiamare al telefono.
 * Modificabili a runtime solo per i test.
 */
export const searchLimits = {
  /** Ricerche nuove per utente, da qualunque parte arrivino (form, chat, sostituzione, «Cerca un altro campo»), anche se poi annullate. */
  perHour: 10,
  perDay: 30,
  /** Anticipo massimo dell'inizio. */
  horizonDays: 90,
};
