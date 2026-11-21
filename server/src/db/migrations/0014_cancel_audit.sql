ALTER TABLE "bookings" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "cancelled_by" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "conflicts" ADD COLUMN "reason_code" text;--> statement-breakpoint
ALTER TABLE "conflicts" ADD COLUMN "details" text;--> statement-breakpoint
-- Backfill: motivo strutturato dalla stringa «<codice>: <testo>» (solo la prima occorrenza di «: »).
UPDATE "conflicts" SET
  "reason_code" = split_part("reason", ': ', 1),
  "details" = CASE WHEN position(': ' in "reason") > 0 THEN NULLIF(substring("reason" from position(': ' in "reason") + 2), '') ELSE NULL END
WHERE "reason" IS NOT NULL;
--> statement-breakpoint
-- Backfill dell'audit di annullamento: storicamente chiusura automatica/giocatore non distinguibili, quindi «system»; le sostituzioni sono sempre del giocatore.
UPDATE "bookings" b SET "cancelled_at" = b."updated_at", "cancelled_by" = 'system', "cancel_reason" = 'conflict'
WHERE b."status" = 'CANCELLED' AND EXISTS (SELECT 1 FROM "conflicts" c WHERE c."booking_id" = b."id" AND c."status" = 'declined');
--> statement-breakpoint
UPDATE "bookings" b SET "cancelled_at" = b."updated_at", "cancelled_by" = 'player', "cancel_reason" = 'replaced'
WHERE b."status" = 'CANCELLED' AND b."cancel_reason" IS NULL AND EXISTS (SELECT 1 FROM "conflicts" c WHERE c."booking_id" = b."id" AND c."status" = 'replaced');
--> statement-breakpoint
UPDATE "bookings" SET "cancelled_at" = "updated_at", "cancelled_by" = 'system' WHERE "status" = 'CANCELLED' AND "cancelled_at" IS NULL;
