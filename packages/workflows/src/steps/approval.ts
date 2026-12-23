import {
  isMembershipOnlyAction,
  isPlatformAction,
  workflowInputValueSchema,
  workflowLiteralOrReferenceSchema
} from "@work-shape/catalyst-core";
import { z } from "zod";
import type { WorkflowDefinitionIssue } from "../definition-issue";
import { inputMappingSchema, named, type StepModule, type StepOf } from "./module";
import { aboutMissing, isUserIdLiteral, subjectSchema } from "./subject";

export const approvalStep = {
  schema: () =>
    z.strictObject({
      ...named,
      type: z.literal("approval"),
      to: z.union([
        z.strictObject({ user: workflowLiteralOrReferenceSchema }),
        z.strictObject({ right: z.string().min(1), on: z.string().min(1).optional() }),
        z.strictObject({ right: z.string().min(1), module: z.string().min(1) })
      ]),
      text: workflowInputValueSchema,
      input: inputMappingSchema.optional(),
      about: subjectSchema.optional()
    }),
  structural: (step: StepOf<"approval">, id: string) => {
    const issues: WorkflowDefinitionIssue[] = [];
    if (step.to.user !== undefined) {
      if (!step.to.user.ref && !isUserIdLiteral(step.to.user))
        issues.push({ path: `steps.${id}.to.user`, message: "A person is named by a user id" });
      if (step.to.user.ref && step.about === undefined) issues.push(aboutMissing(id, "to.user"));
      return issues;
    }
    if (
      step.to.module === undefined &&
      (!isPlatformAction(step.to.right) || isMembershipOnlyAction(step.to.right))
    )
      issues.push({
        path: `steps.${id}.to.right`,
        message: `'${step.to.right}' is no right somebody is given. Name one such as 'workflow.approve', or the 'module' that declares it`
      });
    // A right says nothing of the data scopes of who holds it, and nobody checks them yet
    // (SCOPE-4): taking `about` here would promise a check that is not made.
    if (step.about !== undefined)
      issues.push({
        path: `steps.${id}.about`,
        message: "'about' belongs to a step that asks one person under 'to.user'"
      });
    return issues;
  }
} satisfies StepModule<"approval">;
