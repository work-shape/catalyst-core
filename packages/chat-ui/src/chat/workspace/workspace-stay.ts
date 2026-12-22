import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * The person's stay in one workspace, from when its pages open until those of another do. It owns
 * what the chat holds that the server does not: the dock, the draft of a new chat, the files
 * waiting for a first message, and every send, upload and creation on its way. The next stay
 * starts without them, and an answer that arrives after a stay is over opens, sends and fills
 * nothing in the next one, also where the person came back meanwhile. Only the draft of a new
 * chat waits for the person to return, whole (`workspace-drafts.tsx`).
 */
export interface WorkspaceStay {
  /** Another one for each stay: what is keyed by it starts afresh with the next. */
  readonly key: string;
  /** The open workspace; undefined until known, which starts no stay of its own. */
  readonly workspaceId: string | undefined;
  /** Where the draft of a new chat is kept, of this workspace or of the one named. */
  newDraftKey(workspaceId?: string): string;
  /** The person has gone to another workspace since. */
  isOver(): boolean;
  /** `act` for as long as the stay lasts; afterwards it does nothing. */
  during<Args extends unknown[]>(act: (...args: Args) => void): (...args: Args) => void;
}

interface CountedStay {
  count: number;
  workspaceId: string | undefined;
  /** The first workspace known: a new chat's text typed before that is its own. */
  firstWorkspaceId: string | undefined;
}

function createStay(
  { count, workspaceId, firstWorkspaceId }: CountedStay,
  isOver: () => boolean
): WorkspaceStay {
  return {
    key: `new-${count}`,
    workspaceId,
    newDraftKey: (named = workspaceId) => (named === firstWorkspaceId ? "new" : `new:${named}`),
    isOver,
    during:
      (act) =>
      (...args) => {
        if (!isOver()) act(...args);
      }
  };
}

/** The stay in `workspaceId`, the open workspace. A move the person called off changes nothing. */
export function useStayIn(workspaceId: string | undefined): WorkspaceStay {
  const [seen, setSeen] = useState<CountedStay>({
    count: 0,
    workspaceId,
    firstWorkspaceId: workspaceId
  });
  let now = seen;
  if (workspaceId !== undefined && workspaceId !== seen.workspaceId) {
    now =
      seen.workspaceId === undefined
        ? { ...seen, workspaceId, firstWorkspaceId: workspaceId }
        : { ...seen, count: seen.count + 1, workspaceId };
    setSeen(now);
  }
  const shownCount = useRef(0);
  useLayoutEffect(() => {
    shownCount.current = now.count;
  }, [now.count]);
  return useMemo(() => createStay(now, () => shownCount.current > now.count), [now]);
}

/** A part of the chat outside the shell, as in a test, has one stay that never ends. */
export const WorkspaceStayContext = createContext<WorkspaceStay>(
  createStay({ count: 0, workspaceId: undefined, firstWorkspaceId: undefined }, () => false)
);

export function useWorkspaceStay(): WorkspaceStay {
  return useContext(WorkspaceStayContext);
}
