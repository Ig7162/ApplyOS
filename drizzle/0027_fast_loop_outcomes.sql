CREATE TABLE "application_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"note" text,
	"offer_deadline" date,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_outcomes_stage" CHECK ("application_outcomes"."stage" in ('REPLIED','INTERVIEW','OFFER','REJECTED','WITHDRAWN')),
	CONSTRAINT "application_outcomes_note_length" CHECK ("application_outcomes"."note" is null or length("application_outcomes"."note") <= 200),
	CONSTRAINT "application_outcomes_deadline_offer_only" CHECK ("application_outcomes"."offer_deadline" is null or "application_outcomes"."stage" = 'OFFER')
);
--> statement-breakpoint
ALTER TABLE "application_outcomes" ADD CONSTRAINT "application_outcomes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_outcomes" ADD CONSTRAINT "application_outcomes_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_outcomes_app_stage_uq" ON "application_outcomes" USING btree ("application_id","stage");--> statement-breakpoint
CREATE INDEX "application_outcomes_user_idx" ON "application_outcomes" USING btree ("user_id");