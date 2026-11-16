ALTER TABLE "player_prefs" ADD COLUMN "ordered_structure_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "player_prefs" ADD COLUMN "excluded_structure_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "searches" ADD COLUMN "effective_first_choice_structure_id" uuid;--> statement-breakpoint
ALTER TABLE "searches" ADD CONSTRAINT "searches_effective_first_choice_structure_id_structures_id_fk" FOREIGN KEY ("effective_first_choice_structure_id") REFERENCES "public"."structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Preferenze per struttura: una struttura prende la posizione del suo primo campo; e' esclusa solo se lo erano tutti i suoi campi attivi.
UPDATE "player_prefs" pp SET "ordered_structure_ids" = COALESCE((
  SELECT jsonb_agg(x."structure_id" ORDER BY x."pos")
  FROM (
    SELECT f."structure_id", MIN(o."pos") AS "pos"
    FROM jsonb_array_elements_text(pp."ordered_field_ids") WITH ORDINALITY AS o("field_id", "pos")
    JOIN "fields" f ON f."id" = o."field_id"::uuid
    GROUP BY f."structure_id"
  ) x
), '[]'::jsonb)
WHERE jsonb_array_length(pp."ordered_field_ids") > 0;--> statement-breakpoint
UPDATE "player_prefs" pp SET "excluded_structure_ids" = COALESCE((
  SELECT jsonb_agg(x."structure_id")
  FROM (
    SELECT f."structure_id"
    FROM jsonb_array_elements_text(pp."excluded_field_ids") AS e("field_id")
    JOIN "fields" f ON f."id" = e."field_id"::uuid AND f."status" = 'active'
    GROUP BY f."structure_id"
    HAVING COUNT(DISTINCT f."id") = (SELECT COUNT(*) FROM "fields" a WHERE a."structure_id" = f."structure_id" AND a."status" = 'active')
  ) x
), '[]'::jsonb)
WHERE jsonb_array_length(pp."excluded_field_ids") > 0;--> statement-breakpoint
-- Prima scelta per struttura.
UPDATE "searches" s SET "effective_first_choice_structure_id" = f."structure_id"
  FROM "fields" f WHERE f."id" = s."effective_first_choice_field_id";--> statement-breakpoint
-- Le ricerche in corso erano per campo: annullate (come in 0009), le loro opzioni si chiudono.
UPDATE "searches" SET "status" = 'CANCELLED', "updated_at" = now()
 WHERE "status" IN ('SEARCHING', 'OPTIONS_AVAILABLE');--> statement-breakpoint
UPDATE "search_options" SET "state" = 'unavailable', "updated_at" = now()
 WHERE "state" IN ('pending', 'available')
   AND "search_id" IN (SELECT "id" FROM "searches" WHERE "status" = 'CANCELLED');--> statement-breakpoint
-- Verifiche e slot legati alle ricerche annullate (come in 0009): richieste ritirate, slot di nuovo ignoti, verifiche annullate.
UPDATE "notifications_outbox" SET "status" = 'failed', "last_error" = 'cancelled:migration'
 WHERE "status" = 'pending' AND "kind" IN ('check.request', 'check.fallback_call')
   AND "payload"->>'checkId' IN (SELECT "id"::text FROM "availability_checks" WHERE "status" = 'CHECKING');--> statement-breakpoint
UPDATE "slot_states" SET "state" = 'UNKNOWN', "updated_at" = now(), "version" = "version" + 1 WHERE "state" = 'CHECKING';--> statement-breakpoint
UPDATE "search_options" SET "check_id" = NULL, "slot_version" = NULL, "updated_at" = now()
 WHERE "check_id" IN (SELECT "id" FROM "availability_checks" WHERE "status" = 'CHECKING');--> statement-breakpoint
UPDATE "availability_checks" SET "status" = 'CANCELLED', "reason" = 'migration_0010' WHERE "status" = 'CHECKING';--> statement-breakpoint
-- Metering: le operazioni di ricerca delle ricerche annullate si chiudono come non completate.
UPDATE "operations" SET "outcome" = 'not_completed', "ended_at" = now()
 WHERE "outcome" = 'open' AND "type" IN ('search', 'availability_check')
   AND ("search_id" IN (SELECT "id" FROM "searches" WHERE "status" = 'CANCELLED') OR "check_id" IN (SELECT "id" FROM "availability_checks" WHERE "status" = 'CANCELLED'));--> statement-breakpoint
ALTER TABLE "searches" DROP CONSTRAINT "searches_effective_first_choice_field_id_fields_id_fk";--> statement-breakpoint
ALTER TABLE "player_prefs" DROP COLUMN "ordered_field_ids";--> statement-breakpoint
ALTER TABLE "player_prefs" DROP COLUMN "excluded_field_ids";--> statement-breakpoint
ALTER TABLE "searches" DROP COLUMN "effective_first_choice_field_id";
