-- The names of its creator's own Connections switched off for a chat (PCONN-FOLLOW). A constant
-- default rewrites no row; an older release does not read the column.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "personal_connections_off" jsonb DEFAULT '[]'::jsonb NOT NULL;
