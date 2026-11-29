CREATE TABLE "player_structure_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"ordered_structure_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"excluded_structure_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "player_structure_profiles" ADD CONSTRAINT "player_structure_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "player_structure_profiles_user_idx" ON "player_structure_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "player_structure_profiles_name_uq" ON "player_structure_profiles" USING btree ("user_id",lower("name"));