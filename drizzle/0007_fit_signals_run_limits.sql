CREATE TABLE "run_usage" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "run_usage_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "run_usage_used_nonneg" CHECK ("run_usage"."used" >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"daily_run_cap" integer DEFAULT 25 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_settings_daily_run_cap_range" CHECK ("user_settings"."daily_run_cap" between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "signals" jsonb;--> statement-breakpoint
ALTER TABLE "run_usage" ADD CONSTRAINT "run_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;