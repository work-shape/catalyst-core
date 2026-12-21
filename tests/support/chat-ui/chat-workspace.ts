export {
  useUnreadableDockConversation,
  useWorkspaceDock
} from "../../../packages/chat-ui/src/chat/workspace/use-workspace-dock";
export {
  readLastDockConversation,
  storeLastDockConversation
} from "../../../packages/chat-ui/src/chat/workspace/dock-last";

export {
  useStayIn,
  WorkspaceStayContext
} from "../../../packages/chat-ui/src/chat/workspace/workspace-stay";
export { WorkspaceDraftsProvider } from "../../../packages/chat-ui/src/chat/workspace/workspace-drafts";
export {
  chosenLocale,
  latestSavingLocale,
  savingLocaleFilters
} from "../../../packages/chat-ui/src/chat/workspace/account-locale";
export {
  agentModelSelection,
  type AgentSelectableModel,
  conversationModelPicks,
  modelReasoningEffortSelection
} from "../../../packages/chat-ui/src/chat/workspace/agent-model-selection";
export {
  agentChipDisplayFor,
  agentPickerOptions
} from "../../../packages/chat-ui/src/chat/workspace/agent-selector";
export { ConversationPalette } from "../../../packages/chat-ui/src/chat/workspace/conversation-palette";
export { ClientBrandingHeader } from "../../../packages/chat-ui/src/chat/workspace/client-branding";
export {
  addressDockConversation,
  clampDockWidth,
  dockConversationOfSearch,
  dockMotion,
  dockPlacement,
  searchWithDock
} from "../../../packages/chat-ui/src/chat/workspace/dock-state";
export {
  dockConversationToReuse,
  openConversationAbout
} from "../../../packages/chat-ui/src/chat/workspace/open-conversation-about";

export {
  createPrivateConversationWith,
  newConversationPrivacy
} from "../../../packages/chat-ui/src/chat/workspace/workspace-conversation-actions";
export {
  activeAgentNameFor,
  composerAgentFor,
  conversationAgentPickFor,
  isAbandonedDraftConversation,
  isOwnChat,
  terminalRunNotice,
  withRunUnderway,
  workspaceScopedConfigFor
} from "../../../packages/chat-ui/src/chat/workspace/workspace-chat-model";
export {
  ConfigCheckPanel,
  SessionCheckPanel,
  StagingBanner,
  WorkspaceChrome
} from "../../../packages/chat-ui/src/chat/workspace/workspace-chrome";
export {
  type RailSection,
  railSections,
  recentConversations,
  shownRailSections,
  WorkspaceRail
} from "../../../packages/chat-ui/src/chat/workspace/workspace-rail";
export {
  usageLimitBlockReason,
  usageNearNote
} from "../../../packages/chat-ui/src/chat/workspace/usage-limit-block";
export { workspaceSendBlock } from "../../../packages/chat-ui/src/chat/workspace/workspace-send-block";
export {
  WorkspaceUiStateProvider,
  useWorkspaceTheme
} from "../../../packages/chat-ui/src/chat/workspace/workspace-ui-state";
export { ClosedWorkspaceLinkBanner } from "../../../packages/chat-ui/src/chat/workspace/workspace-chrome";
export { attachedFilesTitle } from "../../../packages/chat-ui/src/chat/workspace/workspace-conversation-actions";
export { useConversationListRefresh } from "../../../packages/chat-ui/src/chat/workspace/use-conversation-list-refresh";
export {
  outsideReaderNote,
  RATE_LIMIT_CONTINUE_WAIT_MS,
  rateLimitContinueOffer,
  messageSenders,
  senderTags
} from "../../../packages/chat-ui/src/chat/workspace/workspace-chat-state";
export { runNoticeOf } from "../../../packages/chat-ui/src/chat/workspace/chat-model-run-stream";
export { createChatSend } from "../../../packages/chat-ui/src/chat/workspace/chat-model-send";
export { withStreamedRun } from "../../../packages/chat-ui/src/chat/workspace/chat-model-conversation-list";
