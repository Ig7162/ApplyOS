DROP INDEX "submissions_app_auto_uq";--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "fast_lane" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_app_uq" ON "submissions" USING btree ("application_id");