ALTER TABLE "bookings" ADD COLUMN "session_cleaned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "searches" ADD COLUMN "session_cleaned_at" timestamp with time zone;--> statement-breakpoint
-- Backfill: ciò che è già iniziato non va ripulito al primo sweep dopo il deploy (cancellerebbe ogni chat).
UPDATE "bookings" SET "session_cleaned_at" = now() WHERE "start_at" <= now();--> statement-breakpoint
UPDATE "searches" SET "session_cleaned_at" = now() WHERE "start_at" <= now();
