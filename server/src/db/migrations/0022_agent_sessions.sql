CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"conversation_id" uuid,
	"user_id" uuid,
	"actor_role" text,
	"channel" text NOT NULL,
	"structure_id" uuid,
	"data_mode" text DEFAULT 'demo' NOT NULL,
	"call_control_id" text,
	"telnyx_session_id" text,
	"direction" text,
	"talk_seconds" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"messages_in" integer,
	"messages_out" integer,
	"blocked_at" timestamp with time zone,
	"block_reason" text,
	"pertinence" text DEFAULT 'pending' NOT NULL,
	"classified_through" timestamp with time zone,
	"explanation" text,
	"explanation_source" text,
	"explanation_at" timestamp with time zone,
	CONSTRAINT "agent_sessions_call_control_id_unique" UNIQUE("call_control_id")
);
--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_structure_id_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."structures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_sessions_open_conversation_uq" ON "agent_sessions" USING btree ("conversation_id") WHERE "agent_sessions"."ended_at" is null and "agent_sessions"."conversation_id" is not null;--> statement-breakpoint
CREATE INDEX "agent_sessions_started_idx" ON "agent_sessions" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "agent_sessions_user_idx" ON "agent_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agent_sessions_open_idx" ON "agent_sessions" USING btree ("last_activity_at") WHERE "agent_sessions"."ended_at" is null;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_session_id_agent_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."agent_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_events_session_idx" ON "usage_events" USING btree ("session_id");