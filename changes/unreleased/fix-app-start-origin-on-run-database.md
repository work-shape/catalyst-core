---
section: Database
---

- **App starter on Workflow runs:** migration `20261221112416_workflow-run-app-starter` adds the nullable columns `workflow_runs.starter_app_name` and `workflow_runs.starter_app_revision_id`, the App revision that started the run. It backfills them from the Operation Runs that still exist, so only runs an App started are rewritten. A rollback leaves the columns unused. The start gate then reads the App from the Operation Run again, until that run is deleted.
