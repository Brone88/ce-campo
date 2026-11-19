-- Stato terminale «NO_AVAILABILITY» (nessuna disponibilita'): la colonna e' testo, nessuna DDL.
-- Le ricerche gia' esaurite (hanno opzioni, nessuna in attesa o disponibile) restavano attive: si chiudono.
UPDATE "searches" s SET "status" = 'NO_AVAILABILITY', "updated_at" = now()
 WHERE s."status" IN ('SEARCHING', 'OPTIONS_AVAILABLE')
   AND EXISTS (SELECT 1 FROM "search_options" o WHERE o."search_id" = s."id")
   AND NOT EXISTS (SELECT 1 FROM "search_options" o WHERE o."search_id" = s."id" AND o."state" IN ('pending', 'available'));--> statement-breakpoint
-- Metering: le operazioni di ricerca delle ricerche chiuse si chiudono come non completate (come in 0010).
UPDATE "operations" SET "outcome" = 'not_completed', "ended_at" = now()
 WHERE "outcome" = 'open' AND "type" = 'search'
   AND "search_id" IN (SELECT "id" FROM "searches" WHERE "status" = 'NO_AVAILABILITY');
