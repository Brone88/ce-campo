CREATE TABLE "openai_deletions" (
	"openai_id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Le conversazioni OpenAI ancora da cancellare passano dalla vecchia colonna al nuovo elenco (Trello #160).
INSERT INTO "openai_deletions" ("openai_id") SELECT DISTINCT "openai_conversation_id" FROM "conversations" WHERE "openai_conversation_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" DROP COLUMN "openai_conversation_id";