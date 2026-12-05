import type { auditActorSchema } from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import type { Narrowed } from "./wire";
import type { DelegatedActor } from "./identity";
import type { ApiCredentialId } from "./ids";

// The actor of an audit record, in a module of its own: what names an actor does not need the
// audit store or the events it records.

export type AuditActor = Narrowed<
  z.infer<typeof auditActorSchema>,
  { credentialId?: ApiCredentialId; delegatedActor?: DelegatedActor }
>;
