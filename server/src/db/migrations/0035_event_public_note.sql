ALTER TABLE "external_events" ADD COLUMN "public_note" text;--> statement-breakpoint
-- Trello #125: le manutenzioni gia' registrate (risposta «no», occupazione attiva e futura) diventano il motivo «Altro» che chi cerca legge; i codici del motivo non sono una nota
UPDATE "external_events" SET "public_note" = CASE WHEN "note" = 'maintenance' THEN 'Manutenzione' ELSE "note" END WHERE "source" = 'check_no' AND "kind" = 'busy' AND "released_at" IS NULL AND "end_at" > now() AND "note" IS NOT NULL AND btrim("note") <> '' AND "note" NOT IN ('external', 'closure', 'other');
