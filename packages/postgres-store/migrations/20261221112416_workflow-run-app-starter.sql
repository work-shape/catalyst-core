-- The App revision that started a Workflow run (WF-OUT start gate), kept on the run so the
-- check survives the deletion of the start's Operation Run. Two nullable columns without a
-- default; the backfill rewrites only runs an App started whose Operation Run still exists.
-- Workers read workflow_runs constantly: a busy table fails the migration instead of holding them up.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "starter_app_name" text;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "starter_app_revision_id" text;--> statement-breakpoint
UPDATE workflow_runs AS w
SET starter_app_name = o.origin->>'appName',
    starter_app_revision_id = o.origin->>'appRevisionId'
FROM operation_runs AS o
WHERE w.client_instance_id = o.client_instance_id
  AND w.operation_run_id = o.id
  AND o.origin->>'kind' = 'app';
