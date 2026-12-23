import {
  NOTICE_ID_PATTERN,
  workflowLiteralOrReferenceSchema,
  type WorkflowLiteralOrReference,
  type WorkflowStepSubject
} from "@work-shape/catalyst-core";
import { z } from "zod";
import type { WorkflowDefinitionIssue } from "../definition-issue";

// What `approval` and `notify` share: whom a step names, and what it is about.

/** The file form of `about`: a record of a business module, or a Data Store. */
export const subjectSchema: z.ZodType<WorkflowStepSubject> = z.union([
  z.strictObject({
    module: z.string().min(1),
    type: z.string().min(1),
    id: workflowLiteralOrReferenceSchema
  }),
  z.strictObject({
    dataStore: z.string().min(1),
    scope: z.record(z.string().min(1), workflowLiteralOrReferenceSchema).optional()
  })
]);

/** Whether a value written in the definition is an instance user id. */
export function isUserIdLiteral(source: WorkflowLiteralOrReference): boolean {
  return typeof source.value === "string" && NOTICE_ID_PATTERN.test(source.value);
}

/**
 * A person an earlier step names is known only when the step runs, so the step says what it is
 * about: the engine asks whether that person may see it before anything reaches them.
 */
export function aboutMissing(id: string, field: string): WorkflowDefinitionIssue {
  return {
    path: `steps.${id}.about`,
    message: `Step '${id}' takes '${field}' from an earlier step, so it needs 'about': the record or the Data Store that person must be allowed to see`
  };
}
