ALTER TABLE "prepared_applications" ADD COLUMN "discarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prepared_applications" ADD COLUMN "discarded_reason" text;