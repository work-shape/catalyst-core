import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { createDraftKey } from "../../shared/workspace-utils";

interface WorkspaceDraftTarget {
  conversationId: string | undefined;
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

  const draftFor = useCallback(
    ({ conversationId }: WorkspaceDraftTarget) =>
      draftsByTarget[createDraftKey(conversationId)] ?? "",
    [draftsByTarget]
  );

  const setDraft = useCallback(({ conversationId }: WorkspaceDraftTarget, value: string) => {
    const draftKey = createDraftKey(conversationId);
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
  }, []);

  const clearDraft = useCallback(
    (target: WorkspaceDraftTarget) => {
      setDraft(target, "");
    },
    [setDraft]
  );

  const moveDraft = useCallback(
    ({ fromConversationId, toConversationId }: MoveWorkspaceDraftInput) => {
      const fromKey = createDraftKey(fromConversationId);
      const toKey = createDraftKey(toConversationId);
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
    []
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
  const draftKey = createDraftKey(target.conversationId);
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
      draftKey,
      draft,
      setDraft,
      clearDraft
    }),
    [clearDraft, draft, draftKey, setDraft]
  );
}
