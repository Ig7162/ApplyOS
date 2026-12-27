CREATE TABLE "answer_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"label_key" text NOT NULL,
	"kind" text NOT NULL,
	"effect" text NOT NULL,
	"reason" text NOT NULL,
	"route" text NOT NULL,
	"options_hash" text,
	"answer" jsonb,
	"ats" text NOT NULL,
	"host" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "answer_corrections" ADD CONSTRAINT "answer_corrections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "answer_corrections_user_label_kind_uq" ON "answer_corrections" USING btree ("user_id","label_key","kind");--> statement-breakpoint
CREATE INDEX "answer_corrections_updated_idx" ON "answer_corrections" USING btree ("updated_at");