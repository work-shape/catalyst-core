-- The usage notice a person accepted last (USAGE-NOTICE-1): its version and when. Two nullable
-- columns without a default, so no row is rewritten; null reads as "accepted none". Every
-- signed-in request reads the table; a busy table fails the migration instead of holding up
-- sign-in.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "product_users" ADD COLUMN "usage_notice_version" text;--> statement-breakpoint
ALTER TABLE "product_users" ADD COLUMN "usage_notice_accepted_at" timestamp with time zone;
