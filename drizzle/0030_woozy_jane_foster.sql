CREATE TABLE "question_bank" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"label_key" text NOT NULL,
	"kind" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ats" text NOT NULL,
	"host" text NOT NULL,
	"times_seen" integer DEFAULT 1 NOT NULL,
	"outcome" text NOT NULL,
	"catalog_id" text,
	"intent" text,
	"not_same" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "setup_answers" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sealed" jsonb,
	"grants" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"profile_version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "setup_answers" ADD CONSTRAINT "setup_answers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "question_bank_user_question_uq" ON "question_bank" USING btree ("user_id","label_key","kind","host");--> statement-breakpoint
CREATE INDEX "question_bank_seen_idx" ON "question_bank" USING btree ("last_seen_at");