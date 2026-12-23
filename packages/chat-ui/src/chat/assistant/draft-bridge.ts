/** The draft of one composer as the bridge between them sees it. */
export interface DraftBridgeState {
  draftKey: string;
  draft: string;
  /** How often the draft was sent or dropped. */
  ends: number;
}

/** What the bridge saw last time, and the text it last handed to the draft. */
export interface DraftBridgeSeen extends DraftBridgeState {
  /** The draft takes it a render later: arriving then, it is no text from elsewhere. */
  kept?: string | undefined;
}

type DraftBridgeStep = { show: string } | { keep: string } | undefined;

/**
 * What the composer and its draft do to agree: the composer shows the draft, or the draft takes
 * what the person typed. A text the draft got from elsewhere, such as a refused message or a
 * change request to an approval, goes into the composer as long as nothing was typed there since:
 * an empty composer that is already open does not wipe it.
 */
export function draftBridgeStep(
  seen: DraftBridgeSeen | undefined,
  now: DraftBridgeState & { text: string }
): { step: DraftBridgeStep; seen: DraftBridgeSeen } {
  const { draftKey, draft, ends, text } = now;
  const showing = (shown: string) => ({ step: { show: shown }, seen: { draftKey, draft, ends } });
  if (seen?.draftKey !== draftKey) return showing(draft);
  // Its message arrived, sent from here or before the person came back, or "New chat" dropped
  // it: kept in the composer, it would be a new draft and could be sent again.
  if (seen.ends !== ends && text === seen.draft) return showing("");
  if (draft !== seen.draft && text === seen.draft && draft !== seen.kept) return showing(draft);
  if (text !== draft) return { step: { keep: text }, seen: { draftKey, draft, ends, kept: text } };
  // Once the draft holds it, the write has arrived: a text equal to it later is from elsewhere.
  const kept = draft === seen.kept ? undefined : seen.kept;
  return { step: undefined, seen: { draftKey, draft, ends, kept } };
}
