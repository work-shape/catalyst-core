SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "conversation_attachments" ADD COLUMN "upload_project_id" text;
