import type {
  ApiUser,
  LocaleCode,
  PlatformContext,
  SafeConfig
} from "@work-shape/catalyst-api-client";
import { useRef, useState } from "react";
import type { CollaborationWorkspaceModel } from "../../shared/collaboration-workspace/collaboration-workspace-model";
import { collaborationWorkspaceDisplayName } from "../../shared/collaboration-workspace/collaboration-workspace-name";
import type { DockCreationScope, DockPageChat } from "../../shared/dock-page-chat";
import { createTranslationContext } from "../../shared/i18n";
import { workspaceRoutePath } from "../../shared/routes";
import type { WorkspaceRoute } from "../../shared/workspace-route";
import { buildingAgentNameFor, editWithBuildingAgent } from "../../studio/agents/agents-model";
import { dockCreationTarget } from "../dock/creation-target";
import { dockBuildKind } from "../dock/subject-starters";
import type { WorkspaceDock } from "./use-workspace-dock";
import type { createWorkspaceConversationActions } from "./workspace-conversation-actions";
import type { useWorkspaceDraftController } from "./workspace-drafts";
import { useWorkspaceStay } from "./workspace-stay";
import type { useWorkspaceChromeState } from "./workspace-ui-state";

// The chat beside a page: the one way into the dock from a page's "Chat" and the dock's "New
// chat", building with the agent that builds, and where what such a conversation creates belongs.

type ConversationActions = ReturnType<typeof createWorkspaceConversationActions>;

