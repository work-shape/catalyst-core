import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Conversation, ConversationListItem } from "@work-shape/catalyst-api-client";
import type { AreaRecord, AreaRegistry } from "@work-shape/catalyst-frame";
import { useInstance } from "../../shared/api/instance";
import { recordKey } from "../../shared/record-chat";
import { workspaceRouteFromPath, type WorkspaceRoute } from "../../shared/routes";
import type { WorkspaceDock } from "./use-workspace-dock";
import { useWorkspaceStay } from "./workspace-stay";

/** How many of the person's chats about one record the dock offers, the newest of them. */
const RECORD_CHATS_SHOWN = 50;
const NO_CHATS: readonly ConversationListItem[] = [];

/** The record a chat came from, as the person may read it now. */
export interface RecordOrigin {
  /** Missing where the record is not available, or where nobody said its name yet. */
  title?: string | undefined;
  /** The record's page, where an open area has it. */
  route?: WorkspaceRoute | undefined;
  /** The person cannot read the record any more: the chat stays, and says so. */
  unavailable: boolean;
}

export function recordOriginOf(
  conversation: Pick<
    Conversation,
    "collaborationWorkspaceId" | "recordRef" | "recordTitle" | "recordPage"
  >,
  areas: AreaRegistry
): RecordOrigin | undefined {
  const { collaborationWorkspaceId, recordRef, recordTitle, recordPage } = conversation;
  if (!recordRef) return undefined;
  if (recordTitle === undefined) return { unavailable: true };
  return {
    title: recordTitle,
    route:
      recordPage === undefined
        ? undefined
        : modulePageRoute(collaborationWorkspaceId, recordRef.module, recordPage, areas),
    unavailable: false
  };
}

/** The server names the page by its path within the module's area. The rest is the shell's. */
function modulePageRoute(
  workspaceId: string,
  module: string,
  page: string,
  areas: AreaRegistry
): WorkspaceRoute | undefined {
  for (const area of areas.areas) {
    if (area.module !== module) continue;
    const path = `/w/${encodeURIComponent(workspaceId)}/m/${area.id}${page}`;
    const route = workspaceRouteFromPath(path, areas);
    if (route.kind === "business-page") return route;
  }
  return undefined;
}

/**
 * The person's chats about the record on screen, the newest first, read while the dock is open
 * beside it. A dock that was opened for the record takes the newest, or starts a new chat.
 */
export function useRecordChats({
  dock,
  areas,
  enabled
}: {
  dock: WorkspaceDock;
  areas: AreaRegistry;
  enabled: boolean;
}): {
  record: AreaRecord | undefined;
  chats: readonly ConversationListItem[];
  /** What a new chat beside this page is about. */
  origin: RecordOrigin | undefined;
  /** Asks again, where the look-up the dock waits for failed. */
  retry: (() => void) | undefined;
} {
  const { client, keys } = useInstance();
  const { record, workspaceId } = useWorkspaceStay();
  const query = useQuery({
    queryKey: keys.recordConversations(workspaceId, record && recordKey(record)),
    queryFn: async () => {
      if (!record || !workspaceId) return NO_CHATS;
      const { items } = await client.conversations.list({
        query: {
          collaborationWorkspaceId: workspaceId,
          recordModule: record.module,
          recordType: record.type,
          recordId: record.id,
          limit: RECORD_CHATS_SHOWN
        }
      });
      return items;
    },
    enabled: enabled && record !== undefined && workspaceId !== undefined && dock.open,
    // The dock waits for the answer, and says at once where there is none.
    retry: false
  });
  const chats = (record && query.data) ?? NO_CHATS;
  const { seeksRecordChat, settle } = dock;
  // A failed look-up says nothing about earlier chats, so it is no new chat: the dock goes on
  // looking, and each time it opens it asks again.
  const answered = !query.isFetching && query.isSuccess;
  const newest = chats[0]?.id;
  useEffect(() => {
    if (seeksRecordChat && answered) settle(newest);
  }, [answered, newest, seeksRecordChat, settle]);
  const origin = useMemo(() => {
    if (!record) return undefined;
    const named = chats.find(({ recordTitle }) => recordTitle !== undefined);
    return named ? recordOriginOf(named, areas) : { unavailable: false };
  }, [areas, chats, record]);
  const { refetch } = query;
  const retry =
    seeksRecordChat && query.isError && !query.isFetching
      ? () => {
          refetch().catch(() => undefined);
        }
      : undefined;
  return { record, chats, origin, retry };
}
