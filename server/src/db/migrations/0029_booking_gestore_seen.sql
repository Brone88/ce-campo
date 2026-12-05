ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "gestore_seen_at" timestamp with time zone;--> statement-breakpoint
UPDATE "bookings" SET "gestore_seen_at" = now() WHERE "gestore_seen_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bookings_gestore_unseen_idx" ON "bookings" USING btree ("structure_id") WHERE "bookings"."gestore_seen_at" IS NULL AND "bookings"."origin" = 'cecampo';
