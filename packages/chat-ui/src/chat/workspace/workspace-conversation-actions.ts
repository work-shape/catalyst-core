import type { ApiClient, LocaleCode, Message } from "@work-shape/catalyst-api-client";
import type { useWorkspaceCacheActions } from "../../shared/api/workspace-queries";
import { createTranslationContext } from "../../shared/i18n";
import { recordKey } from "../../shared/record-chat";
import type { ApprovalRevisionRunInput } from "../approvals/approval-revision-host";
import {
  createRunIdempotencyKey,
  startProductConversationRun
} from "../assistant/product-run-transport";
import {
  dockConversationToReuse,
  openConversationAbout,
  type ThreadAbout
} from "./open-conversation-about";
import type { useConversationListRefresh } from "./use-conversation-list-refresh";
import type { WorkspaceDock } from "./use-workspace-dock";
import { isAbandonedDraftConversation } from "./workspace-chat-state";
import type { useWorkspaceDraftController } from "./workspace-drafts";
import type { WorkspaceStay } from "./workspace-stay";
import type { useWorkspaceChromeState, useWorkspaceRouteState } from "./workspace-ui-state";

/**
 * The title of a conversation whose first message only attached files, until the title job
 * names it: the file's name, or the count in the person's language. The job recognises each
 * language's form (`server/src/conversations/conversation-title.ts`).
 */
export function attachedFilesTitle(files: readonly File[], locale: LocaleCode): string {
  const { t } = createTranslationContext(locale);
  return files.length === 1
    ? files[0]?.name || t("conversationAttachedFile")
    : t("conversationAttachedFiles", { count: String(files.length) });
}

/**
 * A conversation of the person's own in a workspace, made before its first turn, with `prompt`
 * in its composer (ACCEPT-FIX-11 E3). A workspace whose members read its conversations builds
 * nothing in them: building goes on in a private conversation of the same workspace, whatever
 * the workspace starts conversations as.
 */
export async function createPrivateConversationWith(input: {
  client: {
    conversations: {
      create(
        input: Parameters<ApiClient["conversations"]["create"]>[0]
      ): Promise<{ id: string; collaborationWorkspaceId: string }>;
    };
  };
  locale: LocaleCode;
  collaborationWorkspaceId: string;
  prompt: string;
  draftController: Pick<ReturnType<typeof useWorkspaceDraftController>, "setDraft">;
  /** `instance` where Studio is set to "Instance": its first saves create for the instance. */
  creationTarget?: "instance";
}): Promise<{ id: string; collaborationWorkspaceId: string }> {
  const conversation = await input.client.conversations.create({
    body: {
      locale: input.locale,
      collaborationWorkspaceId: input.collaborationWorkspaceId,
      visibility: "private",
      ...(input.creationTarget ? { creationTarget: input.creationTarget } : {})
    }
  });
  input.draftController.setDraft({ conversationId: conversation.id }, input.prompt);
  return conversation;
}

/**
 * What the start page says of who reads the conversation its first send makes: the person
 * alone because they went on privately after a refused build (E3), the person alone because
 * the shared workspace starts conversations private, or nothing. A chat started in a project
 * takes the project's audience.
 */
export function newConversationPrivacy(input: {
  conversationOpen: boolean;
  projectStart: boolean;
  startsPrivate: boolean;
  workspace: { kind: string; defaultConversationVisibility?: string | null } | undefined;
}): NewConversationPrivacy | undefined {
  if (input.conversationOpen || input.projectStart) return undefined;
  if (input.startsPrivate) return "continued";
  return input.workspace?.kind === "shared" &&
    input.workspace.defaultConversationVisibility === "private"
    ? "workspace"
    : undefined;
}

/** Why the conversation a start page makes is the person's alone. */
export type NewConversationPrivacy = "continued" | "workspace";

