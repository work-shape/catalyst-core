import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@work-shape/catalyst-api-client";
import { personalWorkspaceOwnerName, type PrivatePartDecision } from "@work-shape/catalyst-core";
import { Banner, Button, Card, CardFooter, InlineError } from "@work-shape/catalyst-ui";
import { Lock } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useInstance } from "../../shared/api/instance";
import { useTranslation } from "../../shared/i18n";
import { useChatShare } from "../share/chat-share";
import type { AssistantUiPrivatePart } from "./assistant-ui-types";

// A run's private part in the thread (SPC-3, connections-and-secrets.md, "Personal Connections
// in shared chats", point 4): the frame around what only its sender sees, with Share and
// Discard at its end, and the one muted line everyone reads of it.

type Translate = ReturnType<typeof useTranslation>["t"];

/** Whose data the part holds, as the line says it: "Kai's", "your", or nobody's by name. */
function ownerWords(shown: AssistantUiPrivatePart, t: Translate): string {
  if (shown.own) return t("chatShare.privateOwnerYou");
  const owner = personalWorkspaceOwnerName(shown.ownerLabel);
  if (!owner) return t("chatShare.privateOwnerSomeone");
  return t(owner.sibilant ? "chatShare.privateOwnerSibilant" : "chatShare.privateOwner", {
    name: owner.name
  });
}

const lineKeys = {
  pending: "chatShare.privatePending",
  discarded: "chatShare.privateDiscarded",
  shared: "chatShare.privateShared"
} as const;

/** The one line that says a part is there, was shared, or was not. It shows nothing of it. */
export function PrivatePartLine({
  shown,
  className
}: {
  shown: AssistantUiPrivatePart;
  className?: string;
}) {
  const { t } = useTranslation();
  if (shown.show === "frame") return null;
  return (
    <Banner
      layout="line"
      icon={<Lock className="text-muted-foreground" aria-hidden="true" />}
      className={className}
      data-testid="private-part-line"
      data-state={shown.show}
    >
      {t(lineKeys[shown.show], { owner: ownerWords(shown, t) })}
    </Banner>
  );
}

/**
 * The frame around the sender's own pending part. Its last piece ends in Share and Discard once
 * the run has ended: the server takes neither while the run goes.
 */
export function PrivatePartFrame({
  shown,
  running,
  children
}: {
  /** Nothing where the message is no part of the viewer's own pending part: no frame. */
  shown: AssistantUiPrivatePart | undefined;
  running: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (!shown) return children;
  return (
    <Card padding="md" className="mt-5" data-testid="private-part-frame">
      <Banner
        layout="line"
        icon={<Lock className="text-muted-foreground" aria-hidden="true" />}
        className="px-4 pt-3"
      >
        {t("chatShare.privateOnlyYou")}
      </Banner>
      <div className="px-3">{children}</div>
      {shown.last && !running ? <PrivatePartDecision partId={shown.partId} /> : null}
    </Card>
  );
}

function PrivatePartDecision({ partId }: { partId: string }) {
  const { t } = useTranslation();
  const chat = useChatShare()?.chat;
  const queryClient = useQueryClient();
  const { keys } = useInstance();
  const [deciding, setDeciding] = useState<PrivatePartDecision>();
  const [error, setError] = useState<string>();
  if (!chat) return null;
  const conversationId = chat.conversation.id;

  async function decide(decision: PrivatePartDecision) {
    setDeciding(decision);
    setError(undefined);
    try {
      await chat?.client.conversations.private_parts[decision]({
        params: { conversationId, partId }
      });
    } catch (caught) {
      // Decided already, in another window: the thread read again says what became of it.
      const decided =
        caught instanceof ApiError && caught.details?.reason === "private_part_decided";
      if (!decided) {
        setError(caught instanceof Error && caught.message ? caught.message : t("tryAgain"));
      }
    }
    // The thread read again says what became of the part; a failed read leaves the buttons.
    await queryClient
      .invalidateQueries({ queryKey: keys.thread(conversationId) })
      .catch(() => undefined);
    setDeciding(undefined);
  }

  return (
    <CardFooter>
      <Button
        size="sm"
        disabled={deciding !== undefined}
        onClick={() => decide("share")}
        data-testid="private-part-share"
      >
        {t("chatShare.privateShare")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={deciding !== undefined}
        onClick={() => decide("discard")}
        data-testid="private-part-discard"
      >
        {t("chatShare.privateDiscard")}
      </Button>
      {error ? <InlineError>{error}</InlineError> : null}
    </CardFooter>
  );
}
