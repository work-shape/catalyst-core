import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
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

interface WorkspaceDraftsContextValue {
  draftFor(target: WorkspaceDraftTarget): string;
  setDraft(target: WorkspaceDraftTarget, value: string): void;
  clearDraft(target: WorkspaceDraftTarget): void;
  moveDraft(input: MoveWorkspaceDraftInput): void;
}

const WorkspaceDraftsContext = createContext<WorkspaceDraftsContextValue | undefined>(undefined);

export function WorkspaceDraftsProvider({ children }: { children: ReactNode }) {
  const [draftsByTarget, setDraftsByTarget] = useState<Record<string, string>>({});
  // The text of a new chat stays with its workspace, whenever and from wherever it is written.
  const { newDraftKey } = useWorkspaceStay();

  const draftFor = useCallback(
    ({ conversationId, newIn }: WorkspaceDraftTarget) =>
      draftsByTarget[conversationId ?? newDraftKey(newIn)] ?? "",
    [draftsByTarget, newDraftKey]
  );

  const setDraft = useCallback(
    ({ conversationId, newIn }: WorkspaceDraftTarget, value: string) => {
      const draftKey = conversationId ?? newDraftKey(newIn);
      setDraftsByTarget((currentDrafts) => {
        if (value.length === 0) {
          const remainingDrafts = { ...currentDrafts };
          delete remainingDrafts[draftKey];
          return remainingDrafts;
        }
        return {
          ...currentDrafts,
          [draftKey]: value
        };
      });
    },
    [newDraftKey]
  );

  const clearDraft = useCallback(
    (target: WorkspaceDraftTarget) => {
      setDraft(target, "");
    },
    [setDraft]
  );

  const moveDraft = useCallback(
    ({ fromConversationId, toConversationId }: MoveWorkspaceDraftInput) => {
      const fromKey = fromConversationId ?? newDraftKey();
      const toKey = toConversationId ?? newDraftKey();
      if (fromKey === toKey) {
        return;
      }

      setDraftsByTarget((currentDrafts) => {
        const draft = currentDrafts[fromKey];
        if (!draft) {
          return currentDrafts;
        }
        const nextDrafts = { ...currentDrafts };
        delete nextDrafts[fromKey];
        nextDrafts[toKey] = draft;
        return nextDrafts;
      });
    },
    [newDraftKey]
  );

  const value = useMemo<WorkspaceDraftsContextValue>(
    () => ({
      draftFor,
      setDraft,
      clearDraft,
      moveDraft
    }),
    [clearDraft, draftFor, moveDraft, setDraft]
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

export function useWorkspaceDraft(target: WorkspaceDraftTarget) {
  const controller = useWorkspaceDraftController();
  const draft = controller.draftFor(target);
  const setDraft = useCallback(
    (value: string) => {
      controller.setDraft(target, value);
    },
    [controller, target.conversationId]
  );
  const clearDraft = useCallback(() => {
    controller.clearDraft(target);
  }, [controller, target.conversationId]);

  return useMemo(
    () => ({
      draft,
      setDraft,
      clearDraft
    }),
    [clearDraft, draft, setDraft]
  );
}
