ALTER TYPE "public"."job_source_ats" ADD VALUE 'THEIRSTACK';--> statement-breakpoint
CREATE TABLE "theirstack_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"monthly_cap" integer DEFAULT 200 NOT NULL,
	"cursors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recent_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"backoff_until" timestamp with time zone,
	"error_code" text,
	"last_success_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "theirstack_state_one_row" CHECK ("theirstack_state"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "theirstack_usage" (
	"month" text PRIMARY KEY NOT NULL,
	"credits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "theirstack_usage_nonneg" CHECK ("theirstack_usage"."credits" >= 0)
);
--> statement-breakpoint
ALTER TABLE "job_postings" ADD COLUMN "theirstack_listed_at" timestamp with time zone;