interface WorkspaceConversationActionsInput {
  client: ApiClient;
  activeLocale: LocaleCode;
  /** The stay these actions belong to: once it is over, none opens anything any more. */
  stay: Pick<WorkspaceStay, "isOver" | "record">;
  routeState: ReturnType<typeof useWorkspaceRouteState>;
  dock: WorkspaceDock;
  docked: boolean;
  chrome: Pick<ReturnType<typeof useWorkspaceChromeState>, "requestComposerFocus">;
  draftController: ReturnType<typeof useWorkspaceDraftController>;
  workspaceCache: ReturnType<typeof useWorkspaceCacheActions>;
  conversationListRefresh: ReturnType<typeof useConversationListRefresh>;
  selectedConversationId: string | undefined;
  /** What the open conversation is about and where, once its thread has loaded. */
  selectedConversationAbout:
    | (ThreadAbout & { record?: string | undefined; projectId?: string | null | undefined })
    | undefined;
  activeCollaborationWorkspaceId: string | undefined;
  personalCollaborationWorkspaceId: string | undefined;
  messagesLoaded: boolean;
  messages: readonly Message[];
  selectedConversationRunning: boolean;
  setNotice(notice: string | undefined): void;
  /** The next new conversation of the open workspace starts private. */
  startsPrivate: boolean;
  /** On a project's page: the project the start page's first message starts its chat in. */
  startProjectId: string | undefined;
}

