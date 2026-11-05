ALTER TABLE "availability_checks" ADD COLUMN "slot_version" integer;--> statement-breakpoint
ALTER TABLE "search_options" ADD COLUMN "declined_at" timestamp with time zone;