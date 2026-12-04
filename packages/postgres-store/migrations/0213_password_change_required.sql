-- A password an admin created for a person is changed at their next sign-in (USER-PASSWORD-1):
-- one column with a constant default, so no row is rewritten and no existing account is asked.
-- Every signed-in request with a password reads the table; a busy table fails the migration
-- instead of holding up sign-in.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "standalone_auth_profiles" ADD COLUMN "password_change_required" boolean DEFAULT false NOT NULL;
