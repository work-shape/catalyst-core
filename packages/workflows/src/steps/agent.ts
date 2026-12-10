import { z } from "zod";
import { agentOutputSchemaProblem } from "../agent-schema";
import { namesDatasetType } from "../json";
import {
  declared,
  inputMappingSchema,
  named,
  notSupported,
  type StepModule,
  type StepOf
} from "./module";

export const agentStep = {
  schema: () =>
    z.strictObject({
      ...named,
      ...declared,
      type: z.literal("agent"),
      instructions: z.string().min(1),
      input: inputMappingSchema,
      model: z.string().min(1).optional(),
      workspace: z.boolean().optional(),
      agent: z.string().min(1).optional(),
      // The execution profile of its box (agent-workspace.md, Execution profiles).
      profile: z
        .string()
        .regex(/^[a-z][a-z0-9-]{0,62}$/u, "a profile's name, such as 'python-packages'")
        .optional()
    }),
  // With a workspace the agent reads a dataset as a file (`agent-workspace.ts`).
  unsupported: (step: StepOf<"agent">, at: string) =>
    step.workspace !== true && namesDatasetType(step.inputSchema)
      ? [notSupported(`${at}.inputSchema`, "a dataset in an agent input (EW-14)")]
      : [],
  structural: (step: StepOf<"agent">, id: string) => {
    const profile =
      step.profile !== undefined && step.workspace !== true
        ? [
            {
              path: `steps.${id}.profile`,
              message:
                "An execution profile is the profile of a step's box: it needs 'workspace: true'."
            }
          ]
        : [];
    const problem = agentOutputSchemaProblem(step.outputSchema, {
      datasets: step.workspace === true
    });
    return problem === undefined
      ? profile
      : [
          ...profile,
          {
            path: `steps.${id}.outputSchema`,
            message: `An agent output schema supports named objects, arrays, strings, numbers, booleans, enums and required fields, without references or recursion. ${problem}`
          }
        ];
  }
} satisfies StepModule<"agent">;
