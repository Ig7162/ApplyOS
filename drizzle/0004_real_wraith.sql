CREATE TYPE "public"."job_match_status" AS ENUM('NEW', 'SAVED', 'DISMISSED', 'QUEUED');--> statement-breakpoint
CREATE TYPE "public"."job_source_ats" AS ENUM('GREENHOUSE', 'LEVER', 'ASHBY', 'WORKDAY');--> statement-breakpoint
CREATE TABLE "job_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"posting_id" uuid NOT NULL,
	"score" integer NOT NULL,
	"status" "job_match_status" DEFAULT 'NEW' NOT NULL,
	"application_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_matches_score_range" CHECK ("job_matches"."score" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "job_postings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"country" text,
	"remote" boolean,
	"url" text NOT NULL,
	"url_normalized" text NOT NULL,
	"min_years" integer,
	"posted_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"criteria" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ats" "job_source_ats" NOT NULL,
	"slug" text NOT NULL,
	"label" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error_code" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"open_job_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_sources_failures_nonneg" CHECK ("job_sources"."consecutive_failures" >= 0)
);
--> statement-breakpoint
ALTER TABLE "job_matches" ADD CONSTRAINT "job_matches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_matches" ADD CONSTRAINT "job_matches_posting_id_job_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."job_postings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_matches" ADD CONSTRAINT "job_matches_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_source_id_job_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."job_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_searches" ADD CONSTRAINT "job_searches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_matches_user_posting_uq" ON "job_matches" USING btree ("user_id","posting_id");--> statement-breakpoint
CREATE INDEX "job_matches_user_status_score_idx" ON "job_matches" USING btree ("user_id","status","score" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "job_postings_source_external_uq" ON "job_postings" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "job_postings_open_idx" ON "job_postings" USING btree ("closed_at","last_seen_at");--> statement-breakpoint
CREATE INDEX "job_postings_source_idx" ON "job_postings" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_searches_user_uq" ON "job_searches" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_sources_ats_slug_uq" ON "job_sources" USING btree ("ats","slug");--> statement-breakpoint
CREATE INDEX "job_sources_enabled_synced_idx" ON "job_sources" USING btree ("enabled","last_synced_at");