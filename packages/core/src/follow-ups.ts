import type { conversationFollowUpSchema } from "@work-shape/catalyst-api-contract";
import type { FOLLOW_UP_MODES } from "@work-shape/catalyst-asset-schemas";
import type { ClientInstanceId, ConversationId, AgentRunId } from "./ids";
import type { Narrowed } from "./wire";
import type { z } from "zod";

/** What a message sent while a run goes does: wait as the next turn, or steer the run. */
export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number];

/** What Enter does during a person's own run until they choose otherwise. */
export const DEFAULT_FOLLOW_UP_MODE: FollowUpMode = "steer";

/**
 * A message accepted behind an active run; it is not yet part of the transcript. Its
 * `authorDisplayLabel` is read when it is shown, of an active author with current conversation
 * access, and never stored in run events.
 */
export type ConversationFollowUp = Narrowed<
  z.infer<typeof conversationFollowUpSchema>,
  {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    dispatchedRunId?: AgentRunId;
  }
>;

/** A file a queued message carries; it goes with the message when the message starts. */
export type ConversationFollowUpAttachment = NonNullable<
  ConversationFollowUp["attachments"]
>[number];
