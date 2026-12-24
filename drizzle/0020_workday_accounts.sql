CREATE TYPE "public"."workday_account_status" AS ENUM('PENDING_VERIFICATION', 'ACTIVE', 'NEEDS_USER');--> statement-breakpoint
ALTER TYPE "public"."human_action_reason" ADD VALUE 'WORKDAY_ACCOUNT';--> statement-breakpoint
CREATE TABLE "workday_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"tenant_host" text NOT NULL,
	"company" text NOT NULL,
	"email" text NOT NULL,
	"password_envelope" jsonb NOT NULL,
	"status" "workday_account_status" DEFAULT 'PENDING_VERIFICATION' NOT NULL,
	"password_seen_at" timestamp with time zone,
	"last_sign_in_at" timestamp with time zone,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "workday_alias_email" text;--> statement-breakpoint
ALTER TABLE "workday_accounts" ADD CONSTRAINT "workday_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workday_accounts_user_tenant_uq" ON "workday_accounts" USING btree ("user_id","tenant_host");