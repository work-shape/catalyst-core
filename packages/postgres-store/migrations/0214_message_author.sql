-- A person's message names its sender (SPC-1): one nullable column, so no row is rewritten for
-- it. Every run writes messages; a busy table fails the migration instead of holding up runs.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "author_user_id" text;--> statement-breakpoint
-- Existing person messages take the owner of the run that took them: its input message, the
-- follow-ups dispatched with it (written at the run's start), and the steers it took in. A
-- Workflow step a tester ran takes the tester; a subagent's task and a step of a Workflow run
-- with no owner (scheduled or triggered) stay without one.
UPDATE "messages" AS m
SET "author_user_id" = r."owner_user_id"
FROM "agent_runs" AS r
WHERE m."role" = 'user'
  AND m."author_user_id" IS NULL
  AND r."client_instance_id" = m."client_instance_id"
  AND r."conversation_id" = m."conversation_id"
  AND r."parent_run_id" IS NULL
  AND r."owner_user_id" IS NOT NULL
  AND (
    r."input_message_id" = m."id"
    OR r."started_at" = m."created_at"
    OR r."id" = m."metadata" -> 'steered' ->> 'runId'
  );
