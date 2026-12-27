CREATE TYPE "public"."cover_letter_status" AS ENUM('DRAFT', 'APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TABLE "cover_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"status" "cover_letter_status" DEFAULT 'DRAFT' NOT NULL,
	"content" jsonb,
	"lint" jsonb,
	"auto_approved" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"generation" text,
	"form_state" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cover_letters_approved_has_content" CHECK ("cover_letters"."status" <> 'APPROVED' or "cover_letters"."content" is not null)
);
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "cover_letter_mode" text DEFAULT 'when_required' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "cover_letter_auto_use" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "cover_letter_include_links" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "cover_letter_include_contact" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cover_letters" ADD CONSTRAINT "cover_letters_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cover_letters" ADD CONSTRAINT "cover_letters_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cover_letters_application_uq" ON "cover_letters" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "cover_letters_user_idx" ON "cover_letters" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_cover_letter_mode" CHECK ("user_settings"."cover_letter_mode" in ('off', 'when_required', 'always_when_offered'));