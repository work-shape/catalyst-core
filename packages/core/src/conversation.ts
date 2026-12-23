import type {
  conversationCreationTargetSchema,
  ConversationRecordRef,
  conversationPersonSchema,
  conversationShareCandidateSchema,
  conversationSubjectSchema,
  conversationUserStateSchema
} from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import type { Narrowed } from "./wire";
import {
  CHAT_MESSAGE_ROLES,
  CONFIG_ASSET_KINDS,
  CONVERSATION_KINDS,
  CONVERSATION_VISIBILITIES,
  type PersonalConnectionsSetting
} from "@work-shape/catalyst-asset-schemas";
import type { ActiveRunSummary, AgentRunProjection } from "./agent-runtime";
import type { AssetScope } from "./asset-kinds";
import type { SkillResourceConfig } from "./config";
import type { AgentRunWriteFence, AuthenticatedUser } from "./identity";
import type {
  AgentRunId,
  ClientInstanceId,
  CollaborationWorkspaceId,
  ConversationId,
  MessageId,
  UserId
} from "./ids";
import type { JsonObject, JsonValue } from "./json";
import type { StorePage } from "./paging";
import type {
  ConversationPrivatePart,
  PrivatePartDecision,
  PrivatePartReader,
  PrivatePartSummary
} from "./private-parts";
import type { ISODateString } from "./time";

export type { ConversationRecordRef };

export type ConversationStatus = "active" | "deleted" | "retention_expired";

/**
 * A `chat` conversation is one a person has. A `run_thread` holds the transcript of a Child
 * Agent Run: a subagent's thread belongs to its root conversation and is read through it.
 */
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

/** `private` restricts a Conversation in a Shared Workspace to the user who created it. */
export type ConversationVisibility = (typeof CONVERSATION_VISIBILITIES)[number];

/**
 * Who a workspace Conversation listing is for. `viewer` hides other users' private
 * Conversations and Conversations without messages, except the viewer's own while they still
 * hold draft attachments; `author` lists only the user's own private ones, for a holder of a
 * bundle who is no member; `lifecycle` is for retention and deletion workflows that
 * must see every row.
 */
export type ConversationListScope =
  { kind: "viewer" | "author"; userId: string } | { kind: "lifecycle" };

/**
 * The asset a conversation is about, by its kind and its name, such as a Workflow whose draft
 * the agent edits. It is set when the conversation is created from the asset's page, and by
 * the server when the agent opens another asset of the conversation's workspace in it with
 * `platform.assets.open`: one subject at a time, the last one opened wins. An asset of the
 * instance becomes the subject only by the person's step, never by the agent's open. The tools
 * that check and save a draft reach this asset and no other, whatever a model names.
 */
export type ConversationSubject = z.infer<typeof conversationSubjectSchema>;

/**
 * What the conversations of an instance are offered beyond what their agent's definition
 * lists. An agent whose definition lists the platform's tools gets those it lists, the
 * orientation on the platform and the skills the platform ships for it; every other agent gets
 * none of them. Where Pages exist, every agent gets what builds one.
 */
