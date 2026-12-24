-- WF-OUT: the operations the data of a run may come from, kept with the run, so a start asks
-- each once however many runs the data came through. Names, no values. Nullable, no default, no
-- backfill: no row is rewritten, and runs opened before it are asked as before. The column locks
-- workflow_runs briefly, which every worker reads; a busy table fails the migration instead of
-- holding up the engine.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "data_sources" jsonb;
