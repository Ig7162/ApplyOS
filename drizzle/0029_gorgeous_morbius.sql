CREATE TABLE "failure_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"ats" text NOT NULL,
	"host" text NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"outcome" text NOT NULL,
	"structure" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "failure_snapshots" ADD CONSTRAINT "failure_snapshots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "failure_snapshots_created_idx" ON "failure_snapshots" USING btree ("created_at");