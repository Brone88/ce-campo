CREATE TABLE "admin_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_settings_singleton" CHECK ("admin_settings"."id" = 1)
);
--> statement-breakpoint
INSERT INTO "admin_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
