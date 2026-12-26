CREATE TABLE "prepared_applications" (
	"application_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"answers" jsonb,
	"needs" jsonb NOT NULL,
	"notes" jsonb NOT NULL,
	"reason" "human_action_reason" NOT NULL,
	"human_touched" boolean NOT NULL,
	"auto_eligible" boolean NOT NULL,
	"tailored_resume_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "posting_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "kind" text DEFAULT 'job' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "park_after_minutes" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "prepared_applications" ADD CONSTRAINT "prepared_applications_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prepared_applications" ADD CONSTRAINT "prepared_applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prepared_applications" ADD CONSTRAINT "prepared_applications_tailored_resume_id_tailored_resumes_id_fk" FOREIGN KEY ("tailored_resume_id") REFERENCES "public"."tailored_resumes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prepared_applications_user_idx" ON "prepared_applications" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "prepared_applications_created_idx" ON "prepared_applications" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_park_after_range" CHECK ("user_settings"."park_after_minutes" between 2 and 60);