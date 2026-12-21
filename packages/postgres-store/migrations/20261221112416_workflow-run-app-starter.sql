ALTER TABLE "workflow_runs" ADD COLUMN "starter_app_name" text;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "starter_app_revision_id" text;--> statement-breakpoint
UPDATE workflow_runs AS w
SET starter_app_name = o.origin->>'appName',
    starter_app_revision_id = o.origin->>'appRevisionId'
FROM operation_runs AS o
WHERE w.client_instance_id = o.client_instance_id
  AND w.operation_run_id = o.id
  AND o.origin->>'kind' = 'app';