/** Conversation navigation, creation and approval revisions share one render's workspace. */
export function createWorkspaceConversationActions({
  client,
  activeLocale,
  stay,
  routeState,
  dock,
  docked,
  chrome,
  draftController,
  workspaceCache,
  conversationListRefresh,
  selectedConversationId,
  selectedConversationAbout,
  activeCollaborationWorkspaceId,
  personalCollaborationWorkspaceId,
  messagesLoaded,
  messages,
  selectedConversationRunning,
  setNotice,
  startsPrivate,
  startProjectId
}: WorkspaceConversationActionsInput) {
  const { route } = routeState;

  function showConversationInActiveCollaborationWorkspace(
    conversationId: string,
    options?: { replace?: boolean }
  ) {
    if (docked) {
      dock.show(conversationId, { replace: true });
      return;
    }
    if (!activeCollaborationWorkspaceId) {
      return;
    }
    routeState.showConversation(activeCollaborationWorkspaceId, conversationId, options);
  }

  /**
   * A conversation the server just made opens in the workspace the server put it in. The open
   * workspace is not known yet while the address is still the application root, which is where a
   * person lands on the first sign-in, and the server places such a conversation in the Personal
   * Workspace.
   */
  function showCreatedConversation(
    conversation: { id: string; collaborationWorkspaceId: string },
    options?: { replace?: boolean }
  ) {
    if (docked) {
      // The empty dock's first message made it: the dock now holds it in place of nothing.
      dock.show(conversation.id, { replace: true });
      return;
    }
    routeState.showConversation(conversation.collaborationWorkspaceId, conversation.id, options);
  }

  function goToActiveCollaborationWorkspaceChat(options?: { replace?: boolean }) {
    routeState.goToDefaultChat(activeCollaborationWorkspaceId, options);
  }

  /**
   * The conversation the files of a first message go to. It is made as that message is sent,
   * not when the files are picked, and opens once its run starts.
   */
  function createConversationForFiles(files: File[], idempotencyKey?: string) {
    return client.conversations.create({
      body: {
        ...(idempotencyKey ? { idempotencyKey } : {}),
        title: attachedFilesTitle(files, activeLocale),
        locale: activeLocale,
        ...(activeCollaborationWorkspaceId
          ? { collaborationWorkspaceId: activeCollaborationWorkspaceId }
          : {}),
        ...(stay.record ? { recordRef: stay.record } : {}),
        // A chat started on a project's page belongs to the project and takes its audience.
        ...(startProjectId
          ? { projectId: startProjectId }
          : startsPrivate
            ? { visibility: "private" as const }
            : {})
      }
    });
  }

  /** A first message's files could not be got ready: their conversation opens with them. */
  function showConversationForFiles(conversation: {
    id: string;
    collaborationWorkspaceId: string;
  }) {
    draftController.moveDraft({
      fromConversationId: undefined,
      toConversationId: conversation.id
    });
    showCreatedConversation(conversation, {
      replace: route.kind === "new-conversation"
    });
    workspaceCache.invalidateConversations();
  }

  /**
   * A conversation about one asset, opened once the instance made it: in `workspaceId`, the
   * workspace that owns the asset, or else in the open workspace.
   * What a conversation is about is set when it is made, so it is made before its first turn;
   * it opens in the dock of the asset's page, with `prompt` in its composer where one is given.
   * Every caller names its prompt, also none, so a prompt is never dropped on the way.
   */
  async function startConversationAbout(
    subject: { kind: string; name: string },
    prompt: string | undefined,
    workspaceId: string | undefined = activeCollaborationWorkspaceId,
    options?: { fresh: boolean }
  ): Promise<void> {
    if (!workspaceId) {
      throw new Error("A conversation about an asset belongs to a workspace");
    }
    // The dock already holds a conversation about this asset: it opens again, also where the
    // person closed it or it lies behind the page, and keeps what was said there. The dock's
    // "New chat" asks for a fresh one.
    const dockConversationId = options?.fresh ? undefined : dock.conversationId;
    const reused = dockConversationToReuse({
      dockConversationId,
      dock:
        dockConversationId === undefined
          ? undefined
          : dockConversationId === selectedConversationId
            ? selectedConversationAbout
            : workspaceCache.knownThreadAbout(dockConversationId),
      subject,
      workspaceId,
      prompt,
      draftText:
        dockConversationId === undefined
          ? ""
          : draftController.draftFor({
              conversationId: dockConversationId
            })
    });
    if (reused !== undefined) {
      openConversationAbout(
        { id: reused, collaborationWorkspaceId: workspaceId },
        subject,
        prompt,
        { routeState, dock, draftController }
      );
      setNotice(undefined);
      chrome.requestComposerFocus();
      return;
    }
    const conversation = await client.conversations.create({
      body: {
        locale: activeLocale,
        collaborationWorkspaceId: workspaceId,
        subject
      }
    });
    openConversationAbout(conversation, subject, prompt, { routeState, dock, draftController });
    setNotice(undefined);
    workspaceCache.invalidateConversations();
    chrome.requestComposerFocus();
  }

  /**
   * A private conversation of `options.workspaceId`, the open workspace unless named, with
   * `prompt` in its composer, where building goes on in a workspace whose members read its
   * conversations, in the workspace Studio is set to, or with Studio set to "Instance", whose
   * `creationTarget` the conversation keeps. It opens in the dock where `inDock`, else where a
   * conversation the server made opens. Answers its id.
   */
  async function startPrivateConversationWith(
    prompt: string,
    inDock: boolean,
    options: { workspaceId?: string; creationTarget?: "instance" } = {}
  ): Promise<string> {
    const workspaceId = options.workspaceId ?? activeCollaborationWorkspaceId;
    if (!workspaceId) {
      throw new Error("A private conversation belongs to a workspace");
    }
    const conversation = await createPrivateConversationWith({
      client,
      locale: activeLocale,
      collaborationWorkspaceId: workspaceId,
      ...(options.creationTarget ? { creationTarget: options.creationTarget } : {}),
      prompt,
      draftController
    });
    if (inDock) {
      dock.show(conversation.id);
    } else {
      showCreatedConversation(conversation);
    }
    setNotice(undefined);
    workspaceCache.invalidateConversations();
    chrome.requestComposerFocus();
    return conversation.id;
  }

  // A conversation that only existed to hold draft attachments is an unsent draft. Once the
  // last one is removed the composer is back on the start page; the server stops listing the
  // empty conversation and its retention job removes it.
  function returnToStartPageAfterDraftEmptied(conversationId: string) {
    if (
      !isAbandonedDraftConversation({
        conversationId,
        selectedConversationId,
        messagesLoaded,
        messageCount: messages.length,
        running: selectedConversationRunning
      })
    ) {
      return;
    }
    // A text typed for a record becomes no message about another one, nor an ordinary one, and
    // one typed for a project does not leave it.
    if (selectedConversationAbout?.projectId) return;
    if (selectedConversationAbout?.record !== (stay.record && recordKey(stay.record))) return;
    draftController.moveDraft({
      fromConversationId: conversationId,
      toConversationId: undefined
    });
    if (docked) {
      dock.show(undefined, { replace: true });
      return;
    }
    goToActiveCollaborationWorkspaceChat({ replace: true });
  }

  /**
   * Goes on privately after a build was refused because others read the open conversation:
   * the workspace's start page with the request in its composer, as a new chat opens. Nothing
   * exists until the first send, which makes the conversation private (ACCEPT-2e). Without a
   * request the composer keeps what it held, as for "Start private chat" (PMCP-CHAT-2).
   */
  function continuePrivatelyWith(prompt?: string) {
    if (!activeCollaborationWorkspaceId) {
      throw new Error("A private conversation belongs to a workspace");
    }
    // The start page's own new chat, also from the page of a record.
    const target = { conversationId: undefined, newIn: activeCollaborationWorkspaceId };
    if (prompt !== undefined) {
      draftController.setDraft(target, prompt);
    }
    goToActiveCollaborationWorkspaceChat();
    draftController.startPrivately(target);
    setNotice(undefined);
    chrome.requestComposerFocus();
  }

  function startNewConversation() {
    draftController.startOver({
      conversationId: undefined,
      newIn: activeCollaborationWorkspaceId
    });
    goToActiveCollaborationWorkspaceChat();
    setNotice(undefined);
    chrome.requestComposerFocus();
  }

  /** The dock beside the open page, with a new conversation and this text in its composer. */
  function startDockedChat(prompt: string) {
    draftController.setDraft({ conversationId: undefined }, prompt);
    dock.show(undefined);
    chrome.requestComposerFocus();
  }

  // A conversation picked in the sidebar or the palette opens on its chat route, also from a
  // page with a dock: the dock's own conversation goes out of the dock into it.
  function selectConversation(conversationId: string) {
    if (activeCollaborationWorkspaceId) {
      routeState.showConversation(activeCollaborationWorkspaceId, conversationId);
    }
    setNotice(undefined);
  }

  async function startRevisionRun(input: ApprovalRevisionRunInput) {
    const response = await startProductConversationRun({
      agentName: input.agentName,
      client,
      collaborationWorkspaceId: input.conversationId ? undefined : personalCollaborationWorkspaceId,
      conversationId: input.conversationId,
      idempotencyKey: createRunIdempotencyKey(),
      locale: activeLocale,
      text: input.text
    });
    workspaceCache.cacheRunStarted(response);
    routeState.showConversation(
      response.conversation.collaborationWorkspaceId,
      response.conversation.id
    );
    setNotice(undefined);
    conversationListRefresh.runAccepted(response);
  }

  /** The run did not start: open the composer with the message ready to send. */
  function leaveRevisionInComposer(
    conversationId: string | undefined,
    text: string,
    failureNotice: string
  ) {
    const collaborationWorkspaceId = conversationId
      ? (activeCollaborationWorkspaceId ?? personalCollaborationWorkspaceId)
      : (personalCollaborationWorkspaceId ?? activeCollaborationWorkspaceId);
    const target = { conversationId, newIn: collaborationWorkspaceId };
    draftController.fillDraft(target, text);
    if (stay.isOver()) return;
    if (conversationId && collaborationWorkspaceId) {
      // A conversation in another workspace is redirected to its canonical URL.
      routeState.showConversation(collaborationWorkspaceId, conversationId);
    } else {
      routeState.goToDefaultChat(collaborationWorkspaceId);
    }
    setNotice(failureNotice);
  }

  return {
    showConversationInActiveCollaborationWorkspace,
    showCreatedConversation,
    goToActiveCollaborationWorkspaceChat,
    createConversationForFiles,
    showConversationForFiles,
    startConversationAbout,
    startPrivateConversationWith,
    continuePrivatelyWith,
    returnToStartPageAfterDraftEmptied,
    startNewConversation,
    startDockedChat,
    selectConversation,
    startRevisionRun,
    leaveRevisionInComposer
  };
}
