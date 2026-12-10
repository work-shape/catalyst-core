-- A role's spend limit (LIMIT-ROLE-1): a nullable column, and the check that names it. The key
-- that takes a row per role follows in 0218. The table did not exist in v0.6.3. It holds a few
-- rows per instance and every model call reads it: a busy table fails the migration instead of
-- holding up calls. No existing row is a role's, so the check is validated at once.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "usage_spend_limits" ADD COLUMN "role_id" text;--> statement-breakpoint
-- contract-after: v0.6.3
ALTER TABLE "usage_spend_limits" DROP CONSTRAINT "usage_spend_limits_target_check";--> statement-breakpoint
ALTER TABLE "usage_spend_limits" ADD CONSTRAINT "usage_spend_limits_target_check" CHECK (("usage_spend_limits"."level" = 'user') = ("usage_spend_limits"."user_id" is not null)
        and ("usage_spend_limits"."level" = 'workspace') = ("usage_spend_limits"."collaboration_workspace_id" is not null)
        and ("usage_spend_limits"."level" = 'role') = ("usage_spend_limits"."role_id" is not null)) NOT VALID;--> statement-breakpoint
ALTER TABLE "usage_spend_limits" VALIDATE CONSTRAINT "usage_spend_limits_target_check";
