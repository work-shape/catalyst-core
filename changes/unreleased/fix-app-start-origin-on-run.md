---
section: Fixed
---

- **Workflows** keep checking the App that started a chain of runs after age or conversation cleanup deletes the original call. A closed App still cannot start a credential-published Workflow through another Workflow, even across continuations. The database migration adds the App name and revision ID to Workflow runs and backfills them where the original call still exists.
