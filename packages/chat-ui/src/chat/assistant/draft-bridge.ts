/** The draft of one composer as the bridge between them saw it, or sees it now. */
export interface DraftBridgeState {
  draftKey: string;
  draft: string;
  /** How often the draft was sent or dropped. */
  ends: number;
}

/**
 * What the composer and its draft do to agree: the composer shows the draft, or the draft takes
 * what the person typed. A text the draft got from elsewhere, such as a refused message or a
 * change request to an approval, goes into the composer as long as nothing was typed there since:
 * an empty composer that is already open does not wipe it.
 */
export function draftBridgeStep(
  seen: DraftBridgeState | undefined,
  now: DraftBridgeState & { text: string }
): { show: string } | { keep: string } | undefined {
  if (seen?.draftKey !== now.draftKey) return { show: now.draft };
  // Its message arrived, sent from here or before the person came back, or "New chat" dropped
  // it: kept in the composer, it would be a new draft and could be sent again.
  if (seen.ends !== now.ends && now.text === seen.draft) return { show: "" };
  if (now.draft !== seen.draft && now.text === seen.draft) return { show: now.draft };
  if (now.text !== now.draft) return { keep: now.text };
  return undefined;
}