/** The dock's chat of the page on screen, and building with the agent from it. */
export function useChatDock({
  route,
  docked,
  dock,
  chrome,
  draftController,
  config,
  activeAgentName,
  openWorkspace,
  collaborationWorkspaceId,
  platformContext,
  user,
  locale,
  running,
  setNotice,
  setNewConversationAgentName,
  startPrivateConversationWith,
  startConversationAbout,
  startedFrom
}: {
  route: WorkspaceRoute;
  docked: boolean;
  dock: WorkspaceDock;
  chrome: ReturnType<typeof useWorkspaceChromeState>;
  draftController: ReturnType<typeof useWorkspaceDraftController>;
  config: SafeConfig | undefined;
  activeAgentName: string | undefined;
  openWorkspace: CollaborationWorkspaceModel["activeCollaborationWorkspace"];
  collaborationWorkspaceId: string | undefined;
  platformContext: PlatformContext | undefined;
  user: ApiUser | undefined;
  locale: LocaleCode;
  /** The run of the conversation the dock holds goes. */
  running: boolean;
  setNotice: (message: string | undefined) => void;
  setNewConversationAgentName: (agentName: string | undefined) => void;
  startPrivateConversationWith: ConversationActions["startPrivateConversationWith"];
  startConversationAbout: ConversationActions["startConversationAbout"];
  /** Tells where a conversation was started from, so its agent's opens move the person on. */
  startedFrom: (conversationId: string, from: string) => void;
}) {
  // A first save creates only in a conversation of the person's own. Where the open workspace
  // starts conversations its members read, a New button makes a private one first (E3).
  const ownConversations =
    openWorkspace !== undefined &&
    (openWorkspace.kind === "personal" ||
      openWorkspace.defaultConversationVisibility === "private");
  const buildingAgentName =
    openWorkspace === undefined
      ? undefined
      : buildingAgentNameFor(config?.agents ?? [], activeAgentName);
  // The list page a New button opened the dock on, until the dock's first message is sent.
  const stay = useWorkspaceStay();
  const newStartedFrom = useRef<{ stayKey: string; from: string } | undefined>(undefined);
  // Where the page on screen builds, as Studio offers it: the owner it is set to.
  const [creationScope, offerCreationScope] = useState<DockCreationScope | undefined>();
  const buildWorkspace = creationScope?.owner === "workspace" ? creationScope : undefined;

  /**
   * Building with the agent: the dock opens on the page with a new conversation with an agent
   * that builds assets and this text in its composer, from a kind's brief, the empty list's offer
   * or "Chat" on a new asset's page. Nothing is created: the agent's first save creates the asset
   * and takes the person to its page. Without a text the composer keeps what was typed.
   */
  function startBuilding(prompt: string | undefined) {
    if (buildingAgentName === undefined) {
      return;
    }
    setNewConversationAgentName(buildingAgentName);
    const from = workspaceRoutePath(route);
    // Studio set to another workspace than the open one builds there: the conversation is made
    // in it, private, so what its first save creates belongs to that workspace.
    const elsewhere =
      buildWorkspace !== undefined && buildWorkspace.workspaceId !== collaborationWorkspaceId
        ? buildWorkspace.workspaceId
        : undefined;
    // Studio set to "Instance": the conversation is made with that target, so its first save
    // creates an agent, skill or guardrail for the instance, where the person may, and is
    // refused where not (studio-chat-entry.md, section 4a). The target is set only here.
    const forInstance = creationScope?.owner === "instance";
    if (!ownConversations || elsewhere !== undefined || forInstance) {
      // The members would read a new conversation here: the build starts in a private one.
      startPrivateConversationWith(prompt ?? "", true, {
        ...(elsewhere === undefined ? {} : { workspaceId: elsewhere }),
        ...(forInstance ? { creationTarget: "instance" as const } : {})
      })
        .then((conversationId) => startedFrom(conversationId, from))
        .catch(() =>
          setNotice(createTranslationContext(locale).t("conversationPrivateStartFailed"))
        );
      return;
    }
    if (prompt === "") {
      draftController.startOver({ conversationId: undefined }, { empty: true });
    } else if (prompt !== undefined) {
      draftController.setDraft({ conversationId: undefined }, prompt);
    }
    newStartedFrom.current = { stayKey: stay.key, from };
    dock.show(undefined);
    setNotice(undefined);
    chrome.requestComposerFocus();
  }
  const buildWithAgent = buildingAgentName === undefined ? undefined : startBuilding;
  const editWithAgent = editWithBuildingAgent(
    buildingAgentName,
    setNewConversationAgentName,
    (subject, workspaceId, options) =>
      startConversationAbout(subject, undefined, workspaceId, options)
  );
  // The kind a new conversation in the dock builds, and where what it creates will belong: the
  // workspace Studio is set to, else the open one.
  const dockKind = docked
    ? dockBuildKind(
        route,
        config?.agents.find((agent) => agent.name === activeAgentName)?.buildsAssets === true
      )
    : undefined;
  const dockTarget =
    dockKind === undefined || (openWorkspace === undefined && buildWorkspace === undefined)
      ? undefined
      : dockCreationTarget({
          kind: dockKind,
          owners: platformContext?.kinds.find((kind) => kind.kind === dockKind)?.owners,
          ...(creationScope?.owner === "instance"
            ? { instance: { mayCreate: creationScope.mayCreate } }
            : {}),
          workspaceName:
            buildWorkspace?.workspaceName ??
            (openWorkspace === undefined
              ? undefined
              : collaborationWorkspaceDisplayName(
                  openWorkspace,
                  user?.displayLabel || user?.email || undefined,
                  createTranslationContext(locale).t
                ))
        });
  // What the page on screen offers the chat: a conversation about its asset, or one that builds
  // a new one. The page head's "Chat" and the dock's "New chat" ask it first.
  const [pageChat, offerPageChat] = useState<DockPageChat | undefined>();
  /** An empty dock with the agent that builds, where one is offered, else the chosen agent. */
  function openFreshDock({ keepTyped }: { keepTyped: boolean }) {
    if (buildingAgentName !== undefined && stay.record === undefined) {
      startBuilding(keepTyped ? undefined : "");
      return;
    }
    if (!keepTyped) draftController.startOver({ conversationId: undefined });
    dock.show(undefined);
    setNotice(undefined);
    chrome.requestComposerFocus();
  }
  /**
   * The page head's "Chat": a conversation whose answer still runs comes back first; then the
   * page's own conversation, about its asset or its record; then the dock's last one; else an
   * empty dock.
   */
  function openChat() {
    if (dock.open) return;
    if (dock.conversationId !== undefined && running) {
      dock.reopen();
    } else if (pageChat !== undefined) {
      pageChat
        .start({ fresh: false })
        .then((started) => {
          if (started === false) openLastDock();
        })
        .catch(() => undefined);
    } else {
      openLastDock();
    }
  }
  function openLastDock() {
    if (stay.record !== undefined) {
      // The dock looks for the last chat about the record, and starts one where there is none.
      dock.reopen();
      setNotice(undefined);
      chrome.requestComposerFocus();
    } else if (dock.last !== undefined) {
      dock.reopen();
    } else {
      openFreshDock({ keepTyped: true });
    }
  }
  /** The dock's "New chat": a new conversation for the page, never the one it holds. */
  function newChat() {
    if (pageChat !== undefined) {
      pageChat.start({ fresh: true }).catch(() => undefined);
    } else {
      openFreshDock({ keepTyped: false });
    }
  }

  return {
    buildingAgentName,
    buildWithAgent,
    editWithAgent,
    dockKind,
    dockTarget,
    /**
     * The list page a New button opened the dock on, once: the dock's first message takes it,
     * so the list stays where the opens of that run move on.
     */
    takeNewStartedFrom: () => {
      const started = newStartedFrom.current;
      newStartedFrom.current = undefined;
      return started?.stayKey === stay.key ? started.from : undefined;
    },
    dockChat: {
      open: openChat,
      newChat,
      builds: buildingAgentName !== undefined,
      startPageChat:
        pageChat === undefined
          ? undefined
          : () => {
              pageChat.start({ fresh: true }).catch(() => undefined);
            },
      offerPageChat,
      offerCreationScope
    }
  };
}
