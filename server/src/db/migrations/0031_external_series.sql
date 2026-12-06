ALTER TABLE "external_events" ADD COLUMN IF NOT EXISTS "series_id" uuid;
CREATE INDEX IF NOT EXISTS "external_events_series_idx" ON "external_events" USING btree ("series_id","start_at");
