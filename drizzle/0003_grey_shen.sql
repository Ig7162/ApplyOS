ALTER TYPE "public"."outreach_status" ADD VALUE 'SENDING' BEFORE 'SENT';--> statement-breakpoint
CREATE TABLE "outreach_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"draft_id" uuid NOT NULL,
	"from_status" "outreach_status",
	"to_status" "outreach_status" NOT NULL,
	"actor" "status_actor" NOT NULL,
	"message" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "outreach_drafts" DROP CONSTRAINT "outreach_drafts_approval_gate";--> statement-breakpoint
ALTER TABLE "outreach_drafts" DROP CONSTRAINT "outreach_drafts_sent_requires_ts";--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD COLUMN "content_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD COLUMN "approved_version" integer;--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD COLUMN "sending_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outreach_events" ADD CONSTRAINT "outreach_events_draft_id_outreach_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."outreach_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outreach_events_draft_created_idx" ON "outreach_events" USING btree ("draft_id","created_at");--> statement-breakpoint
CREATE INDEX "outreach_drafts_status_idx" ON "outreach_drafts" USING btree ("status");--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_content_version_positive" CHECK ("outreach_drafts"."content_version" >= 1);--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_approval_paired" CHECK (("outreach_drafts"."approved_at" is null) = ("outreach_drafts"."approved_version" is null));--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_unapproved_states" CHECK ("outreach_drafts"."status"::text not in ('DRAFT','REJECTED') or "outreach_drafts"."approved_at" is null);--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_sending_requires_ts" CHECK (("outreach_drafts"."status"::text = 'SENDING') = ("outreach_drafts"."sending_started_at" is not null));--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_sent_ts_only_when_sent" CHECK ("outreach_drafts"."sent_at" is null or "outreach_drafts"."status"::text = 'SENT');--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_failed_requires_reason" CHECK ("outreach_drafts"."status"::text <> 'FAILED' or "outreach_drafts"."failure_reason" is not null);--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_linkedin_never_sending" CHECK ("outreach_drafts"."channel"::text <> 'LINKEDIN' or "outreach_drafts"."status"::text <> 'SENDING');--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_email_needs_subject" CHECK ("outreach_drafts"."channel"::text <> 'EMAIL' or "outreach_drafts"."status"::text in ('DRAFT','REJECTED') or ("outreach_drafts"."subject" is not null and length(btrim("outreach_drafts"."subject")) > 0));--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_approval_gate" CHECK ("outreach_drafts"."status"::text not in ('APPROVED','SENDING','SENT') or ("outreach_drafts"."approved_at" is not null and "outreach_drafts"."approved_version" = "outreach_drafts"."content_version"));--> statement-breakpoint
ALTER TABLE "outreach_drafts" ADD CONSTRAINT "outreach_drafts_sent_requires_ts" CHECK ("outreach_drafts"."status"::text <> 'SENT' or "outreach_drafts"."sent_at" is not null);