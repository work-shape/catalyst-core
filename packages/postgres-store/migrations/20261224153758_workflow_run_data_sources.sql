-- WF-OUT: the Workflow revisions and Apps the data of a run may come from, kept with the run, so
-- a start asks each source once instead of walking the runs behind it. Names and ids, no values.
-- Nullable, no default, no backfill: no row is rewritten, and the sources of runs opened before
-- it are still found by the runs around them. The column locks workflow_runs briefly, which every
-- worker reads; a busy table fails the migration instead of holding up the engine.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "data_sources" jsonb;
