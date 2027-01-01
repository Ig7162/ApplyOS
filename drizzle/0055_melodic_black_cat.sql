DROP INDEX "job_searches_user_uq";--> statement-breakpoint
ALTER TABLE "job_searches" ADD COLUMN "name" text DEFAULT 'My search' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "job_searches_user_name_uq" ON "job_searches" USING btree ("user_id",lower("name"));