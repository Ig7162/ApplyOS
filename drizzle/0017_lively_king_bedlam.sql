CREATE TABLE "startup_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"website_host" text,
	"batch" text,
	"stage" text,
	"team_size" integer,
	"industries" jsonb NOT NULL,
	"priority" integer NOT NULL,
	"launched_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"listed_at" timestamp with time zone NOT NULL,
	"board_ats" "job_source_ats",
	"board_token" text,
	"source_id" uuid,
	"last_tried_at" timestamp with time zone,
	"outcome" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_sources" ADD COLUMN "startup" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "auto_watch_startups" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "startup_companies" ADD CONSTRAINT "startup_companies_source_id_job_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."job_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "startup_companies_source_slug_uq" ON "startup_companies" USING btree ("source","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "startup_companies_job_source_uq" ON "startup_companies" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "startup_companies_due_idx" ON "startup_companies" USING btree ("active","next_try_at","priority");