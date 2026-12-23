import {
  NOTICE_ID_PATTERN,
  NOTIFY_CHANNELS,
  workflowInputValueSchema
} from "@work-shape/catalyst-core";
import { z } from "zod";
import { named, referenceSchema, type StepModule, type StepOf } from "./module";
import { aboutMissing, subjectSchema } from "./subject";

export const notifyStep = {
  schema: () =>
    z.strictObject({
      ...named,
      type: z.literal("notify"),
      to: z
        .strictObject({
          users: z
            .array(
              z.union([
                z.string().regex(NOTICE_ID_PATTERN),
                z.strictObject({ ref: referenceSchema })
              ])
            )
            .optional(),
          workspaces: z.array(z.string().regex(NOTICE_ID_PATTERN)).optional()
        })
        .refine(
          (to) => (to.users?.length ?? 0) + (to.workspaces?.length ?? 0) > 0,
          "A notify step needs recipients"
        ),
      about: subjectSchema.optional(),
      channels: z
        .array(z.enum(NOTIFY_CHANNELS))
        .min(1)
        .refine((channels) => channels.includes("inbox"), "A notice always includes inbox"),
      title: workflowInputValueSchema,
      text: workflowInputValueSchema,
      link: z
        .discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("run") }),
          z.strictObject({
            kind: z.literal("app"),
            workspaceId: z.string().min(1),
            app: z.string().min(1)
          })
        ])
        .optional()
    }),
  structural: (step: StepOf<"notify">, id: string) => [
    ...(step.about === undefined && step.to.users?.some((user) => typeof user !== "string")
      ? [aboutMissing(id, "to.users")]
      : []),
    // The members of a workspace are read when the notice is sent, each unasked.
    ...(step.about !== undefined && (step.to.workspaces?.length ?? 0) > 0
      ? [
          {
            path: `steps.${id}.to.workspaces`,
            message: "A notify step with 'about' tells people named under 'to.users' only"
          }
        ]
      : [])
  ]
} satisfies StepModule<"notify">;
