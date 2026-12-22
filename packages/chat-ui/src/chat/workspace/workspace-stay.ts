import type { AreaRecord } from "@work-shape/catalyst-frame";
import { recordKey } from "../../shared/record-chat";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * The person's stay in one workspace, from when its pages open until those of another do, and in
 * it with one destination of a new chat: one record of a business area or one project, from when
 * its page opens until another is left to, and else the workspace itself. It owns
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
  /** The record of the page on screen: a new chat beside it is about that record. */
  readonly record: AreaRecord | undefined;
  /**
   * Where the draft of a new chat is kept, one for each destination: this record or this project,
   * on its page, and else the ordinary start page of this workspace. A workspace named asks for
   * its ordinary one. What is written, attached or sent for one never shows at another.
   */
  newDraftKey(workspaceId?: string): string;
  /** The person has gone to another workspace, record or project since. */
  isOver(): boolean;
  /** `act` for as long as the stay lasts; afterwards it does nothing. */
  during<Args extends unknown[]>(act: (...args: Args) => void): (...args: Args) => void;
}

interface CountedStay {
  count: number;
  workspaceId: string | undefined;
  record: AreaRecord | undefined;
  /** What of the workspace a new chat goes to: a record or a project; nothing for itself. */
  within: string | undefined;
  /** The first workspace known: a new chat's text typed before that is its own. */
  firstWorkspaceId: string | undefined;
}

function createStay(
  { count, workspaceId, record, within, firstWorkspaceId }: CountedStay,
  isOver: () => boolean
): WorkspaceStay {
  return {
    key: `new-${count}`,
    workspaceId,
    record,
    newDraftKey: (named) => {
      if (named === undefined && within !== undefined) return `new:${workspaceId}:${within}`;
      const ordinary = named ?? workspaceId;
      return ordinary === firstWorkspaceId ? "new" : `new:${ordinary}`;
    },
    isOver,
    during:
      (act) =>
      (...args) => {
        if (!isOver()) act(...args);
      }
  };
}

/**
 * The stay in `workspaceId`, the open workspace, with the record or the project of the page on
 * screen. A move the person called off changes nothing.
 */
export function useStayIn(
  workspaceId: string | undefined,
  record?: AreaRecord | undefined,
  /** The name of the project, which never changes. */
  project?: string | undefined
): WorkspaceStay {
  const within = record
    ? `record:${recordKey(record)}`
    : project === undefined
      ? undefined
      : `project:${project}`;
  const [seen, setSeen] = useState<CountedStay>({
    count: 0,
    workspaceId,
    record,
    within,
    firstWorkspaceId: workspaceId
  });
  let now = seen;
  if (workspaceId !== undefined && (workspaceId !== seen.workspaceId || within !== seen.within)) {
    now =
      seen.workspaceId === undefined
        ? { ...seen, workspaceId, record, within, firstWorkspaceId: workspaceId }
        : { ...seen, count: seen.count + 1, workspaceId, record, within };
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
  createStay(
    {
      count: 0,
      workspaceId: undefined,
      record: undefined,
      within: undefined,
      firstWorkspaceId: undefined
    },
    () => false
  )
);

export function useWorkspaceStay(): WorkspaceStay {
  return useContext(WorkspaceStayContext);
}
