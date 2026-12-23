import { FileText, History } from "lucide-react";
import {
  Banner,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  TextLink
} from "@work-shape/catalyst-ui";
import type { ConversationListItem } from "@work-shape/catalyst-api-client";
import { conversationTitle } from "../../shared/conversation-title";
import { useTranslation } from "../../shared/i18n";
import type { WorkspaceRoute } from "../../shared/routes";
import { routeLink } from "../../studio/workflows/workflows-frame";
import type { RecordOrigin } from "../workspace/record-chats";

/** The record a chat is about, which leads to its page; or that it is not available. */
export function RecordOriginText({
  origin: { title, route, unavailable },
  onOpenRoute
}: {
  origin: RecordOrigin;
  onOpenRoute(route: WorkspaceRoute): void;
}) {
  const { t } = useTranslation();
  if (unavailable) return t("recordChat.unavailable");
  if (title === undefined) return t("recordChat.thisPage");
  return (
    <>
      {t("recordChat.about")}{" "}
      {route === undefined ? (
        title
      ) : (
        <TextLink {...routeLink(route, onOpenRoute)}>{title}</TextLink>
      )}
    </>
  );
}

/** Over the composer of the full chat. In the dock its head says it. */
export function RecordOriginLine(props: Parameters<typeof RecordOriginText>[0]) {
  return (
    <Banner
      layout="line"
      icon={<FileText aria-hidden="true" />}
      className="mb-2 px-1"
      data-testid="record-origin"
    >
      <RecordOriginText {...props} />
    </Banner>
  );
}

/** The person's chats about the record beside the dock, but for the one it holds. */
export function RecordChatsMenu({
  chats,
  ofThisRecord,
  onOpen
}: {
  chats: readonly ConversationListItem[];
  /** The dock's own chat is about the record too. An ordinary one is not said to be. */
  ofThisRecord: boolean;
  onOpen(conversationId: string): void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={t(ofThisRecord ? "recordChat.others" : "recordChat.all")}>
          <History aria-hidden="true" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {chats.map(({ id, title }) => (
          <DropdownMenuItem key={id} onSelect={() => onOpen(id)}>
            {conversationTitle(title, t)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
