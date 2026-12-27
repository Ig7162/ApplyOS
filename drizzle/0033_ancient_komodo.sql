CREATE TABLE "consent_grants" (
	"application_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"for_attempt" integer NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "auto_return" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "return_urgent_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "ready_pushed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prepared_applications" ADD COLUMN "checkpoint" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "prepared_applications" ADD COLUMN "waiting" jsonb;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "keep_open_seconds" integer;--> statement-breakpoint
ALTER TABLE "consent_grants" ADD CONSTRAINT "consent_grants_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_grants" ADD CONSTRAINT "consent_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_keep_open_range" CHECK ("user_settings"."keep_open_seconds" between 30 and 3600);