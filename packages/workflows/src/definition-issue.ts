import type { WorkflowBlockIssue } from "@work-shape/catalyst-core";

/** The code of a limit that lies above the ceiling of release config. Asked at publish. */
export const WORKFLOW_LIMIT_ABOVE_CEILING = "limit_above_ceiling";

/** The code of a step that names an operation no step of a Workflow may call. */
export const WORKFLOW_OPERATION_NOT_CALLABLE = "operation_not_callable";

/** The code of an agent step whose `model` names a binding agents may not select. */
export const WORKFLOW_MODEL_NOT_AVAILABLE = "model_not_available";

/** The code of a definition outside clients may start that reads data not exposed to them. */
export const WORKFLOW_OUTSIDE_NOT_EXPOSED = "outside_not_exposed";

/** The code of an `approval` step whose decision no other step reads. */
export const WORKFLOW_APPROVAL_DECISION_UNUSED = "approval_decision_unused";

/**
 * One thing that keeps a definition from being run: where it is, and a sentence to show. An
 * issue the contract names carries its code: what `workflowBlockIssues` refuses, and
 * `not_supported_yet` for what the file form holds and this engine does not run.
 */
export interface WorkflowDefinitionIssue {
  path: string;
  message: string;
  code?:
    | WorkflowBlockIssue["code"]
    | typeof WORKFLOW_OPERATION_NOT_CALLABLE
    | typeof WORKFLOW_LIMIT_ABOVE_CEILING
    | typeof WORKFLOW_OUTSIDE_NOT_EXPOSED
    | typeof WORKFLOW_MODEL_NOT_AVAILABLE
    | typeof WORKFLOW_APPROVAL_DECISION_UNUSED
    | "process_workflow_write_operation"
    /** A `within` grant of `tools` that is not narrowed to the event's container (AW-3). */
    | "within_invalid";
}
