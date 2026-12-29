ALTER TABLE "run_reports" ADD COLUMN "seen" jsonb;--> statement-breakpoint
ALTER TABLE "run_reports" ADD COLUMN "seen_at" timestamp with time zone;