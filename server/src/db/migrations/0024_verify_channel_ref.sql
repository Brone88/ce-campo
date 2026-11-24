ALTER TABLE "provider_cost_records" ADD COLUMN "channel_ref" text;--> statement-breakpoint
CREATE INDEX "provider_cost_records_channel_idx" ON "provider_cost_records" USING btree ("channel_ref");