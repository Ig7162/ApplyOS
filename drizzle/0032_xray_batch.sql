CREATE TABLE "batch_canaries" (
	"user_id" uuid NOT NULL,
	"family" text NOT NULL,
	"state" text NOT NULL,
	"application_id" uuid,
	"held_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "batch_canaries_user_id_family_pk" PRIMARY KEY("user_id","family"),
	CONSTRAINT "batch_canaries_state" CHECK ("batch_canaries"."state" in ('TESTING', 'PASSED', 'HELD', 'OPEN'))
);
--> statement-breakpoint
CREATE TABLE "form_xrays" (
	"application_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"state" text DEFAULT 'QUEUED' NOT NULL,
	"code" text,
	"coverage" text,
	"ai_on" boolean DEFAULT false NOT NULL,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"wait_until" timestamp with time zone,
	"released_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "form_xrays_state" CHECK ("form_xrays"."state" in ('QUEUED', 'LOOKING', 'DONE', 'FAILED')),
	CONSTRAINT "form_xrays_coverage" CHECK ("form_xrays"."coverage" is null or "form_xrays"."coverage" in ('complete', 'first_page', 'remembered', 'not_readable'))
);
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "xray_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "xray_wait_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "batch_canaries" ADD CONSTRAINT "batch_canaries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_xrays" ADD CONSTRAINT "form_xrays_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_xrays" ADD CONSTRAINT "form_xrays_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "form_xrays_user_idx" ON "form_xrays" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_xray_wait_range" CHECK ("user_settings"."xray_wait_minutes" between 0 and 240);