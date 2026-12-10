import {
  asCollaborationWorkspaceId,
  asUserId,
  NOTICE_KIND,
  type ClientInstanceId,
  type ConfigAssetRecord,
  type JsonValue,
  type LocaleCode,
  type PlatformStores,
  type UserRecord
} from "@work-shape/catalyst-core";
import { connectorEventNoticeCopy, type ConnectorEventNoticeKind } from "./connector-event-copy";

/** Names belong in the owners' Inbox only, never in the event job, audit or diagnostics. */
export function connectorEventSubjectLabel(
  payload: JsonValue | undefined,
  subjectKind: string | undefined,
  subjectId: string
): string {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const subject = subjectKind === undefined ? undefined : payload[subjectKind];
    if (
      subject &&
      typeof subject === "object" &&
      !Array.isArray(subject) &&
      typeof subject.name === "string"
    )
      return subject.name.slice(0, 160);
    if (typeof payload.name === "string") return payload.name.slice(0, 160);
  }
  return subjectId.slice(0, 160);
}

async function owners(
  tx: PlatformStores,
  clientInstanceId: ClientInstanceId,
  workflow: ConfigAssetRecord
): Promise<UserRecord[]> {
  let ids: string[];
  if (workflow.scope.kind === "workspace") {
    const workspaceId = asCollaborationWorkspaceId(workflow.scope.workspaceId);
    const workspace = await tx.workspaces.getWorkspace(clientInstanceId, workspaceId);
    ids =
      workspace?.kind === "personal" && workspace.personalUserId
        ? [workspace.personalUserId]
        : (
            await tx.workspaces.listMemberships({
              clientInstanceId,
              collaborationWorkspaceId: workspaceId
            })
          )
            .filter((member) => member.role === "owner")
            .map((member) => member.userId);
  } else {
    // Instance-owned assets have no person-owner field. Their publisher is accountable;
    // administrators still receive a notice if the publisher has left the instance.
    const publisher = workflow.publishedRevisionId
      ? await tx.workflowNotices.publisher({
          clientInstanceId,
          revisionId: workflow.publishedRevisionId
        })
      : undefined;
    const publishingUser = publisher
      ? await tx.users.getUser({ clientInstanceId, userId: publisher })
      : undefined;
    ids =
      publishingUser?.status === "active"
        ? [publishingUser.id]
        : (await tx.users.listUsers({ clientInstanceId, activeOnly: true }))
            .filter((user) => user.roles.includes("admin") || user.roles.includes("superadmin"))
            .map((user) => user.id);
  }
  const users = await Promise.all(
    [...new Set(ids)].map((id) => tx.users.getUser({ clientInstanceId, userId: asUserId(id) }))
  );
  return users.filter((user): user is UserRecord => user?.status === "active");
}

/** Caller commits the dedupe mark and these system Inbox items in the same transaction. */
export async function noticeConnectorEvent(
  tx: PlatformStores,
  input: {
    clientInstanceId: ClientInstanceId;
    workflow: ConfigAssetRecord;
    kind: ConnectorEventNoticeKind;
    subject: string;
    correlationId: string;
    locale?: LocaleCode;
  }
): Promise<void> {
  for (const user of await owners(tx, input.clientInstanceId, input.workflow)) {
    const copy = connectorEventNoticeCopy(user.locale ?? input.locale ?? "en", input.kind, {
      workflow: workflowLabel(input.workflow),
      subject: input.subject.slice(0, 160)
    });
    await tx.approvals.createApprovalRequest({
      clientInstanceId: input.clientInstanceId,
      kind: NOTICE_KIND,
      summary: copy.title.slice(0, 120),
      payload: { title: copy.title.slice(0, 120), text: copy.text.slice(0, 1000) },
      requestedBy: { id: "system", displayLabel: "System" },
      addresseeUserId: user.id
    });
  }
}

function workflowLabel(workflow: ConfigAssetRecord): string {
  const manifest = workflow.publishedConfig?.manifest;
  return (
    workflow.personTitle ??
    (manifest &&
    typeof manifest === "object" &&
    !Array.isArray(manifest) &&
    typeof manifest.name === "string"
      ? manifest.name
      : workflow.name)
  );
}
