import type { PlatformAction } from "@work-shape/catalyst-asset-schemas";

/**
 * The rights a grant row can give a service principal: the use rights of a resource and
 * nothing else. No right that changes a definition, publishes, deletes or manages is here,
 * and none over users, access or API access. `knowledge_base.ingest` puts documents into one
 * Knowledge Base from a Workflow and takes back its own, and never edits its draft or removes a
 * person's file (KBW-3). A kind adds its use right when it brings one; the grant write
 * hands out only those of them a kind of the instance registers. The list limits what the
 * grant operation writes; the evaluator answers from whatever rows the table holds.
 */
export const PRINCIPAL_GRANTABLE_ACTIONS = [
  "connection.use",
  "data_store.read",
  "data_store.insert",
  "data_store.execute",
  "data_store.records",
  "knowledge_base.read",
  "knowledge_base.use",
  "knowledge_base.ingest",
  // On the sender `system` only (MAIL-SEND): a Connection sender asks `connection.use`.
  "mail_sender.use",
  "workflow.use",
  // On an agent limited to its holders that a Workflow's agent step names (AW-3).
  "agent.use"
] as const satisfies readonly PlatformAction[];

export type PrincipalGrantableAction = (typeof PRINCIPAL_GRANTABLE_ACTIONS)[number];

export function isPrincipalGrantableAction(action: string): action is PrincipalGrantableAction {
  return PRINCIPAL_GRANTABLE_ACTIONS.some((candidate) => candidate === action);
}
