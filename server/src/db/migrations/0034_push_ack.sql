ALTER TABLE "push_subscriptions" ADD COLUMN "last_alert_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "last_ack_at" timestamp with time zone;