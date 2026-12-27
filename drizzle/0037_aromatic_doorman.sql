CREATE TABLE "site_outcomes" (
	"application_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"family" text NOT NULL,
	"board" text NOT NULL,
	"outcome" text NOT NULL,
	"code" text NOT NULL,
	"generation" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_outcomes_application_id_attempt_pk" PRIMARY KEY("application_id","attempt"),
	CONSTRAINT "site_outcomes_outcome" CHECK ("site_outcomes"."outcome" in ('FINISHED', 'USER_ONLY', 'COULD_NOT', 'BLOCKED'))
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "run_anyway" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "form_xrays" ADD COLUMN "generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "site_outcomes" ADD CONSTRAINT "site_outcomes_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_outcomes" ADD CONSTRAINT "site_outcomes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_outcomes_user_idx" ON "site_outcomes" USING btree ("user_id");