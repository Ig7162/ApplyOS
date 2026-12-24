ALTER TABLE "job_matches" ADD COLUMN "first_hour_queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "first_hour_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "first_hour_min_fit" integer DEFAULT 85 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "first_hour_max_per_day" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_first_hour_fit_range" CHECK ("user_settings"."first_hour_min_fit" between 60 and 100);--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_first_hour_max_range" CHECK ("user_settings"."first_hour_max_per_day" between 1 and 20);