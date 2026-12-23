-- All existing rows have a null pointer. Enforce on writes without scanning the table.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "record_ref" jsonb;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_record_private_check" CHECK ("conversations"."record_ref" is null or ("conversations"."kind" = 'chat' and "conversations"."visibility" = 'private' and "conversations"."project_id" is null)) NOT VALID;
