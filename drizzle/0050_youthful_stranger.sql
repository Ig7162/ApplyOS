ALTER TYPE "public"."job_source_ats" ADD VALUE 'GITHUB';--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "github_lists" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "github_listed_at" timestamp with time zone;