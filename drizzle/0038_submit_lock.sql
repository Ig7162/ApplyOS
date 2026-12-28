CREATE TABLE "submit_presses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"kind" text NOT NULL,
	"session_id" uuid,
	"signed_in_at" timestamp with time zone,
	"device" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submit_presses_kind" CHECK ("submit_presses"."kind" in ('SUBMIT', 'CONTROL'))
);
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "submit_lock" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "submit_presses" ADD CONSTRAINT "submit_presses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submit_presses" ADD CONSTRAINT "submit_presses_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "submit_presses_app_idx" ON "submit_presses" USING btree ("application_id","created_at");