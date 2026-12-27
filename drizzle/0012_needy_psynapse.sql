CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"auto" boolean DEFAULT true NOT NULL,
	"submitted_at" timestamp with time zone,
	"before_key" text,
	"after_key" text,
	"gate_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "auto_submit_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "auto_submit_daily_cap" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "auto_submit_allow_ai_essays" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "auto_submit_blocked_companies" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_app_auto_uq" ON "submissions" USING btree ("application_id") WHERE "submissions"."auto";--> statement-breakpoint
CREATE INDEX "submissions_user_app_idx" ON "submissions" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE INDEX "submissions_created_idx" ON "submissions" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_auto_submit_cap_range" CHECK ("user_settings"."auto_submit_daily_cap" between 1 and 50);--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_auto_submit_blocked_max" CHECK (cardinality("user_settings"."auto_submit_blocked_companies") <= 100);