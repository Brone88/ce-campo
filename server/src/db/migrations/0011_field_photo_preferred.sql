ALTER TABLE "fields" ADD COLUMN "photo_key" text;--> statement-breakpoint
ALTER TABLE "fields" ADD COLUMN "preferred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "fields_preferred_uq" ON "fields" USING btree ("structure_id","football_type") WHERE "fields"."preferred";