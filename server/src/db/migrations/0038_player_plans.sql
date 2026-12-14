ALTER TABLE "structures" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "player_plan" text DEFAULT 'trial' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "player_trial_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "player_trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "player_plan_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_player_plan_valid" CHECK ("users"."player_plan" in ('trial','free','paid'));
--> statement-breakpoint
-- Giocatori esistenti: la prova riparte al rilascio. 14 = PLAYER_TRIAL_DAYS di default (il SQL non legge l'env).
UPDATE "users" SET "player_trial_started_at" = now(), "player_trial_ends_at" = now() + interval '14 days' WHERE "role" = 'player';
--> statement-breakpoint
-- Strutture in prova o in scadenza: la prova riparte al rilascio come per i giocatori. 30 = GESTORE_TRIAL_DAYS di default.
UPDATE "structures" SET "trial_started_at" = now(), "trial_ends_at" = now() + interval '30 days', "service_state" = 'trial' WHERE "service_state" in ('trial','ending') AND "trial_started_at" IS NOT NULL;
