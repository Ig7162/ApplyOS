CREATE TABLE "skill_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"skill" text NOT NULL,
	"status" text DEFAULT 'PLANNED' NOT NULL,
	"plan" jsonb NOT NULL,
	"repo_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_plans_status_valid" CHECK ("skill_plans"."status" in ('PLANNED','IN_PROGRESS','DONE','DROPPED')),
	CONSTRAINT "skill_plans_repo_github" CHECK ("skill_plans"."repo_url" is null or "skill_plans"."repo_url" like 'https://github.com/%')
);
--> statement-breakpoint
ALTER TABLE "skill_plans" ADD CONSTRAINT "skill_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_plans_user_skill_uq" ON "skill_plans" USING btree ("user_id","skill");