import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import {
  firstMessageToSend,
  type NewConversationDraft,
  type SentFirstMessage
} from "../assistant/product-run-transport";
import type { LocalUploadingAttachment } from "../assistant/assistant-composer";
import { useWorkspaceStay } from "./workspace-stay";

interface WorkspaceDraftTarget {
  /** Without one, the new chat of the page on screen: a record's, a project's or the workspace's. */
  conversationId: string | undefined;
  /** The workspace whose ordinary new chat it is instead. */
  newIn?: string | undefined;
}

interface MoveWorkspaceDraftInput {
  fromConversationId: string | undefined;
  toConversationId: string | undefined;
}

/** `uploadedAs` names the draft attachment a file became in the conversation of the upload. */
export type StagedFile = LocalUploadingAttachment & { file: File; uploadedAs?: string };

export interface CreatedConversation {
  id: string;
  collaborationWorkspaceId: string;
}

/** The first message of a new chat with files, from its send until the server took it. */
export interface FirstMessageUpload {
  /**
   * The conversation made for the files, until its message was submitted: a send that failed,
   * in its files or in its message, goes on in it.
   */
  conversation?: CreatedConversation | undefined;
  /** The key the conversation was made under, which is the one of the message. */
  key?: string | undefined;
  /** It was made for the person alone, as the draft chose then: no other choice goes to it. */
  startsPrivate?: boolean;
  /**
   * The start page was left for a conversation, or its workspace became known since: only the
   * same message, sent again under its key, still goes to the conversation.
   */
  left?: boolean;
  /** The send of the staged files on its way, which a second send joins. */
  send?: Promise<string | undefined> | undefined;
}

/** All there is of one draft: it is left, comes back and is sent as a whole. */
interface WorkspaceDraft {
  text: string;
  /** The conversation it starts is the person's alone: they chose to go on privately. */
  startsPrivate: boolean;
  /** Rises with every edit: an answer to a send ends the draft only as it was sent. */
  revision: number;
  /** How often it ended, so a composer that still shows its text lets go of it. */
  ends: number;
  /** The first message sent from it, whose key a repeated send takes again, and as of when. */
  sentFirstMessage?: (SentFirstMessage & { revision: number }) | undefined;
  /** The files of a new chat's first message, until the server took that message. */
  files: readonly StagedFile[];
  upload: FirstMessageUpload;
}

const EMPTY_DRAFT: WorkspaceDraft = {
  text: "",
  startsPrivate: false,
  revision: 0,
  ends: 0,
  files: [],
  upload: {}
};

const NEW_CHAT: WorkspaceDraftTarget = { conversationId: undefined };

/** What is left of a draft the server took, or the person dropped. */
function ended(draft: WorkspaceDraft): WorkspaceDraft {
  return {
    ...draft,
    text: "",
    startsPrivate: false,
    revision: draft.revision + 1,
    ends: draft.ends + 1
  };
}

interface WorkspaceDraftsContextValue {
  draftFor(target: WorkspaceDraftTarget): string;
  /** The person's edit, or a text put in its place. */
  setDraft(target: WorkspaceDraftTarget, value: string): void;
  /** Leaves a text that could not be sent, where nothing was typed meanwhile. */
  fillDraft(target: WorkspaceDraftTarget, value: string): void;
  startsPrivate(target: WorkspaceDraftTarget): boolean;
  /** The person goes on privately with what the draft holds. */
  startPrivately(target: WorkspaceDraftTarget): void;
  /**
   * "New chat": the private choice lives as long as its text. What was typed stays with its
   * choice, and where the text is emptied, or there is none, the choice goes with it.
   */
  startOver(target: WorkspaceDraftTarget, options?: { empty: boolean }): void;
  /** The draft goes out as the first message of a conversation: the key it is sent under. */
  firstMessageKey(target: WorkspaceDraftTarget, message: NewConversationDraft): string;
  /** The server took the first message sent under `key`: the draft ends as it was sent. */
  firstMessageAnswered(target: WorkspaceDraftTarget, key: string): void;
  /** The server took the draft as it was at `revision`: a later edit of it stays. */
  draftSent(target: WorkspaceDraftTarget, revision: number): void;
  moveDraft(input: MoveWorkspaceDraftInput): void;
  /** Changes the files of the new chat of this destination, wherever the person is by now. */
  changeFiles(change: (files: readonly StagedFile[]) => readonly StagedFile[]): void;
  /** Its files and their upload as they are now, also between two renders. */
  filesNow(): Pick<WorkspaceDraft, "files" | "upload" | "startsPrivate">;
  changeUpload(change: Partial<FirstMessageUpload>): void;
  whole(target: WorkspaceDraftTarget): WorkspaceDraft;
}

const WorkspaceDraftsContext = createContext<WorkspaceDraftsContextValue | undefined>(undefined);

