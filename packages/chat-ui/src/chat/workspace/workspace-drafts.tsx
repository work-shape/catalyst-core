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

/** `uploadedAs` names the draft attachment a file became in the conversation of the upload. */
export type StagedFile = LocalUploadingAttachment & { file: File; uploadedAs?: string };

/** The conversation made for the files of a new chat's first message. */
export interface FirstMessageUpload {
  /** The key of the message it is for: one that says or shows anything else makes its own. */
  key?: string | undefined;
  conversationId?: string | undefined;
  /** What this draft uploaded to it: nothing else there is this draft's to delete. */
  attachmentIds?: readonly string[];
  /** The send of the files on its way, which a repeat of it joins. */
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

/** The person dropped the draft: it ends as a whole. */
function ended(draft: WorkspaceDraft): WorkspaceDraft {
  return {
    ...draft,
    text: "",
    startsPrivate: false,
    revision: draft.revision + 1,
    ends: draft.ends + 1,
    files: [],
    upload: {}
  };
}

/** The server took it: what was picked meanwhile waits on, and the choice made for it as well. */
function taken(draft: WorkspaceDraft): WorkspaceDraft {
  const files = draft.files.filter((file) => file.uploadedAs === undefined);
  return { ...ended(draft), files, startsPrivate: files.length > 0 && draft.startsPrivate };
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
   * Ends the draft: its text, its files and its private choice go together. One whose files are
   * on their way stays until its message went out or came back.
   */
  startOver(target: WorkspaceDraftTarget): void;
  /** The draft goes out as the first message of a conversation: the key it is sent under. */
  firstMessageKey(target: WorkspaceDraftTarget, message: NewConversationDraft): string;
  /** The server took the first message sent under `key`: the draft ends as it was sent. */
  firstMessageAnswered(target: WorkspaceDraftTarget, key: string): void;
  /** The server took the draft as it was at `revision`: a later edit of it stays. */
  draftSent(target: WorkspaceDraftTarget, revision: number): void;
  /**
   * The text typed for a conversation the person may not read goes on as a new chat, private:
   * nobody can say who read that conversation.
   */
  moveToNewChat(conversationId: string): void;
  /** Changes the files of the new chat of this destination, wherever the person is by now. */
  changeFiles(change: (files: readonly StagedFile[]) => readonly StagedFile[]): void;
  /** Its files and their upload as they are now, also between two renders. */
  filesNow(): Pick<WorkspaceDraft, "files" | "upload" | "startsPrivate">;
  changeUpload(change: Partial<FirstMessageUpload>): void;
  /**
   * Lets go of the conversation made for the files: the next send makes one of its own. `key`
   * is that send's, where it is on its way.
   */
  forgetUpload(key?: string): void;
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
      startOver: (target: WorkspaceDraftTarget) =>
        change(target, (draft) =>
          draft.upload.send === undefined &&
          (draft.text !== "" || draft.startsPrivate || draft.files.length > 0)
            ? ended(draft)
            : draft
        ),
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
            ...(sent.revision === draft.revision ? taken(draft) : draft),
            sentFirstMessage: { ...sent, answeredAt: sent.answeredAt ?? Date.now() }
          };
        }),
      draftSent: (target: WorkspaceDraftTarget, revision: number) =>
        change(target, (draft) => (draft.revision === revision ? taken(draft) : draft)),
      changeFiles: (next: (files: readonly StagedFile[]) => readonly StagedFile[]) =>
        change(NEW_CHAT, (draft) => ({ ...draft, files: next(draft.files) })),
      filesNow: () => latest.current[newDraftKey()] ?? EMPTY_DRAFT,
      changeUpload: (next: Partial<FirstMessageUpload>) =>
        change(NEW_CHAT, (draft) => ({ ...draft, upload: { ...draft.upload, ...next } })),
      forgetUpload: (key?: string) =>
        change(NEW_CHAT, (draft) => ({
          ...draft,
          upload: { key },
          // The key it was sent under names that conversation: no message takes it again.
          sentFirstMessage:
            draft.sentFirstMessage?.key === key || draft.sentFirstMessage === undefined
              ? draft.sentFirstMessage
              : { ...draft.sentFirstMessage, message: "" },
          files: draft.files.map(({ uploadedAs: _uploadedAs, ...file }) => file)
        })),
      moveToNewChat: (fromKey: string) => {
        const toKey = newDraftKey();
        const from = latest.current[fromKey] ?? EMPTY_DRAFT;
        const to = latest.current[toKey] ?? EMPTY_DRAFT;
        if (from.text === "") return;
        latest.current = {
          ...latest.current,
          [fromKey]: { ...from, text: "", revision: from.revision + 1 },
          [toKey]: { ...to, text: from.text, startsPrivate: true, revision: to.revision + 1 }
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