export interface ConversationOffer {
  /** Lazy so tool discovery never reads the record. Missing on an ordinary chat. */
  readRecordText?: () => Promise<string | undefined>;
  /**
   * The asset the conversation is about when the run starts: what its agent is told before
   * the first turn. Missing on a conversation about none yet.
   */
  subject?: ConversationSubject;
  toolNames: readonly string[];
  /**
   * The skills that ship with the platform and are offered here, and those the chat's project
   * attaches (PRJ-7), by name. They are stored skills like any other and read from the store:
   * a skill a release no longer ships is offered nowhere.
   */
  skillNames: readonly string[];
  /**
   * The skills of the run's person that they switched on for their own chats (SCOPE-MYCHATS),
   * by name: read-only, like the agent's own. Only a run its owner started themself in a chat,
   * as the stored run records it, gets them; another member's run, a subagent, a Workflow step
   * and a run started with a key get none, and the agent's definition stays as it is.
   */
  personalSkillNames?: readonly string[];
  /**
   * How the platform works, as a section of the system prompt. Only an agent that holds the
   * platform's tools is told it.
   */
  orientation?: string;
  /**
   * Tools the agent's definition lists that the person of the run may not call, such as
   * `mail.send` without `mail_sender.use` on its sender: they are not offered to the model.
   * Each call is still decided on its own.
   */
  withheldToolNames?: readonly string[];
  /**
   * Tools the agent's definition lists that no call of this run may make: a tool of a person's
   * own MCP server the run is not offered (PMCP-4). They are withheld as well.
   */
  refusedToolNames?: readonly string[];
  /**
   * The folder of the project the chat is in, as a section of the system prompt (PRJ-2): how
   * the agent reaches it and which files it holds, never their content. Only where the person
   * of the run reads the project.
   */
  projectFolder?: string;
  /**
   * The Knowledge Bases the chat's project attaches that this run may search beside its agent's
   * own (PRJ-8): only those every reader of the chat may use, and the person's own only in a
   * chat they alone read. Each search still asks the person's `knowledge_base.use`.
   */
  knowledgeBases?: readonly string[];
  /**
   * The run is offered its sender's own Connections in a chat others read (SPC-3): what they
   * bring back, and everything after it, is shown to the sender alone until they share it.
   */
  privateParts?: true;
}

/** The release skill containing this instance's product documentation. */
export const PLATFORM_DOCS_SKILL_NAME = "platform-docs";

/**
 * A skill that ships with the platform's code. When the API process starts, the release seed
 * stores it as a read-only skill of origin `release`, and a later release replaces it.
 */
export interface ShippedSkill {
  name: string;
  title: string;
  description: string;
  content: string;
  /** The files under the skill's folder, such as `references/<page>.md`, read through `read_skill`. */
  resources?: readonly SkillResourceConfig[];
  /** The key of the interface's icon registry that marks the skill in lists. */
  icon: string;
  /** The sentence for people that completes "Knows how to". */
  summary?: string;
  /**
   * The tools the skill has the agent call. It ships only where the instance has every one of
   * them, so the switch of the module or the setting that owns them decides it; without a list
   * it ships everywhere.
   */
  tools?: readonly string[];
}

export interface ConversationOfferSource {
  /** Nothing where the conversation is gone. */
  offerOf(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    /** The tools the agent's own definition lists: they decide whether it holds the platform's. */
    agentToolNames: readonly string[];
    /**
     * Whether the agent lets its person's own MCP servers in (`ownServers`, PMCP-4). Only `true`
     * offers them: a caller that does not say offers none.
     */
    agentOwnServers?: boolean;
    /**
     * Which of the person's own connected Connections the agent lets in (`personalConnections`,
     * PCONN-FOLLOW), `all` where the agent leaves it unset. A caller that does not say offers
     * none.
     */
    agentPersonalConnections?: PersonalConnectionsSetting;
    /** The person the run acts for; the tools they may not call are withheld. */
    user?: AuthenticatedUser;
    /**
     * The run the offer is for. Only with it, and only for a run of `user`'s own, are the
     * person's own skills offered.
     */
    runId?: AgentRunId;
  }): Promise<ConversationOffer | undefined>;
  /**
   * The instructions of the project a run's chat is in (PRJ-3): its `AGENTS.md`, read once at
   * the run's start and recorded on the run with its version. A run that goes on after a pause
   * takes the version it recorded. Nothing where the chat is in no project, the person of the
   * run is outside the project's audience, or the run is a Workflow step's.
   */
  projectInstructionsOf?(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    user?: AuthenticatedUser;
    runId: AgentRunId;
  }): Promise<ProjectInstructions | undefined>;
  /**
   * The skills of the agent a Workflow's agent step names (AW-3), at the revision its run
   * recorded: what `read_skill` and a workspace's `/skills` serve that run. None for any other
   * run.
   */
  workflowAgentSkillNames?(input: {
    clientInstanceId: ClientInstanceId;
    runId: AgentRunId;
  }): Promise<readonly string[]>;
}

