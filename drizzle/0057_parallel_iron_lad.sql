ALTER TABLE "user_settings" ADD COLUMN "vacation_on" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "vacation_until" date;