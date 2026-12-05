ALTER TABLE "change_requests" ADD COLUMN IF NOT EXISTS "on_decline" text DEFAULT 'keep' NOT NULL;