export function WorkspaceDraftsProvider({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, WorkspaceDraft>>>({});
  // The drafts as they are now: a send and an answer can come before the render of an edit.
  const latest = useRef(drafts);
  // The draft of a new chat stays with its destination, whenever and from wherever it is written.
  const { newDraftKey } = useWorkspaceStay();

  const whole = useCallback(
    ({ conversationId, newIn }: WorkspaceDraftTarget) =>
      drafts[conversationId ?? newDraftKey(newIn)] ?? EMPTY_DRAFT,
    [drafts, newDraftKey]
  );

  const change = useCallback(
    (
      { conversationId, newIn }: WorkspaceDraftTarget,
      next: (draft: WorkspaceDraft) => WorkspaceDraft
    ) => {
      const key = conversationId ?? newDraftKey(newIn);
      const draft = latest.current[key] ?? EMPTY_DRAFT;
      const changed = next(draft);
      if (changed === draft) return;
      latest.current = { ...latest.current, [key]: changed };
      setDrafts(latest.current);
    },
    [newDraftKey]
  );

  const actions = useMemo(
    () => ({
      setDraft: (target: WorkspaceDraftTarget, text: string) =>
        change(target, (draft) =>
          draft.text === text ? draft : { ...draft, text, revision: draft.revision + 1 }
        ),
      fillDraft: (target: WorkspaceDraftTarget, text: string) =>
        change(target, (draft) =>
          draft.text === "" ? { ...draft, text, revision: draft.revision + 1 } : draft
        ),
      startPrivately: (target: WorkspaceDraftTarget) =>
        change(target, (draft) =>
          draft.startsPrivate
            ? draft
            : { ...draft, startsPrivate: true, revision: draft.revision + 1 }
        ),
      startOver: (target: WorkspaceDraftTarget, options?: { empty: boolean }) =>
        change(target, (draft) => {
          const holds = draft.text !== "" || draft.startsPrivate;
          const emptied = options?.empty === true || draft.text.trim() === "";
          return holds && emptied ? ended(draft) : draft;
        }),
      firstMessageKey: (target: WorkspaceDraftTarget, message: NewConversationDraft) => {
        let key = "";
        change(target, (draft) => {
          // The composer can be ahead of its last render, which writes the draft.
          const edited = draft.text.trim() !== message.text.trim();
          const revision = edited ? draft.revision + 1 : draft.revision;
          const sending = firstMessageToSend(draft.sentFirstMessage, message);
          key = sending.key;
          return {
            ...draft,
            text: edited ? message.text : draft.text,
            revision,
            sentFirstMessage: { ...sending, revision }
          };
        });
        return key;
      },
      firstMessageAnswered: (target: WorkspaceDraftTarget, key: string) =>
        change(target, (draft) => {
          const sent = draft.sentFirstMessage;
          if (sent?.key !== key) return draft;
          return {
            ...(sent.revision === draft.revision ? ended(draft) : draft),
            sentFirstMessage: { ...sent, answeredAt: sent.answeredAt ?? Date.now() }
          };
        }),
      draftSent: (target: WorkspaceDraftTarget, revision: number) =>
        change(target, (draft) => (draft.revision === revision ? ended(draft) : draft)),
      changeFiles: (next: (files: readonly StagedFile[]) => readonly StagedFile[]) =>
        change(NEW_CHAT, (draft) => ({ ...draft, files: next(draft.files) })),
      filesNow: () => latest.current[newDraftKey()] ?? EMPTY_DRAFT,
      changeUpload: (next: Partial<FirstMessageUpload>) =>
        change(NEW_CHAT, (draft) => ({ ...draft, upload: { ...draft.upload, ...next } })),
      moveDraft: ({ fromConversationId, toConversationId }: MoveWorkspaceDraftInput) => {
        const fromKey = fromConversationId ?? newDraftKey();
        const toKey = toConversationId ?? newDraftKey();
        if (fromKey === toKey) return;
        const from = latest.current[fromKey] ?? EMPTY_DRAFT;
        const to = latest.current[toKey] ?? EMPTY_DRAFT;
        if (from.text === "" && !from.startsPrivate) return;
        latest.current = {
          ...latest.current,
          [fromKey]: { ...from, text: "", startsPrivate: false, revision: from.revision + 1 },
          [toKey]: {
            ...to,
            text: from.text || to.text,
            // Whichever of the two was private: what they hold is never shown to more people.
            startsPrivate: from.startsPrivate || to.startsPrivate,
            revision: to.revision + 1
          }
        };
        setDrafts(latest.current);
      }
    }),
    [change, newDraftKey]
  );

  const value = useMemo<WorkspaceDraftsContextValue>(
    () => ({
      ...actions,
      whole,
      draftFor: (target) => whole(target).text,
      startsPrivate: (target) => whole(target).startsPrivate
    }),
    [actions, whole]
  );

  return (
    <WorkspaceDraftsContext.Provider value={value}>{children}</WorkspaceDraftsContext.Provider>
  );
}

export function useWorkspaceDraftController(): WorkspaceDraftsContextValue {
  const value = useContext(WorkspaceDraftsContext);
  if (!value) {
    throw new Error("useWorkspaceDraftController must be used within WorkspaceDraftsProvider");
  }
  return value;
}

/** The draft on screen, as it is in this render. */
export function useWorkspaceDraft(conversationId: string | undefined) {
  const { firstMessageAnswered, draftSent, firstMessageKey, setDraft, whole } =
    useWorkspaceDraftController();
  const { text, revision, ends } = whole({ conversationId });
  return useMemo(
    () => ({
      draft: text,
      draftEnds: ends,
      setDraft: (value: string) => setDraft({ conversationId }, value),
      sent: () => draftSent({ conversationId }, revision),
      firstMessageKey: (message: NewConversationDraft) =>
        firstMessageKey({ conversationId }, message),
      firstMessageAnswered: (key: string) => firstMessageAnswered({ conversationId }, key)
    }),
    [
      conversationId,
      draftSent,
      firstMessageAnswered,
      firstMessageKey,
      revision,
      ends,
      setDraft,
      text
    ]
  );
}
