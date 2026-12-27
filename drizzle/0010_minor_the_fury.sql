CREATE TYPE "public"."watch_added_via" AS ENUM('manual', 'seed', 'discovered');--> statement-breakpoint
CREATE TABLE "job_watch_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"ats" "job_source_ats" NOT NULL,
	"token" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"added_via" "watch_added_via" DEFAULT 'manual' NOT NULL,
	"suggested" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"posting_id" uuid NOT NULL,
	"title" text NOT NULL,
	"company" text NOT NULL,
	"url" text NOT NULL,
	"score" integer NOT NULL,
	"read_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_matches" ADD COLUMN "fit_score" integer;--> statement-breakpoint
ALTER TABLE "job_matches" ADD COLUMN "seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_matches" ADD COLUMN "auto_queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "ats_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_sources" ADD COLUMN "feed_etag" text;--> statement-breakpoint
ALTER TABLE "job_sources" ADD COLUMN "feed_last_modified" text;--> statement-breakpoint
ALTER TABLE "job_sources" ADD COLUMN "feed_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_sources" ADD COLUMN "feed_backoff_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_sources" ADD COLUMN "feed_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "feed_email_alerts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "auto_queue" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "feed_digest_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "watchlist_seeded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_watch_companies" ADD CONSTRAINT "job_watch_companies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_posting_id_job_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."job_postings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_watch_companies_user_ats_token_uq" ON "job_watch_companies" USING btree ("user_id","ats","token");--> statement-breakpoint
CREATE INDEX "job_watch_companies_ats_token_idx" ON "job_watch_companies" USING btree ("ats","token");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_user_posting_uq" ON "notifications" USING btree ("user_id","posting_id");--> statement-breakpoint
CREATE INDEX "notifications_user_read_idx" ON "notifications" USING btree ("user_id","read_at","created_at" DESC NULLS LAST);