/** The instructions of a project as a run takes them into its system message (PRJ-3). */
export interface ProjectInstructions {
  projectId: string;
  /** The project's title, named in the sentence that opens them. */
  title: string;
  /** The version of `AGENTS.md` the run took. */
  version: number;
  /** At most `PROJECT_INSTRUCTIONS_MAX_CHARS` characters. */
  text: string;
  /** The file is longer, and its end was left out. */
  truncated: boolean;
}

/**
 * The prefix of the tools on the platform's assets. The server offers them to an agent whose
 * definition lists them. Only `platform.assets.open` moves what the
 * conversation is about; the check and the save reach that asset and no other.
 */
export const SUBJECT_TOOL_PREFIX = "platform.assets.";

/** The tool that renames the conversation it is called in: `conversations.rename` for an agent. */
export const CONVERSATION_RENAME_TOOL_NAME = "platform.conversations.rename";

/**
 * Where the assets a conversation's first saves create belong, where it is not the rule of
 * WS-OWN-1a: `instance` for a conversation started under Studio's scope "Instance". Set only
 * when the conversation is created, and never changed (studio-chat-entry.md, section 4a).
 */
export type ConversationCreationTarget = z.infer<typeof conversationCreationTargetSchema>;

/**
 * The kinds a conversation with the target `instance` creates for the instance. Every other
 * kind, such as a Data Store or a Workflow, keeps the rule of its owners.
 */
export const INSTANCE_TARGET_KINDS: readonly string[] = [...CONFIG_ASSET_KINDS, "guardrail"];

export interface Conversation {
  id: ConversationId;
  clientInstanceId: ClientInstanceId;
  kind: ConversationKind;
  /** Of a subagent's run thread: the chat conversation it belongs to. */
  parentConversationId?: ConversationId;
  collaborationWorkspaceId: CollaborationWorkspaceId;
  createdByUserId: string;
  createdByExternalUserId: string;
  /**
   * The personal API key that created it (RUN-OUT), set when it is created and never changed.
   * A key reaches no other conversation. Absent on one a person created in a session.
   */
  createdByKeyId?: string;
  visibility: ConversationVisibility;
  /** First personal call; permanent even when that call fails. */
  personalDataAt?: ISODateString;
  title: string;
  status: ConversationStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  retainedUntil: ISODateString;
  deletedAt?: ISODateString;
  /** The asset the conversation is about. Missing on a conversation about none. */
  subject?: ConversationSubject;
  readonly recordRef?: ConversationRecordRef;
  /** Resolved for the current reader only. Never stored on the conversation. */
  recordTitle?: string;
  recordPage?: string;
  /** Where its first saves create an agent, skill or guardrail. Missing: the workspace's rule. */
  creationTarget?: ConversationCreationTarget;
  /**
   * The id of the project of its workspace it is in (PRJ-1). Its readers are then the
   * project's audience, and its `visibility` matches that audience.
   */
  projectId?: string;
  /**
   * The people its creator named (CHAT-SHARE), in the order they were named: each reads and
   * writes in it while a member of its workspace. Only a private chat outside any project has
   * any. A subagent's run thread carries those of its root, which it is read through.
   */
  people: ConversationPerson[];
  /**
   * The creator's name as the instance holds it now, on a chat that names people: its other
   * readers see who started it and who wrote each turn. Missing on every other conversation.
   */
  createdByDisplayLabel?: string;
}

/** A person the creator of a private chat named: they read and write in it (CHAT-SHARE). */
export type ConversationPerson = z.infer<typeof conversationPersonSchema>;

/**
 * Names a person on a private chat under its row lock, after the server checked the person's
 * rights on what the chat reads. `checked` is what it checked: a Data Store or a subject the
 * chat holds beyond it under the lock refuses with `share_checks_changed`.
 */
export interface AddConversationPersonInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  userId: string;
  addedByUserId: string;
  addedAt: ISODateString;
  checked: { dataStoreAssetIds: readonly string[]; subject?: ConversationSubject };
}

/**
 * A person a chat's creator may name, as the share picker offers them: one the creator knows
 * from the workspace, or one a search of two letters or more found on the instance by name or
 * by the whole address (CHAT-SHARE-6). Never a list of members or of the instance.
 */
export type ConversationShareCandidate = z.infer<typeof conversationShareCandidateSchema>;

