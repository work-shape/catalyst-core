import type { ConversationThreadSnapshot } from "@work-shape/catalyst-api-client";
import type { UIMessage } from "ai";
import type { AssistantUiMessageMetadata, AssistantUiPrivatePart } from "./assistant-ui-types";

// Private parts in the thread (SPC-3, connections-and-secrets.md, "Personal Connections in
// shared chats", point 4). The server decides what of a part reaches whom; this only says how
// the thread shows what arrived: the sender's own pending part in a frame, a shared answer
// under its line, and one line in place of a part the viewer does not read.

export type PrivatePartSummary = NonNullable<ConversationThreadSnapshot["privateParts"]>[number];

/** What the thread knows of the conversation's private parts and of who looks at them. */
export interface PrivatePartsView {
  /** The parts as the thread names them, oldest first. */
  parts: readonly PrivatePartSummary[];
  viewerId: string | undefined;
  /** The viewer's own session. An embedding host's session reads no part's content. */
  ownSession: boolean;
  /** Who sent the run underway: its part is theirs before the thread is read again. */
  activeRunSender?: { userId: string; label?: string };
}

/**
 * How the part reaches the viewer. A part the thread has not named yet is pending; where it is
 * the live run's, it belongs to that run's sender.
 */
export function shownPrivatePart(
  view: PrivatePartsView | undefined,
  partId: string,
  options: { live?: boolean } = {}
): AssistantUiPrivatePart {
  const named = view?.parts.find((part) => part.id === partId);
  const sender = options.live ? view?.activeRunSender : undefined;
  const ownerId = named?.owner.userId ?? sender?.userId;
  const ownerLabel = named?.owner.displayLabel ?? sender?.label;
  const state = named?.state ?? "pending";
  const own = ownerId !== undefined && ownerId === view?.viewerId;
  return {
    partId,
    show: state === "pending" && own && view?.ownSession === true ? "frame" : state,
    ...(ownerLabel === undefined ? {} : { ownerLabel }),
    ...(own ? { own } : {})
  };
}

/** The row that stands for a part and shows nothing of it. */
export function isPrivatePartLine(shown: AssistantUiPrivatePart | undefined): boolean {
  return shown?.show === "pending" || shown?.show === "discarded";
}

function customOf(message: UIMessage): object {
  const metadata = message.metadata;
  const custom: unknown =
    typeof metadata === "object" && metadata !== null ? Reflect.get(metadata, "custom") : undefined;
  return typeof custom === "object" && custom !== null ? custom : {};
}

function isShownPart(value: unknown): value is AssistantUiPrivatePart {
  return typeof value === "object" && value !== null && "partId" in value && "show" in value;
}

/**
 * The message as the part is shown. A line is no answer: it is a system row, as an approval's
 * decision is, which the thread never joins to the answer beside it.
 */
function withShown(message: UIMessage, shown: AssistantUiPrivatePart): UIMessage {
  if (isPrivatePartLine(shown)) {
    return {
      id: message.id,
      role: "system",
      metadata: { custom: { privatePart: shown } } satisfies AssistantUiMessageMetadata,
      // assistant-ui accepts a system message only with exactly one text part.
      parts: [{ type: "text", text: "", state: "done" }]
    };
  }
  const custom = customOf(message);
  return {
    ...message,
    metadata: { custom: { ...custom, privatePart: shown } } satisfies AssistantUiMessageMetadata
  };
}

/**
 * A run's pieces with its private part as the viewer is shown it. A part the viewer reads keeps
 * its pieces, each marked; any other part is one line where it begins, whatever arrived of it.
 */
export function withPrivatePartShown(
  pieces: ReadonlyArray<{ message: UIMessage; inPrivatePart?: boolean }>,
  shown: AssistantUiPrivatePart | undefined
): UIMessage[] {
  if (!shown) return pieces.map((piece) => piece.message);
  const line = isPrivatePartLine(shown);
  let lineStands = false;
  return pieces.flatMap((piece): UIMessage[] => {
    if (!piece.inPrivatePart) return [piece.message];
    if (line && lineStands) return [];
    lineStands = true;
    return [withShown(piece.message, shown)];
  });
}

/** The row of a part nothing in the thread stands for: its line, or the sender's empty frame. */
export function privatePartRow(shown: AssistantUiPrivatePart): UIMessage {
  return withShown(
    {
      id: `private-part:${shown.partId}`,
      role: "assistant",
      parts: [{ type: "text", text: "", state: "done" }] satisfies UIMessage["parts"]
    },
    shown
  );
}

export function privatePartOf(message: UIMessage): AssistantUiPrivatePart | undefined {
  const shown: unknown = Reflect.get(customOf(message), "privatePart");
  return isShownPart(shown) ? shown : undefined;
}

/**
 * The thread with its private parts in place. The last piece of each framed part is marked: the
 * sender decides at its end. And a piece of a part stays a message of its own: assistant-ui
 * joins assistant messages that follow each other into one, which would put what everyone
 * reads into the frame, so an empty system row stands between them.
 */
export function withPrivatePartsApart(messages: UIMessage[]): UIMessage[] {
  const lastByPart = new Map<string, number>();
  messages.forEach((message, index) => {
    const shown = privatePartOf(message);
    if (shown?.show === "frame") lastByPart.set(shown.partId, index);
  });
  const lasts = new Set(lastByPart.values());
  return messages.flatMap((message, index): UIMessage[] => {
    const shown = privatePartOf(message);
    const before = messages[index - 1];
    const joined =
      message.role === "assistant" &&
      before?.role === "assistant" &&
      (shown !== undefined || privatePartOf(before) !== undefined);
    return [
      ...(joined ? [separator(message.id)] : []),
      shown && lasts.has(index) ? withShown(message, { ...shown, last: true }) : message
    ];
  });
}

/**
 * An empty system row: the thread shows nothing for it. It keeps the assistant messages on
 * either side apart, which assistant-ui would join into one.
 */
export function separator(beforeId: string): UIMessage {
  return {
    id: `${beforeId}:apart`,
    role: "system",
    parts: [{ type: "text", text: "", state: "done" }]
  };
}
