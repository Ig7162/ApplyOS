CREATE TYPE "public"."application_status" AS ENUM('QUEUED', 'RUNNING', 'AWAITING_HUMAN', 'SUBMITTED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."human_action_reason" AS ENUM('CAPTCHA', 'LOGIN_REQUIRED', 'FINAL_REVIEW', 'UNKNOWN_FIELD');--> statement-breakpoint
CREATE TYPE "public"."outreach_channel" AS ENUM('EMAIL', 'LINKEDIN');--> statement-breakpoint
CREATE TYPE "public"."outreach_status" AS ENUM('DRAFT', 'APPROVED', 'SENT', 'REJECTED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."status_actor" AS ENUM('SYSTEM', 'WORKER', 'USER');--> statement-breakpoint
CREATE TABLE "application_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"from_status" "application_status",
	"to_status" "application_status" NOT NULL,
	"actor" "status_actor" NOT NULL,
	"message" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"candidate_profile_id" uuid NOT NULL,
	"job_url" text NOT NULL,
	"job_url_normalized" text NOT NULL,
	"company" text NOT NULL,
	"role" text NOT NULL,
	"location" text,
	"ats_provider" text,
	"tailored_resume_url" text,
	"status" "application_status" DEFAULT 'QUEUED' NOT NULL,
	"human_action_reason" "human_action_reason",
	"bullmq_job_id" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"container_id" text,
	"runner_host" text,
	"vnc_ws_port" integer,
	"vnc_token_hash" text,
	"vnc_token_expires_at" timestamp with time zone,
	"failure_code" text,
	"failure_reason" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"awaiting_human_since" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_vnc_port_range" CHECK ("applications"."vnc_ws_port" is null or "applications"."vnc_ws_port" between 1024 and 65535),
	CONSTRAINT "applications_submitted_requires_ts" CHECK ("applications"."status" <> 'SUBMITTED' or "applications"."submitted_at" is not null),
	CONSTRAINT "applications_failed_requires_reason" CHECK ("applications"."status" <> 'FAILED' or "applications"."failure_reason" is not null),
	CONSTRAINT "applications_awaiting_requires_reason" CHECK ("applications"."status" <> 'AWAITING_HUMAN' or "applications"."human_action_reason" is not null),
	CONSTRAINT "applications_vnc_only_while_live" CHECK ("applications"."status" in ('RUNNING','AWAITING_HUMAN') or ("applications"."vnc_ws_port" is null and "applications"."vnc_token_hash" is null))
);
--> statement-breakpoint
CREATE TABLE "candidate_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" text DEFAULT 'Default' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"resume_data" jsonb NOT NULL,
	"eeo_defaults" jsonb DEFAULT '{"gender":"DECLINE","raceEthnicity":"DECLINE","hispanicLatino":"DECLINE","veteranStatus":"DECLINE","disabilityStatus":"DECLINE","consentedAt":null}'::jsonb NOT NULL,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"base_resume_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outreach_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid,
	"recruiter_name" text NOT NULL,
	"recruiter_email" text,
	"recruiter_linkedin_url" text,
	"channel" "outreach_channel" NOT NULL,
	"subject" text,
	"generated_message" text NOT NULL,
	"edited_message" text,
	"status" "outreach_status" DEFAULT 'DRAFT' NOT NULL,
	"approved_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"failure_reason" text,
	"model" text,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outreach_drafts_has_contact" CHECK ("outreach_drafts"."recruiter_email" is not null or "outreach_drafts"."recruiter_linkedin_url" is not null),
	CONSTRAINT "outreach_drafts_channel_matches_contact" CHECK (("outreach_drafts"."channel" <> 'EMAIL' or "outreach_drafts"."recruiter_email" is not null) and ("outreach_drafts"."channel" <> 'LINKEDIN' or "outreach_drafts"."recruiter_linkedin_url" is not null)),
	CONSTRAINT "outreach_drafts_approval_gate" CHECK ("outreach_drafts"."status" not in ('APPROVED','SENT') or "outreach_drafts"."approved_at" is not null),
	CONSTRAINT "outreach_drafts_sent_requires_ts" CHECK ("outreach_drafts"."status" <> 'SENT' or "outreach_drafts"."sent_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"image_url" text,
	"email_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_candidate_profile_id_candidate_profiles_id_fk" FOREIGN KEY ("candidate_profile_id") REFERENCES "public"."candidate_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_events_app_created_idx" ON "application_events" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_user_job_uq" ON "applications" USING btree ("user_id","job_url_normalized");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_bullmq_job_uq" ON "applications" USING btree ("bullmq_job_id") WHERE "applications"."bullmq_job_id" is not null;--> statement-breakpoint
CREATE INDEX "applications_user_status_idx" ON "applications" USING btree ("user_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "applications_status_idx" ON "applications" USING btree ("status");--> statement-breakpoint
CREATE INDEX "applications_profile_idx" ON "applications" USING btree ("candidate_profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_active_vnc_port_uq" ON "applications" USING btree ("runner_host","vnc_ws_port") WHERE "applications"."vnc_ws_port" is not null and "applications"."status" in ('RUNNING','AWAITING_HUMAN');--> statement-breakpoint
CREATE INDEX "candidate_profiles_user_idx" ON "candidate_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_profiles_one_default_per_user_uq" ON "candidate_profiles" USING btree ("user_id") WHERE "candidate_profiles"."is_default";--> statement-breakpoint
CREATE INDEX "outreach_drafts_user_status_idx" ON "outreach_drafts" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "outreach_drafts_application_idx" ON "outreach_drafts" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_uq" ON "users" USING btree (lower("email"));