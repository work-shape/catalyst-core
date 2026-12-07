---
section: Fixed
---

- **Usage:** the Breakdown by workspace no longer puts indexing, Workflows and guardrail checks under "Not attributed". Usage no workspace owns is grouped by what it was for: "Knowledge bases (indexing)", "Workflows" and "Guardrail checks"; only what has no known purpose stays unattributed. The CSV follows the table, and the totals are unchanged. Rows already written are read this way too; none is rewritten.
- **Usage:** a Workflow step's model call now counts for the workspace that owns the Workflow, and a guardrail check outside a workspace guardrail for the workspace of what it judged. The extraction of a Knowledge Base's documents hands its extractor the owning workspace, the run and its person, so the page-reading model's calls can name them.