export interface ConversationListItem extends Conversation {
  latestMessageAt?: ISODateString;
  activeRun?: ActiveRunSummary;
  unread?: boolean;
  lastViewedAt?: ISODateString;
}

/**
 * A chat shared with a person from a workspace they hold no membership of (CHAT-SHARE-6b): the
 * chat as its readers see it, and the workspace's name, which is all they see of it.
 */
export interface SharedFromOutsideListItem extends ConversationListItem {
  workspaceName: string;
}

export type ChatMessageRole = (typeof CHAT_MESSAGE_ROLES)[number];

export interface ChatMessage {
  id: MessageId;
  conversationId: ConversationId;
  clientInstanceId: ClientInstanceId;
  role: ChatMessageRole;
  text: string;
  createdAt: ISODateString;
  metadata?: JsonObject;
  /**
   * Who sent a person's message, with their name as the instance holds it now, in a chat more
   * than one person reads (`chatReadByMany`) or more than one person wrote in (SPC-1): so a
   * turn of someone who left or was removed never reads as another's. Missing everywhere else.
   */
  author?: MessageAuthor;
  /** The private part of a run the message belongs to (SPC-3, `messagesInView`). */
  privatePartId?: string;
}

/** The sender of a person's message: their id and name. */
export interface MessageAuthor {
  userId: string;
  displayLabel: string;
}

export type ConversationUserState = Narrowed<
  z.infer<typeof conversationUserStateSchema>,
  {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    lastReadMessageId?: MessageId;
    lastReadRunId?: AgentRunId;
  }
>;

export interface ConversationThreadSnapshot {
  /** Effective root personal-data restriction; absent on older servers. */
  personalData?: boolean;
  followUps?: import("./follow-ups").ConversationFollowUp[];
  conversation: Conversation;
  messages: ChatMessage[];
  completedRunProjections?: Record<string, AgentRunProjection>;
  /** The private parts of its runs, oldest first, as `PrivatePartSummary` (SPC-3). */
  privateParts?: PrivatePartSummary[];
  activeRun?: {
    run: ActiveRunSummary;
    projection: AgentRunProjection;
  };
  /** The agent of each run the conversation held, oldest first, by the message that started it. */
  runAgents?: { inputMessageId: MessageId; agentName: string }[];
  userState: ConversationUserState;
  serverTime: ISODateString;
}

export interface CreateConversationInput {
  clientInstanceId: ClientInstanceId;
  collaborationWorkspaceId: CollaborationWorkspaceId;
  createdByUserId: string;
  createdByExternalUserId: string;
  /** The personal API key that creates it, where one does (RUN-OUT). */
  createdByKeyId?: string;
  visibility: ConversationVisibility;
  title: string;
  retainedUntil: ISODateString;
  recordRef?: ConversationRecordRef;
  subject?: ConversationSubject;
  creationTarget?: ConversationCreationTarget;
  /**
   * A project of the same workspace. The store refuses one of another workspace, or one that
   * is not active, under the same transaction.
   */
  projectId?: string;
}

export interface CreateMessageInput {
  id?: MessageId;
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  role: ChatMessageRole;
  text: string;
  metadata?: JsonObject;
  /** The person who sent it, on a person's message (SPC-1). */
  authorUserId?: string;
}

export interface AppendAssistantMessageInput {
  id?: MessageId;
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  text: string;
  metadata?: JsonObject;
  /** A refused resume ends its waiting calls in the same transaction as the final answer. */
  cancelWaitingCalls?: true;
  /** Where the conversation's history starts for this provider: kept after a compaction. */
  providerContinuation?: {
    providerId: string;
    state: JsonValue;
  };
  /** The continuation the run ended with, given with its last message: see `ModelProviderTurnContinuation`. */
  turnContinuation?: {
    providerId: string;
    model: string;
    state: JsonValue;
  };
}

export interface UpdateConversationTitleInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  title: string;
  updatedAt: ISODateString;
}

export interface SetConversationSubjectInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  subject: ConversationSubject;
}

