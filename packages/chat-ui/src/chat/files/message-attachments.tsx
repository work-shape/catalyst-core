import { MessagePrimitive, useAuiState } from "@assistant-ui/react";
import { Paperclip } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { cn, Lightbox, ThumbnailTile } from "@work-shape/catalyst-ui";
import { useAttachmentContentContext } from "./attachment-content";
import {
  AttachmentPreview,
  isImageAttachment,
  isPictureAttachment,
  PictureViewerContext
} from "./attachment-preview";
import {
  AttachmentThumbnail,
  ViewerPicture,
  WideAttachmentThumbnail
} from "./attachment-thumbnail";
import { createMessagePictures, MessagePicturesContext } from "./message-pictures";
import { useTranslation } from "../../shared/i18n";

/** Short stacks stay inline; longer ones use a card and collapse when they exceed its capacity. */
const INLINE_LIMIT = 4;
const COLLAPSED_LIMIT = 6;
/** Two rows of thumbnails: six a row in the block at its full width, four in a narrow one. */
const WIDE_THUMBNAILS = 12;
const NARROW_THUMBNAILS = 8;

export interface AttachmentGroupPlan {
  layout: "inline" | "card";
  visible: number;
  hidden: number;
}

export function planAttachmentGroup(count: number, expanded: boolean): AttachmentGroupPlan {
  if (count <= INLINE_LIMIT) {
    return { layout: "inline", visible: count, hidden: 0 };
  }
  const visible = expanded ? count : Math.min(count, COLLAPSED_LIMIT);
  return { layout: "card", visible, hidden: count - visible };
}

/**
 * How many of `count` pictures get a tile where `capacity` tiles fit. When they do not all fit,
 * the last tile counts the rest instead of showing one.
 */
function planThumbnails(count: number, capacity: number): { shown: number; hidden: number } {
  return count <= capacity
    ? { shown: count, hidden: 0 }
    : { shown: capacity - 1, hidden: count - capacity + 1 };
}

/** Sorts a message's attachments into its pictures and its other files, by their index. */
export function partitionAttachments(
  attachments: readonly { type?: string; contentType?: string; name?: string }[] | undefined
): { images: number[]; files: number[] } {
  const images: number[] = [];
  const files: number[] = [];
  attachments?.forEach((attachment, index) => {
    (isPictureAttachment(attachment) ? images : files).push(index);
  });
  return { images, files };
}

const AttachmentChip = () => <AttachmentPreview removable={false} />;
const AttachmentRow = () => <AttachmentPreview removable={false} variant="row" />;

/**
 * Renders a sent message's attachments. A lone picture is a medium preview. Files without a
 * picture are chips, or a card once they are many. Anything else is one block that counts
 * every file: the pictures as two rows of thumbnails at most, the other files listed below.
 * A picture opens in a viewer that pages through the pictures of the message.
 */
