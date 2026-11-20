-- Esito «declined» del conflitto (la giocatrice non autorizza nessuna alternativa: prenotazione annullata); sostituisce l'inutilizzato «resolved».
-- La colonna e' testo, nessuna DDL.
UPDATE "conflicts" SET "status" = 'declined' WHERE "status" = 'resolved';
