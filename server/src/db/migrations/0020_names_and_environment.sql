ALTER TABLE "users" ADD COLUMN "first_name" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_name" text;--> statement-breakpoint
-- l'ambiente non è più una preferenza del giocatore: si sceglie a ogni ricerca (checkbox Indoor/Outdoor nel Modulo)
UPDATE "player_prefs" SET "environment" = NULL;
