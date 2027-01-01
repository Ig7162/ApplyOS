ALTER TABLE "applications" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_note_length" CHECK ("applications"."note" is null or length("applications"."note") <= 2000);--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_tags_count" CHECK (cardinality("applications"."tags") <= 8);