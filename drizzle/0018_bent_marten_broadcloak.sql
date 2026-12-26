CREATE TABLE "run_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"seq" integer NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"label" text,
	"counts" jsonb,
	"acted" boolean,
	"snapshot_key" text,
	CONSTRAINT "run_steps_kind_valid" CHECK ("run_steps"."kind" in ('OPENED','PAGE','FIELD_FILLED','AI_ANSWERED','RESUME_UPLOADED','WAITING_FOR_YOU','RESUMED','SUBMITTED','PARKED','FAILED'))
);
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "manual_seconds_per_field" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "manual_overhead_seconds" integer DEFAULT 180 NOT NULL;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_steps_app_attempt_seq_uq" ON "run_steps" USING btree ("application_id","attempt","seq");--> statement-breakpoint
CREATE INDEX "run_steps_user_app_idx" ON "run_steps" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE INDEX "run_steps_at_idx" ON "run_steps" USING btree ("at");--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_manual_field_range" CHECK ("user_settings"."manual_seconds_per_field" between 1 and 600);--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_manual_overhead_range" CHECK ("user_settings"."manual_overhead_seconds" between 0 and 3600);