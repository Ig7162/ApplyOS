ALTER TABLE "user_settings" ADD COLUMN "today_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "today_since_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "checklist_done_at" timestamp with time zone;