CREATE TABLE "overnight_runs" (
	"user_id" uuid NOT NULL,
	"night" text NOT NULL,
	"released" integer DEFAULT 0 NOT NULL,
	"filled" integer DEFAULT 0 NOT NULL,
	"submitted" integer DEFAULT 0 NOT NULL,
	"needs_you" integer DEFAULT 0 NOT NULL,
	"prepared" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"summarized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overnight_runs_user_id_night_pk" PRIMARY KEY("user_id","night")
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "overnight_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "overnight_night" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_start_minute" integer DEFAULT 1380 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_end_minute" integer DEFAULT 420 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_time_zone" text DEFAULT 'America/New_York' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_max_per_night" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_source" text DEFAULT 'queued' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_fit_threshold" integer DEFAULT 80 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "overnight_parallel" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "overnight_runs" ADD CONSTRAINT "overnight_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_overnight_window" CHECK ("user_settings"."overnight_start_minute" between 0 and 1439 and "user_settings"."overnight_end_minute" between 0 and 1439 and "user_settings"."overnight_start_minute" <> "user_settings"."overnight_end_minute");--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_overnight_max_range" CHECK ("user_settings"."overnight_max_per_night" between 1 and 50);--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_overnight_source" CHECK ("user_settings"."overnight_source" in ('queued', 'queued_and_matches'));--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_overnight_fit_range" CHECK ("user_settings"."overnight_fit_threshold" between 0 and 100);--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_overnight_parallel_range" CHECK ("user_settings"."overnight_parallel" between 1 and 20);