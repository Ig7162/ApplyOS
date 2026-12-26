CREATE TYPE "public"."contact_relationship" AS ENUM('coworker', 'classmate', 'alumni', 'friend', 'recruiter', 'other');--> statement-breakpoint
CREATE TYPE "public"."contact_source" AS ENUM('csv', 'manual');--> statement-breakpoint
CREATE TYPE "public"."referral_status" AS ENUM('DRAFT', 'SENT_BY_USER', 'REPLIED', 'REFERRED');--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"company" text NOT NULL,
	"company_key" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"profile_url" text,
	"email" text,
	"relationship" "contact_relationship" DEFAULT 'other' NOT NULL,
	"uncw_alum" boolean DEFAULT false NOT NULL,
	"source" "contact_source" NOT NULL,
	"connected_on" date,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contacts_profile_url_linkedin" CHECK ("contacts"."profile_url" is null or "contacts"."profile_url" like 'https://www.linkedin.com/in/%')
);
--> statement-breakpoint
CREATE TABLE "referral_asks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"company" text NOT NULL,
	"role" text NOT NULL,
	"channel" "outreach_channel" NOT NULL,
	"subject" text,
	"message" text NOT NULL,
	"source" text DEFAULT 'template' NOT NULL,
	"status" "referral_status" DEFAULT 'DRAFT' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_asks" ADD CONSTRAINT "referral_asks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_asks" ADD CONSTRAINT "referral_asks_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_user_profile_url_uq" ON "contacts" USING btree ("user_id","profile_url") WHERE "contacts"."profile_url" is not null;--> statement-breakpoint
CREATE INDEX "contacts_user_company_idx" ON "contacts" USING btree ("user_id","company_key");--> statement-breakpoint
CREATE UNIQUE INDEX "referral_asks_contact_job_uq" ON "referral_asks" USING btree ("contact_id","company","role","channel");--> statement-breakpoint
CREATE INDEX "referral_asks_user_idx" ON "referral_asks" USING btree ("user_id");