/**
 * A Data Store a person added to a conversation for reading (STORE-USE-1): beside the subject,
 * the agents of the conversation are offered its read tools. The row grants nothing: every call
 * still asks the person's `data_store.read`.
 */
export interface ConversationDataStore {
  assetId: string;
  name: string;
  scope: AssetScope;
  addedByUserId: string;
  addedAt: ISODateString;
}

export interface AddConversationDataStoreInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  assetId: string;
  addedByUserId: string;
  addedAt: ISODateString;
}

/**
 * An asset the agent of a conversation created (BUILD-ALL-1): the conversation may keep saving
 * its draft beside its subject. `revision` is the revision the create wrote.
 */
export interface ConversationCreatedAssetInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  assetId: string;
  revision: number;
  createdAt: ISODateString;
}

export interface ReplaceConversationTitleInput extends UpdateConversationTitleInput {
  /** The title the caller read. Another title by now means someone else wrote one. */
  expectedTitle: string;
}

export interface MoveConversationInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  fromCollaborationWorkspaceId: CollaborationWorkspaceId;
  toCollaborationWorkspaceId: CollaborationWorkspaceId;
  visibility: ConversationVisibility;
}

/**
 * Puts an active chat Conversation into a project of its own workspace, or takes it out with
 * `projectId: null`, and sets its visibility, in one statement under its row lock.
 */
export interface SetConversationProjectInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  /** The project the caller checked the Conversation in; another one by now is a conflict. */
  expectedProjectId: string | null;
  projectId: string | null;
  visibility: ConversationVisibility;
}

