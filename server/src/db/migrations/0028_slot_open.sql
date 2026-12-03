ALTER TABLE "change_requests" ADD COLUMN IF NOT EXISTS "old_slot_outcome" text;--> statement-breakpoint
ALTER TABLE "change_requests" ADD COLUMN IF NOT EXISTS "old_slot_note" text;--> statement-breakpoint
LOCK TABLE "slot_states", "delegations", "delegation_slots" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
DROP TABLE IF EXISTS "_m0028_all";--> statement-breakpoint
DROP TABLE IF EXISTS "_m0028_open";--> statement-breakpoint
CREATE TEMP TABLE "_m0028_all" ON COMMIT DROP AS
  SELECT "id" FROM "slot_states" WHERE "state" = 'DELEGATED_FREE';--> statement-breakpoint
CREATE TEMP TABLE "_m0028_open" ON COMMIT DROP AS
  SELECT ss."id"
  FROM "slot_states" ss
  JOIN "fields" f ON f."id" = ss."field_id"
  JOIN "structures" st ON st."id" = f."structure_id"
  CROSS JOIN LATERAL (SELECT
      (((ss."start_at" AT TIME ZONE st."timezone")::date + st."opening_time"::time) AT TIME ZONE st."timezone") AS open_at,
      (((ss."start_at" AT TIME ZONE st."timezone")::date + st."closing_time"::time) AT TIME ZONE st."timezone") AS close_at) g
  WHERE ss."state" = 'DELEGATED_FREE'
    AND ss."start_at" > now()
    AND ss."end_at" - ss."start_at" = interval '90 minutes'
    AND ss."start_at" >= g.open_at
    AND ss."end_at" <= g.close_at
    AND (extract(epoch FROM (ss."start_at" - g.open_at))::bigint % 5400) = 0
    AND EXISTS (SELECT 1 FROM "delegation_slots" ds JOIN "delegations" d ON d."id" = ds."delegation_id"
                WHERE d."status" = 'active' AND ds."status" = 'included'
                  AND ds."field_id" = ss."field_id" AND ds."start_at" = ss."start_at" AND ds."end_at" = ss."end_at")
    AND NOT EXISTS (SELECT 1 FROM "external_events" e
                    WHERE e."field_id" = ss."field_id" AND e."released_at" IS NULL AND coalesce(e."source", '') <> 'move_hold'
                      AND e."start_at" < ss."end_at" AND e."end_at" > ss."start_at");--> statement-breakpoint
INSERT INTO "events_audit" ("type", "entity_type", "actor_role", "payload")
  SELECT 'migration.slot_open', 'migration', 'system',
         jsonb_build_object('delegatedRows', (SELECT count(*) FROM "_m0028_all"),
                            'opened', (SELECT count(*) FROM "_m0028_open"),
                            'discarded', (SELECT count(*) FROM "_m0028_all") - (SELECT count(*) FROM "_m0028_open"),
                            'delegationsRevoked', (SELECT count(*) FROM "delegations" WHERE "status" = 'active'))
  WHERE EXISTS (SELECT 1 FROM "_m0028_all") OR EXISTS (SELECT 1 FROM "delegations" WHERE "status" = 'active');--> statement-breakpoint
UPDATE "slot_states" SET "state" = 'VERIFIED_FREE', "version" = "version" + 1, "updated_at" = now()
  WHERE "id" IN (SELECT "id" FROM "_m0028_open");--> statement-breakpoint
UPDATE "slot_states" SET "state" = 'UNKNOWN', "source" = 'migration_0028', "version" = "version" + 1, "updated_at" = now()
  WHERE "state" = 'DELEGATED_FREE';--> statement-breakpoint
UPDATE "delegations" SET "status" = 'revoked', "revoked_at" = now() WHERE "status" = 'active';
