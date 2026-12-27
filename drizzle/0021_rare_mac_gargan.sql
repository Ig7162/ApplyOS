ALTER TYPE "public"."job_source_ats" ADD VALUE 'SIMPLIFY';--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "company" text;--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "simplify_listed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "job_postings_url_idx" ON "job_postings" USING btree ("url_normalized");