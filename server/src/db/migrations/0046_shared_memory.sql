CREATE TABLE "agent_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"openai_conversation_id" text,
	"last_channel" text,
	"notice_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cleanup_due" boolean DEFAULT false NOT NULL,
	"reset_due" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_memories_user_role_uq" ON "agent_memories" USING btree ("user_id","role");--> statement-breakpoint
-- Backfill (Trello #160): per ogni persona e ruolo tiene la conversazione OpenAI della chat attiva più di recente come memoria unica
-- e porta con sé le pulizie rimandate (`cleanupDue`). Le altre conversazioni restano nella vecchia colonna: le cancella il job di pulizia.
INSERT INTO "agent_memories" ("user_id", "role", "openai_conversation_id", "cleanup_due")
SELECT "user_id", "role",
  (array_agg("openai_conversation_id" ORDER BY "last_activity_at" DESC) FILTER (WHERE "openai_conversation_id" IS NOT NULL))[1],
  coalesce(bool_or("scope" -> 'agent' ->> 'cleanupDue' = 'true'), false)
FROM "conversations"
WHERE "user_id" IS NOT NULL AND "role" IN ('player', 'gestore')
GROUP BY "user_id", "role"
HAVING bool_or("openai_conversation_id" IS NOT NULL) OR coalesce(bool_or("scope" -> 'agent' ->> 'cleanupDue' = 'true'), false);--> statement-breakpoint
UPDATE "conversations" c SET "openai_conversation_id" = NULL FROM "agent_memories" m WHERE c."openai_conversation_id" = m."openai_conversation_id";--> statement-breakpoint
UPDATE "conversations" SET "scope" = jsonb_set("scope", '{agent}', ("scope" -> 'agent') - 'cleanupDue') WHERE "scope" -> 'agent' ->> 'cleanupDue' = 'true';
