CREATE TABLE "form_copies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"ats" text NOT NULL,
	"host" text NOT NULL,
	"host_family" text NOT NULL,
	"signature" text NOT NULL,
	"fields" jsonb NOT NULL,
	"html" text NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "form_copies" ADD CONSTRAINT "form_copies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "form_copies_form_uq" ON "form_copies" USING btree ("user_id","host_family","signature");--> statement-breakpoint
CREATE INDEX "form_copies_captured_idx" ON "form_copies" USING btree ("captured_at");