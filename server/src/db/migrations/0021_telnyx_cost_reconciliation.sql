CREATE TABLE "provider_cost_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"telnyx_session_id" text,
	"call_control_id" text,
	"direction" text,
	"billing_type" text,
	"currency" text NOT NULL,
	"native_micros" bigint NOT NULL,
	"rate_micros" bigint,
	"billed_sec" integer,
	"occurred_at" timestamp with time zone NOT NULL,
	"usage_event_id" uuid,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "actual_cost_micros" bigint;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "actual_native_micros" bigint;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "actual_currency" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "actual_source" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "reconciled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "provider_session_ref" text;--> statement-breakpoint
ALTER TABLE "provider_cost_records" ADD CONSTRAINT "provider_cost_records_usage_event_id_usage_events_id_fk" FOREIGN KEY ("usage_event_id") REFERENCES "public"."usage_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_cost_records_uq" ON "provider_cost_records" USING btree ("record_type","record_id");--> statement-breakpoint
CREATE INDEX "provider_cost_records_session_idx" ON "provider_cost_records" USING btree ("telnyx_session_id");--> statement-breakpoint
CREATE INDEX "provider_cost_records_occurred_idx" ON "provider_cost_records" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "provider_cost_records_event_idx" ON "provider_cost_records" USING btree ("usage_event_id");--> statement-breakpoint
CREATE INDEX "usage_events_session_ref_idx" ON "usage_events" USING btree ("provider_session_ref");