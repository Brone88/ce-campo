CREATE TABLE "availability_check_fields" (
	"check_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"ord" smallint NOT NULL,
	"slot_version" integer NOT NULL,
	"dropped_at" timestamp with time zone,
	"dropped_reason" text,
	CONSTRAINT "availability_check_fields_check_id_field_id_pk" PRIMARY KEY("check_id","field_id")
);
--> statement-breakpoint
ALTER TABLE "availability_checks" ALTER COLUMN "field_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "availability_checks" ADD COLUMN "football_type" smallint;--> statement-breakpoint
ALTER TABLE "availability_checks" ADD COLUMN "yes_at" timestamp with time zone;--> statement-breakpoint
UPDATE "availability_checks" ac SET "football_type" = f."football_type" FROM "fields" f WHERE f."id" = ac."field_id";--> statement-breakpoint
ALTER TABLE "availability_checks" ALTER COLUMN "football_type" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "availability_check_fields" ADD CONSTRAINT "availability_check_fields_check_id_availability_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."availability_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_check_fields" ADD CONSTRAINT "availability_check_fields_field_id_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."fields"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "availability_check_fields_field_idx" ON "availability_check_fields" USING btree ("field_id");--> statement-breakpoint
-- Una riga candidata per ogni verifica esistente (il campo di prima).
INSERT INTO "availability_check_fields" ("check_id", "field_id", "ord", "slot_version", "dropped_at", "dropped_reason")
SELECT ac."id", ac."field_id", 1, COALESCE(ac."slot_version", 0), NULL, NULL
FROM "availability_checks" ac WHERE ac."field_id" IS NOT NULL;--> statement-breakpoint
-- Le verifiche in corso erano per campo: annullate (le ricerche in attesa di esse vengono interrotte), gli slot tornano ignoti.
UPDATE "notifications_outbox" SET "status" = 'failed', "last_error" = 'cancelled:migration'
 WHERE "status" = 'pending' AND "kind" IN ('check.request', 'check.fallback_call')
   AND "payload"->>'checkId' IN (SELECT "id"::text FROM "availability_checks" WHERE "status" = 'CHECKING');--> statement-breakpoint
UPDATE "slot_states" SET "state" = 'UNKNOWN', "updated_at" = now(), "version" = "version" + 1
 WHERE "state" = 'CHECKING';--> statement-breakpoint
UPDATE "searches" SET "status" = 'CANCELLED', "updated_at" = now()
 WHERE "status" IN ('SEARCHING', 'OPTIONS_AVAILABLE')
   AND "id" IN (SELECT so."search_id" FROM "search_options" so JOIN "availability_checks" ac ON ac."id" = so."check_id"
                 WHERE so."state" = 'pending' AND ac."status" = 'CHECKING');--> statement-breakpoint
UPDATE "search_options" SET "state" = 'unavailable', "updated_at" = now()
 WHERE "state" IN ('pending', 'available')
   AND "search_id" IN (SELECT "id" FROM "searches" WHERE "status" = 'CANCELLED');--> statement-breakpoint
UPDATE "search_options" SET "check_id" = NULL, "slot_version" = NULL, "updated_at" = now()
 WHERE "check_id" IN (SELECT "id" FROM "availability_checks" WHERE "status" = 'CHECKING');--> statement-breakpoint
UPDATE "availability_checks" SET "status" = 'CANCELLED', "reason" = 'migration_0009' WHERE "status" = 'CHECKING';--> statement-breakpoint
-- Single-flight per (struttura, formato, inizio).
DROP INDEX "availability_checks_single_flight_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "availability_checks_single_flight_uq"
  ON "availability_checks" ("structure_id", "football_type", "start_at")
  WHERE "status" = 'CHECKING';
