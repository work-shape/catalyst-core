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
import { useWorkspaceStay } from "./workspace-stay";

interface WorkspaceDraftTarget {
  /** Without one, the new chat of the open workspace. */
  conversationId: string | undefined;
  /** The workspace of that new chat, where it is another than the open one. */
  newIn?: string | undefined;
}

interface MoveWorkspaceDraftInput {
  fromConversationId: string | undefined;
  toConversationId: string | undefined;
}

/** All there is of one draft: it is left, comes back and is sent as a whole. */
interface WorkspaceDraft {
  text: string;
  /** The conversation it starts is the person's alone: they chose to go on privately. */
  startsPrivate: boolean;
  /** Rises with every edit: an answer to a send ends the draft only as it was sent. */
  revision: number;
  /** How often it was sent, so a composer that still shows what was sent lets go of it. */
  sends: number;
  /** The first message sent from it, whose key a repeated send takes again, and as of when. */
  sentFirstMessage?: (SentFirstMessage & { revision: number }) | undefined;
}

const EMPTY_DRAFT: WorkspaceDraft = { text: "", startsPrivate: false, revision: 0, sends: 0 };

/** What is left of a draft the server took. */
function ended(draft: WorkspaceDraft): WorkspaceDraft {
  return {
    ...draft,
    text: "",
    startsPrivate: false,
    revision: draft.revision + 1,
    sends: draft.sends + 1
  };
}

interface WorkspaceDraftsContextValue {
  draftFor(target: WorkspaceDraftTarget): string;
  /** The person's edit, or a text put in its place. */
  setDraft(target: WorkspaceDraftTarget, value: string): void;
  /** Leaves a text that could not be sent, where nothing was typed meanwhile. */
  fillDraft(target: WorkspaceDraftTarget, value: string): void;
  startsPrivate(target: WorkspaceDraftTarget): boolean;
  setStartsPrivate(target: WorkspaceDraftTarget, startsPrivate: boolean): void;
  /** The draft goes out as the first message of a conversation: the key it is sent under. */
  firstMessageKey(target: WorkspaceDraftTarget, message: NewConversationDraft): string;
  /** The server took the first message sent under `key`: the draft ends as it was sent. */
  firstMessageAnswered(target: WorkspaceDraftTarget, key: string): void;
  /** The server took the draft as it was at `revision`: a later edit of it stays. */
  draftSent(target: WorkspaceDraftTarget, revision: number): void;
  moveDraft(input: MoveWorkspaceDraftInput): void;
  whole(target: WorkspaceDraftTarget): WorkspaceDraft;
}

const WorkspaceDraftsContext = createContext<WorkspaceDraftsContextValue | undefined>(undefined);

export function WorkspaceDraftsProvider({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, WorkspaceDraft>>>({});
  // The drafts as they are now: a send and an answer can come before the render of an edit.
  const latest = useRef(drafts);
  // The draft of a new chat stays with its workspace, whenever and from wherever it is written.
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
      setStartsPrivate: (target: WorkspaceDraftTarget, startsPrivate: boolean) =>
        change(target, (draft) =>
          draft.startsPrivate === startsPrivate
            ? draft
            : {
                ...draft,
                startsPrivate,
                // A text on its way when "New chat" is pressed is still the one that was sent:
                // kept, it would stand there as a draft that is private no more.
                revision: startsPrivate ? draft.revision + 1 : draft.revision
              }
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
            ...(sent.revision === draft.revision ? ended(draft) : draft),
            sentFirstMessage: { ...sent, answeredAt: sent.answeredAt ?? Date.now() }
          };
        }),
      draftSent: (target: WorkspaceDraftTarget, revision: number) =>
        change(target, (draft) => (draft.revision === revision ? ended(draft) : draft)),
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
  const { text, revision, sends } = whole({ conversationId });
  return useMemo(
    () => ({
      draft: text,
      draftSends: sends,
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
      sends,
      setDraft,
      text
    ]
  );
}