export function MessageAttachments() {
  const { t } = useTranslation();
  const attachments = useAuiState((state) =>
    state.message.role === "user" ? state.message.attachments : undefined
  );
  const [expanded, setExpanded] = useState(false);
  const [allThumbnails, setAllThumbnails] = useState(false);
  /** The place in `viewable` of the picture the viewer shows, while it is open. */
  const [viewerAt, setViewerAt] = useState<number>();
  const { images, files } = useMemo(() => partitionAttachments(attachments), [attachments]);
  /** The pictures the viewer pages through: those a browser can show. */
  const viewable = useMemo(
    () => images.filter((index) => attachments?.[index] && isImageAttachment(attachments[index])),
    [attachments, images]
  );
  const viewer = useMemo(
    () => ({
      open(attachmentId: string | undefined) {
        const at = viewable.findIndex((index) => attachments?.[index]?.id === attachmentId);
        setViewerAt(at === -1 ? undefined : at);
      },
      close() {
        setViewerAt(undefined);
      }
    }),
    [attachments, viewable]
  );
  // The message's pictures are fetched once for its thumbnails and its viewer, and their
  // addresses are revoked with the message or when its client or conversation changes.
  const attachmentContent = useAttachmentContentContext();
  const client = attachmentContent?.client;
  const conversationId = attachmentContent?.selectedConversationId;
  const pictures = useMemo(
    () =>
      client && conversationId
        ? createMessagePictures((fileId) =>
            client.conversations.files.get_content({ params: { conversationId, fileId } })
          )
        : undefined,
    [client, conversationId]
  );
  useEffect(() => () => pictures?.clear(), [pictures]);
  const total = images.length + files.length;

  if (total === 0) {
    return null;
  }

  const block = images.length > 0 && total > 1;
  const plan = planAttachmentGroup(files.length, expanded);
  const wide = planThumbnails(images.length, allThumbnails ? images.length : WIDE_THUMBNAILS);
  const narrow = planThumbnails(images.length, allThumbnails ? images.length : NARROW_THUMBNAILS);
  const shownAt = viewerAt === undefined ? undefined : viewable[viewerAt];

  /** The "+N" tile opens the viewer at the first picture without a tile. */
  const moreTile = (hidden: number, firstHidden: number, className: string) => {
    const at = viewable.findIndex((index) => index >= (images[firstHidden] ?? 0));
    return (
      <div className={className}>
        <ThumbnailTile
          label={t("attachmentsMorePictures", { count: hidden })}
          // Where none of the rest can be shown in the viewer, the tiles are all laid out.
          onClick={() => (at === -1 ? setAllThumbnails(true) : setViewerAt(at))}
        >
          +{hidden}
        </ThumbnailTile>
      </div>
    );
  };

  const fileRows = (visible: number) => (
    <>
      <div className="grid grid-cols-1 gap-x-1 p-1 sm:grid-cols-2">
        {files.slice(0, visible).map((index) => (
          <MessagePrimitive.AttachmentByIndex
            key={index}
            index={index}
            components={{ Attachment: AttachmentRow }}
          />
        ))}
      </div>
      {files.length > COLLAPSED_LIMIT ? (
        <button
          type="button"
          className={cn(
            "flex w-full cursor-pointer px-3 pb-2.5 pt-1 text-left text-xs font-medium text-primary",
            "hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          )}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded
            ? t("attachmentsShowLess")
            : t("attachmentsShowMore", { count: files.length - visible })}
        </button>
      ) : null}
    </>
  );

  const card = (count: number, body: ReactNode) => (
    <div
      className="@container w-[min(32rem,88%)] overflow-hidden rounded-xl border bg-card shadow-xs"
      data-attachment-block=""
    >
      <div className="flex items-center gap-2 border-b px-3 py-2 text-xs font-medium">
        <Paperclip size={14} className="text-muted-foreground" aria-hidden="true" />
        <span>{t("attachmentsCount", { count })}</span>
      </div>
      {body}
    </div>
  );

  return (
    <MessagePicturesContext.Provider value={pictures}>
      <PictureViewerContext.Provider value={viewer}>
        {block ? (
          card(
            total,
            <>
              <div className="grid grid-cols-4 gap-2 p-3 @sm:grid-cols-6">
                {images.slice(0, wide.shown).map((index, position) => (
                  <MessagePrimitive.AttachmentByIndex
                    key={index}
                    index={index}
                    components={{
                      Attachment:
                        position < narrow.shown ? AttachmentThumbnail : WideAttachmentThumbnail
                    }}
                  />
                ))}
                {narrow.hidden > 0 ? moreTile(narrow.hidden, narrow.shown, "@sm:hidden") : null}
                {wide.hidden > 0 ? moreTile(wide.hidden, wide.shown, "hidden @sm:block") : null}
              </div>
              {files.length > 0 ? (
                <div className="border-t">
                  {fileRows(expanded ? files.length : Math.min(files.length, COLLAPSED_LIMIT))}
                </div>
              ) : null}
            </>
          )
        ) : plan.layout === "inline" ? (
          <div className="flex max-w-[min(42rem,88%)] flex-wrap justify-end gap-1.5">
            {[...images, ...files].map((index) => (
              <MessagePrimitive.AttachmentByIndex
                key={index}
                index={index}
                components={{ Attachment: AttachmentChip }}
              />
            ))}
          </div>
        ) : (
          card(files.length, fileRows(plan.visible))
        )}
        <Lightbox
          open={shownAt !== undefined}
          label={t("imageViewerLabel")}
          count={viewable.length}
          index={viewerAt ?? 0}
          caption={shownAt === undefined ? undefined : attachments?.[shownAt]?.name}
          onIndexChange={setViewerAt}
          onClose={() => setViewerAt(undefined)}
        >
          {shownAt === undefined ? null : (
            <MessagePrimitive.AttachmentByIndex
              key={shownAt}
              index={shownAt}
              components={{ Attachment: ViewerPicture }}
            />
          )}
        </Lightbox>
      </PictureViewerContext.Provider>
    </MessagePicturesContext.Provider>
  );
}