export interface ConversationStore extends ConversationHistoryStore {
  createConversation(input: CreateConversationInput): Promise<Conversation>;
  getConversation(
    clientInstanceId: ClientInstanceId,
    conversationId: ConversationId
  ): Promise<Conversation | undefined>;
  listConversationsForWorkspace(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    scope: ConversationListScope;
    /** Keeps the conversations whose title contains this text, without regard to case. */
    titleQuery?: string;
    recordRef?: ConversationRecordRef;
    excludeRecordChats?: boolean;
    /** Keeps the conversations of this project. */
    projectId?: string;
    page?: StorePage;
  }): Promise<Conversation[]>;
  /**
   * The same page as `listConversationsForWorkspace`, each Conversation with the summary of
   * its active run, read in one statement.
   */
  listConversationsWithActiveRun(
    input: Parameters<ConversationStore["listConversationsForWorkspace"]>[0]
  ): Promise<ConversationListItem[]>;
  /**
   * The chats that name the person from workspaces they hold no membership of, latest activity
   * first (CHAT-SHARE-6b). Nothing else of those workspaces: a chat that does not name them is
   * never in it, whoever else reads it.
   */
  listConversationsSharedFromOutside(input: {
    clientInstanceId: ClientInstanceId;
    userId: string;
    /** Keeps the chats whose title contains this text, without regard to case. */
    titleQuery?: string;
    page?: StorePage;
  }): Promise<SharedFromOutsideListItem[]>;
  /** Lifecycle only: every active private Conversation the user created, in any workspace. */
  listPrivateConversationsCreatedByUser(input: {
    clientInstanceId: ClientInstanceId;
    userId: string;
  }): Promise<Conversation[]>;
  /**
   * Opens the run's private part (SPC-3) in an active chat, or answers the one it has: a run
   * has at most one. Its messages and events from then on carry it. Refused where the run is
   * not its owner's going run in this chat.
   */
  openPrivatePart(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    runId: AgentRunId;
    ownerUserId: string;
  }): Promise<ConversationPrivatePart>;
  /** The run's private part, whatever became of it. */
  getRunPrivatePart(input: {
    clientInstanceId: ClientInstanceId;
    runId: AgentRunId;
  }): Promise<ConversationPrivatePart | undefined>;
  /** The private parts of a conversation's runs, oldest first, with their senders' names. */
  listPrivateParts(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ConversationPrivatePart[]>;
  /**
   * The sender's one decision on their pending part, under the conversation's row lock and a
   * compare-and-swap on its state: shared, or discarded with every message row, run event and
   * provider continuation built over it deleted in the same transaction. Either drops the
   * conversation's provider continuations, built over a view that no longer holds. Refused with
   * `private_part_decided` where it is decided already or another person's, and while its run
   * goes. Audited with the sender as actor.
   */
  decidePrivatePart(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    partId: string;
    userId: string;
    decision: PrivatePartDecision;
  }): Promise<ConversationPrivatePart>;
  /** Locks and rechecks owner-only readership before marking. Never clears or replaces the mark. */
  markPersonalData(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    userId: string;
    at: ISODateString;
  }): Promise<void>;
  /**
   * Moves to another workspace; the Conversation leaves its project and keeps its visibility.
   * Its named people lose it in the same transaction: `peopleRemoved` names them.
   */
  moveConversation(
    input: MoveConversationInput
  ): Promise<Conversation & { peopleRemoved: readonly string[] }>;
  /**
   * Names a person on an active private chat of a Shared Workspace outside any project, under
   * its row lock (CHAT-SHARE): the personal-data mark refuses it, as a share first refuses the
   * personal call; so do a project, a Data Store or a subject beyond `checked`, the limit, and
   * a person who is not active on the instance or is its creator. The person's row, and their
   * membership where they hold one, are held until the row is in. `added` is false where the
   * person was named already; `outside` says they are no member of the chat's workspace
   * (CHAT-SHARE-6).
   */
  addConversationPerson(
    input: AddConversationPersonInput
  ): Promise<{ added: boolean; outside: boolean; conversation: Conversation }>;
  /**
   * Takes a person off a chat under its row lock, refused with `person_run_active` while a run
   * of theirs goes. False where they were not named.
   */
  removeConversationPerson(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    userId: string;
  }): Promise<boolean>;
  /**
   * Takes a person off every chat of a workspace, or of every workspace, as their membership
   * ends there. Answers the chats they lost. Called in the transaction that ends it.
   */
  removePersonFromWorkspaceConversations(input: {
    clientInstanceId: ClientInstanceId;
    userId: string;
    collaborationWorkspaceId?: CollaborationWorkspaceId;
  }): Promise<ConversationId[]>;
  /**
   * The people the chat's creator may name, active people only, the creator's likely ones
   * first: those they named on a chat of this workspace most recently, then those who most
   * recently sent a message in a chat of it the creator reads. With a `query` of one letter,
   * those of them whose name or address starts with it. From two letters also the active people
   * of the instance whose name or a word of it starts with it, members of the workspace first,
   * and the person whose whole address it is (CHAT-SHARE-6).
   */
  listShareCandidates(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    creatorUserId: string;
    query?: string;
    limit: number;
  }): Promise<ConversationShareCandidate[]>;
  /**
   * Refuses with `CONFLICT` a Conversation that is not active or whose project changed, and
   * with `NOT_FOUND` a project that is not active in the Conversation's workspace.
   */
  setConversationProject(input: SetConversationProjectInput): Promise<Conversation>;
  /** A title a person or their agent gives. The title job replaces none it has written. */
  updateConversationTitle(input: UpdateConversationTitleInput): Promise<Conversation>;
  /**
   * Writes the title only while the conversation still carries `expectedTitle` and no person or
   * agent has given it one, in one statement. False otherwise, or when it is not active.
   */
  replaceConversationTitle(input: ReplaceConversationTitleInput): Promise<boolean>;
  /**
   * Makes `subject` what an active conversation is about, in place of what it was about.
   * Leaves its time of change alone: a subject is no message. Nothing when the conversation
   * is not active.
   */
  setConversationSubject(input: SetConversationSubjectInput): Promise<Conversation | undefined>;
  /**
   * Adds a Data Store to an active conversation for reading. False when it was there already
   * or the conversation is not active; the first row keeps who added it and when.
   */
  addConversationDataStore(input: AddConversationDataStoreInput): Promise<boolean>;
  /** The active Data Stores added to the conversation, oldest first. */
  listConversationDataStores(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ConversationDataStore[]>;
  /** Notes that the conversation created the asset. A second note of it changes nothing. */
  recordCreatedAsset(input: ConversationCreatedAssetInput): Promise<void>;
  /**
   * Whether the conversation created the active asset of `kind` and `name`, and nobody deleted
   * it or created it anew since: an asset made again under the name is another one.
   */
  createdAsset(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    kind: string;
    name: string;
  }): Promise<boolean>;
  /**
   * Deletes an active Conversation. With `inCollaborationWorkspaceId` only while it is in
   * that workspace: one that was moved away meanwhile is answered as not available.
   */
  deleteConversation(input: {
    /** Discard only this person's unused draft; refuse when it has any content. */
    discardEmptyByUserId?: UserId;
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    deletedAt: ISODateString;
    inCollaborationWorkspaceId?: CollaborationWorkspaceId;
  }): Promise<Conversation>;
}

