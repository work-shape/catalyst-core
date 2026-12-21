import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";
import { createDraftKey, UNPLACED_DRAFT_KEY, type DraftTarget } from "../../shared/workspace-utils";

interface WorkspaceDraftsContextValue {
  draftFor(target: DraftTarget): string;
  setDraft(target: DraftTarget, value: string): void;
  clearDraft(target: DraftTarget): void;
  moveDraft(from: DraftTarget, to: DraftTarget): void;
}

const WorkspaceDraftsContext = createContext<WorkspaceDraftsContextValue | undefined>(undefined);

/**
 * The key `target`'s text stands under. Text typed before the open workspace was known belongs
 * to the first one that opens, until `moveDraft` puts it there.
 */
function heldKey(drafts: Readonly<Record<string, string>>, target: DraftTarget): string {
  const key = createDraftKey(target);
  return target.conversationId === undefined && drafts[key] === undefined
    ? UNPLACED_DRAFT_KEY
    : key;
}

export function WorkspaceDraftsProvider({ children }: { children: ReactNode }) {
  const [draftsByTarget, setDraftsByTarget] = useState<Record<string, string>>({});

  const draftFor = useCallback(
    (target: DraftTarget) => draftsByTarget[heldKey(draftsByTarget, target)] ?? "",
    [draftsByTarget]
  );

  const setDraft = useCallback((target: DraftTarget, value: string) => {
    setDraftsByTarget((currentDrafts) => {
      const nextDrafts = { ...currentDrafts };
      delete nextDrafts[heldKey(currentDrafts, target)];
      if (value.length > 0) {
        nextDrafts[createDraftKey(target)] = value;
      }
      return nextDrafts;
    });
  }, []);

  const clearDraft = useCallback(
    (target: DraftTarget) => {
      setDraft(target, "");
    },
    [setDraft]
  );

  const moveDraft = useCallback((from: DraftTarget, to: DraftTarget) => {
    setDraftsByTarget((currentDrafts) => {
      const fromKey = heldKey(currentDrafts, from);
      const toKey = createDraftKey(to);
      const draft = currentDrafts[fromKey];
      if (!draft || fromKey === toKey) {
        return currentDrafts;
      }
      const nextDrafts = { ...currentDrafts };
      delete nextDrafts[fromKey];
      nextDrafts[toKey] = draft;
      return nextDrafts;
    });
  }, []);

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

/** The draft of the open conversation, or of the new one of `newIn`. */
export function useWorkspaceDraft(conversationId: string | undefined, newIn: string | undefined) {
  const controller = useWorkspaceDraftController();
  const target = useMemo<DraftTarget>(() => ({ conversationId, newIn }), [conversationId, newIn]);
  const draft = controller.draftFor(target);
  const { moveDraft } = controller;
  useEffect(() => {
    // What was typed before the workspace was known is this workspace's from now on.
    if (newIn !== undefined) {
      moveDraft(
        { conversationId: undefined, newIn: undefined },
        { conversationId: undefined, newIn }
      );
    }
  }, [moveDraft, newIn]);
  const setDraft = useCallback(
    (value: string) => {
      controller.setDraft(target, value);
    },
    [controller, target]
  );
  const clearDraft = useCallback(() => {
    controller.clearDraft(target);
  }, [controller, target]);

  return useMemo(() => ({ draft, setDraft, clearDraft }), [clearDraft, draft, setDraft]);
}
