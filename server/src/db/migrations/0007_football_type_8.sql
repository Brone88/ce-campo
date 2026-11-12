ALTER TABLE "fields" DROP CONSTRAINT "fields_football_type";--> statement-breakpoint
ALTER TABLE "fields" ADD CONSTRAINT "fields_football_type" CHECK ("fields"."football_type" in (5,7,8,9,11));