export type ConversationExpiryReason = "retention_due" | "abandoned_draft";

export type ExpireConversationResult =
  | { status: "expired"; conversation: Conversation; reason: ConversationExpiryReason }
  | { status: "not_expired" };

export interface ConversationRetentionStore {
  /**
   * Active Conversations to expire. With `now`, the ones whose retention is due. With
   * `abandonedBefore`, the ones that hold no messages and no draft attachments and were last
   * touched at or before that time. Each criterion applies only when given. A Conversation
   * with an agent run in progress is left for a later pass.
   */
  listExpiredConversations(input: {
    clientInstanceId: ClientInstanceId;
    now?: ISODateString;
    abandonedBefore?: ISODateString;
    limit: number;
  }): Promise<Conversation[]>;
  /**
   * Expires the Conversation only if it meets the criteria of `listExpiredConversations` at the
   * moment its row is locked. An earlier read is never trusted: a message or upload accepted in
   * between leaves the Conversation `not_expired` and nothing is deleted.
   */
  expireConversation(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    expiredAt: ISODateString;
    now?: ISODateString;
    abandonedBefore?: ISODateString;
  }): Promise<ExpireConversationResult>;
}

export interface ConversationHistoryReader {
  listMessages(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    /** A transcript copy for other readers: atomically refuse personal data before reading. */
    forSharing?: true;
    /**
     * Who reads, for the rows of private parts (SPC-3, `messagesInView`). Without it the
     * messages are as everyone reads them: no part's content but a shared part's answer.
     */
    reader?: PrivatePartReader;
  }): Promise<ChatMessage[]>;
  listRecentMessages(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    limit: number;
    /** As `listMessages`. */
    reader?: PrivatePartReader;
  }): Promise<ChatMessage[]>;
}

export interface ConversationHistoryStore extends ConversationHistoryReader {
  appendMessage(input: CreateMessageInput): Promise<ChatMessage>;
  appendAssistantMessage(input: AppendAssistantMessageInput): Promise<ChatMessage>;
}

export interface ModelProviderContinuationCheckpoint {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  providerId: string;
  state: JsonValue;
  sourceMessageId: MessageId;
  updatedAt: ISODateString;
}

/**
 * The provider continuation the last finished run of a conversation ended with, on one provider
 * and model: opaque, such as the encrypted reasoning of its steps. The next run on the same model
 * starts from it, so its request repeats the last one's and the provider's prompt cache holds.
 * Stored with the run's last message and gone with it or the conversation.
 */
export interface ModelProviderTurnContinuation {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  providerId: string;
  model: string;
  state: JsonValue;
  sourceMessageId: MessageId;
  updatedAt: ISODateString;
}

export interface ModelProviderContinuationStore {
  getModelProviderContinuation(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    providerId: string;
  }): Promise<ModelProviderContinuationCheckpoint | undefined>;
  getModelProviderTurnContinuation(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    providerId: string;
  }): Promise<ModelProviderTurnContinuation | undefined>;
  /**
   * Drops the continuations a provider cannot accept, the checkpoint and the turn's; the
   * conversation goes on from its history. With `keepCheckpoint` only the turn's goes: the
   * conversation goes on from its compaction checkpoint.
   */
  deleteModelProviderContinuation(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    providerId: string;
    keepCheckpoint?: boolean;
    /** Given when an Agent Run drops it: refused once the run lost its lease. */
    runFence?: AgentRunWriteFence;
  }): Promise<void>;
}
