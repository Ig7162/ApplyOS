CREATE TABLE "ops_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"time" timestamp with time zone DEFAULT now() NOT NULL,
	"check_name" text NOT NULL,
	"action" text NOT NULL,
	"result" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ops_events_time_idx" ON "ops_events" USING btree ("time");