import type {
  collaborationWorkspaceSchema,
  runObservationSchema,
  subagentSummarySchema
} from "@work-shape/catalyst-api-contract";
import type {
  CollaborationWorkspace,
  RunObservation,
  SubagentSummary
} from "@work-shape/catalyst-core";
import { expectTypeOf, it } from "vitest";
import type { z } from "zod";

// Core takes its wire types from the contract's schemas. These three are records the server
// keeps with fields the wire leaves out or adds when it is read, so core declares them itself;
// apart from the fields named here they hold the wire's fields, each as the wire accepts it.

it("keeps a stored run observation to the wire's but for the owner and its private part", () => {
  // The route sets `ownerUserId` from the run; an observation stored without it is answered.
  // The private part an event belongs to stays in the store: a reader gets its view (SPC-3).
  type Stored = Omit<RunObservation, "ownerUserId" | "privatePartId">;
  type Wire = Omit<z.input<typeof runObservationSchema>, "ownerUserId">;
  expectTypeOf<keyof Stored>().toEqualTypeOf<keyof Wire>();
  expectTypeOf<Stored>().toExtend<Wire>();
});

it("keeps a subagent to the wire's but for its binding, read as its model and agent's name", () => {
  type Stored = Omit<SubagentSummary, "modelBindingId">;
  type Wire = Omit<z.input<typeof subagentSummarySchema>, "model" | "agentDisplayName">;
  expectTypeOf<keyof Stored>().toEqualTypeOf<keyof Wire>();
  expectTypeOf<Stored>().toExtend<Wire>();
});

it("keeps a workspace to the wire's but for the build limits only an admin reads", () => {
  type Stored = Omit<CollaborationWorkspace, "allowedToolNames" | "allowedModelBindingIds">;
  type Wire = z.input<typeof collaborationWorkspaceSchema>;
  expectTypeOf<keyof Stored>().toEqualTypeOf<keyof Wire>();
  expectTypeOf<Stored>().toExtend<Wire>();
});
