-- The key of a spend limit names its role too, so each role holds a row of its own. The new
-- index comes first, so while both exist the old one still holds. The table did not exist in
-- v0.6.3. A release before this one that sets a limit while it drains is refused: its upsert
-- names the old key.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "usage_spend_limits_target_idx" ON "usage_spend_limits" USING btree ("client_instance_id","level",coalesce("user_id", "collaboration_workspace_id", "role_id", ''));--> statement-breakpoint
-- contract-after: v0.6.3
DROP INDEX CONCURRENTLY IF EXISTS "usage_spend_limits_level_idx";
