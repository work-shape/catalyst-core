import { AttachmentPrimitive, useAuiState } from "@assistant-ui/react";
import { X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from "react";
import { cn, Spinner, ThumbnailButton } from "@work-shape/catalyst-ui";
import { managedFileIdFromUrl, useAttachmentContentContext } from "./attachment-content";
import { useOpenConversationFile } from "./conversation-file-presentation";
import { resolveFileType } from "./file-type";
import { FileTypeIcon } from "./file-type-icon";
import { useImageFailed } from "./image-failure";
import { MessagePicturesContext, type MessagePicture } from "./message-pictures";
import { rasterImageType, viewerObjectUrl } from "./viewer-object-url";
import { useTranslation } from "../../shared/i18n";

/**
 * The viewer of a sent message's pictures. Inside it a picture opens there, by the id of its
 * attachment; outside it (the composer) a picture opens as the file it is.
 */
export const PictureViewerContext = createContext<
  { open(attachmentId: string | undefined): void; close(): void } | undefined
>(undefined);

/** `row` renders the file as a full-width list entry inside a grouped attachment card. */
export type AttachmentPreviewVariant = "chip" | "row";

export function AttachmentPreview({
  removable,
  variant = "chip"
}: {
  removable: boolean;
  variant?: AttachmentPreviewVariant;
}) {
  const attachment = useAuiState((state) => state.attachment as AttachmentSnapshot);
  const picture = useAttachmentImage(attachment);
  const imageUrl = picture.url;
  const image = useImageFailed(imageUrl);
  const viewer = useContext(PictureViewerContext);
  const file = useOpenAttachmentFile(attachment, !removable);
  const { t } = useTranslation();
  const filename = attachment.name || "Attached file";
  const { opening } = file;
  const previewAvailable = file.available;
  const openPreview = file.open;

  // An image that cannot be fetched or does not decode is shown as the file it is, which opens
  // like any other.
  if (isImageAttachment(attachment) && !picture.failed && !image.failed) {
    const cardClassName = "grid gap-1 overflow-hidden rounded-md border bg-card p-1 shadow-xs";
    const shown = imageUrl ? (
      <img
        src={imageUrl}
        alt={attachment.name || t("attachmentImageFallbackAlt")}
        className={cn("w-auto max-w-full rounded object-contain", viewer ? "max-h-60" : "max-h-72")}
        onError={image.onError}
      />
    ) : (
      <span className="flex min-h-20 items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
        <FileTypeIcon type={resolveFileType({ kind: "image" })} />
        <span className="min-w-0 truncate">
          <AttachmentPrimitive.Name />
        </span>
      </span>
    );
    const captionClassName = "truncate px-1 pb-1 text-xs text-muted-foreground";
    return (
      <AttachmentPrimitive.Root className="group/attachment relative max-w-xs">
        {viewer || previewAvailable ? (
          // The thumbnail opens the picture: in the viewer of its message, or else in the
          // preview panel, as a file chip opens its file.
          <ThumbnailButton
            label={t("openArtifactPreview", { filename })}
            caption={attachment.name ? <AttachmentPrimitive.Name /> : undefined}
            loading={opening}
            onClick={viewer ? () => viewer.open(attachment.id) : openPreview}
          >
            {shown}
          </ThumbnailButton>
        ) : (
          <figure className={cardClassName}>
            {shown}
            {attachment.name ? (
              <figcaption className={captionClassName}>
                <AttachmentPrimitive.Name />
              </figcaption>
            ) : null}
          </figure>
        )}
        <RemoveAttachmentButton removable={removable} />
      </AttachmentPrimitive.Root>
    );
  }

  const row = variant === "row";
  const fileType = resolveFileType({ filename: attachment.name, mimeType: attachment.contentType });
  const fileClassName = cn(
    "items-center gap-2.5 rounded-lg text-left",
    row ? "flex w-full px-2 py-1.5" : "inline-flex max-w-full bg-muted/45 py-1.5 pr-3 pl-2.5"
  );
  // The icon keeps its box while the file opens, so the name does not move.
  const fileContents = (
    <>
      {opening ? (
        <span className="grid size-7 shrink-0 place-items-center">
          <Spinner size="sm" />
        </span>
      ) : (
        <FileTypeIcon type={fileType} className="size-7" />
      )}
      <span className="grid min-w-0">
        <span className="truncate text-label text-foreground">
          <AttachmentPrimitive.Name />
        </span>
        <span className="truncate text-caption text-muted-foreground">{t(fileType.labelKey)}</span>
      </span>
    </>
  );

  return (
    <AttachmentPrimitive.Root
      className={cn("group/attachment relative", row ? "min-w-0" : "max-w-72")}
    >
      {previewAvailable ? (
        <button
          type="button"
          className={cn(
            fileClassName,
            "cursor-pointer transition-colors",
            "hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          )}
          title={t("openArtifactPreview", { filename })}
          aria-label={t("openArtifactPreview", { filename })}
          aria-busy={opening}
          disabled={opening}
          onClick={openPreview}
        >
          {fileContents}
        </button>
      ) : (
        <div className={fileClassName}>{fileContents}</div>
      )}
      <RemoveAttachmentButton removable={removable} />
    </AttachmentPrimitive.Root>
  );
}

function RemoveAttachmentButton({ removable }: { removable: boolean }) {
  const { t } = useTranslation();
  if (!removable) {
    return null;
  }
  return (
    <AttachmentPrimitive.Remove
      className={cn(
        "absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground opacity-0 shadow-xs transition-opacity",
        "group-hover/attachment:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      )}
      aria-label={t("attachmentRemove")}
      title={t("attachmentRemove")}
    >
      <X size={12} aria-hidden="true" />
    </AttachmentPrimitive.Remove>
  );
}

/**
 * Opens an attachment in the preview panel as the conversation file it is. Only a file the
 * conversation holds can be opened, so a draft's file cannot.
 */
export function useOpenAttachmentFile(
  attachment: AttachmentSnapshot,
  enabled = true
): { available: boolean; opening: boolean; open(): void } {
  const managedFileId = managedFileIdFromAttachmentContent(attachment.content);
  const attachmentContent = useAttachmentContentContext();
  const openConversationFile = useOpenConversationFile();
  const [opening, setOpening] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const conversationId = attachmentContent?.selectedConversationId;
  const client = attachmentContent?.client;
  const filename = attachment.name || "Attached file";

  function open() {
    if (!managedFileId || !client || !conversationId || opening) {
      return;
    }
    setOpening(true);
    const done = () => {
      if (mounted.current) {
        setOpening(false);
      }
    };
    openConversationFile({ client, conversationId, fileId: managedFileId, filename }).then(
      done,
      done
    );
  }

  return {
    available: Boolean(enabled && managedFileId && client && conversationId),
    opening,
    open
  };
}

export type AttachmentSnapshot = {
  id?: string;
  type?: string;
  name?: string;
  contentType?: string;
  file?: File;
  content?: AttachmentContentPart[];
};

type AttachmentContentPart = {
  type?: string;
  image?: unknown;
  data?: unknown;
  mimeType?: string;
};

export function managedFileIdFromAttachmentContent(
  content: AttachmentContentPart[] | undefined
): string | undefined {
  for (const part of content ?? []) {
    const url =
      typeof part.data === "string"
        ? part.data
        : typeof part.image === "string"
          ? part.image
          : undefined;
    const fileId = managedFileIdFromUrl(url);
    if (fileId) {
      return fileId;
    }
  }
  return undefined;
}

type AttachmentImageSource =
  | {
      kind: "direct";
      url: string;
    }
  | {
      kind: "file";
      file: File;
    }
  | {
      kind: "managed";
      url: string;
    }
  | {
      kind: "none";
    };

/**
 * The address of an attachment's picture, once there is one, and whether it could not be
 * fetched. Inside a sent message the picture is fetched once for the message, which its
 * thumbnail and its viewer share; elsewhere (the composer) each place fetches its own.
 */
export function useAttachmentImage(attachment: AttachmentSnapshot): MessagePicture {
  const attachmentContent = useAttachmentContentContext();
  const pictures = useContext(MessagePicturesContext);
  const source = imageSourceFromAttachment(attachment);
  const sourceFile = source.kind === "file" ? source.file : undefined;
  const sourceKind = source.kind;
  const sourceUrl = source.kind === "direct" || source.kind === "managed" ? source.url : undefined;
  const managedFileId = sourceKind === "managed" ? managedFileIdFromUrl(sourceUrl) : undefined;
  const sharedFileId = pictures ? managedFileId : undefined;
  const [objectUrl, setObjectUrl] = useState<string | undefined>(undefined);
  const [fetchFailed, setFetchFailed] = useState(false);
  const subscribe = useCallback(
    (listener: () => void) => pictures?.subscribe(listener) ?? (() => undefined),
    [pictures]
  );
  const readShared = () => (sharedFileId ? pictures?.read(sharedFileId) : undefined);
  const shared = useSyncExternalStore(subscribe, readShared, readShared);

  useEffect(() => {
    if (sharedFileId) {
      pictures?.load(sharedFileId);
    }
  }, [pictures, sharedFileId]);

  useEffect(() => {
    setFetchFailed(false);
    if (sharedFileId) {
      setObjectUrl(undefined);
      return undefined;
    }

    if (sourceKind === "direct" || sourceKind === "none") {
      setObjectUrl(undefined);
      return undefined;
    }

    if (sourceKind === "file") {
      if (!sourceFile || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setObjectUrl(undefined);
        return undefined;
      }
      const nextUrl = viewerObjectUrl(sourceFile, "image");
      setObjectUrl(nextUrl);
      return () => URL.revokeObjectURL(nextUrl);
    }

    const fileId = managedFileId;
    if (!fileId || !attachmentContent?.client || !attachmentContent.selectedConversationId) {
      // Nothing can fetch the picture, so nothing waits for it.
      setObjectUrl(undefined);
      setFetchFailed(true);
      return undefined;
    }

    let active = true;
    let nextUrl: string | undefined;
    void attachmentContent.client.conversations.files
      .get_content({
        params: { conversationId: attachmentContent.selectedConversationId, fileId }
      })
      .then((blob) => {
        if (!active) {
          return;
        }
        nextUrl = viewerObjectUrl(blob, "image");
        setObjectUrl(nextUrl);
      })
      .catch(() => {
        if (active) {
          setObjectUrl(undefined);
          setFetchFailed(true);
        }
      });

    return () => {
      active = false;
      if (nextUrl) {
        URL.revokeObjectURL(nextUrl);
      }
    };
  }, [
    attachmentContent?.client,
    attachmentContent?.selectedConversationId,
    managedFileId,
    sharedFileId,
    sourceFile,
    sourceKind
  ]);

  if (sourceKind === "direct") {
    return { url: sourceUrl, failed: false };
  }
  if (sharedFileId) {
    return { url: shared?.url, failed: shared?.failed ?? false };
  }
  return { url: objectUrl, failed: fetchFailed };
}

function imageSourceFromAttachment(attachment: AttachmentSnapshot): AttachmentImageSource {
  if (!isImageAttachment(attachment)) {
    return { kind: "none" };
  }
  const contentSource = imageSourceFromContent(attachment.content);
  if (contentSource.kind !== "none") {
    return contentSource;
  }

  if (rasterImageType(attachment.contentType) && attachment.file) {
    return {
      kind: "file",
      file: attachment.file
    };
  }

  return {
    kind: "none"
  };
}

function imageSourceFromContent(
  content: AttachmentContentPart[] | undefined
): AttachmentImageSource {
  for (const part of content ?? []) {
    const image = typeof part.image === "string" ? part.image : undefined;
    if (part.type === "image" && image) {
      return image.startsWith("vivd-file://")
        ? {
            kind: "managed",
            url: image
          }
        : {
            kind: "direct",
            url: image
          };
    }

    const data = typeof part.data === "string" ? part.data : undefined;
    if (part.type === "file" && rasterImageType(part.mimeType) && data) {
      return data.startsWith("vivd-file://")
        ? {
            kind: "managed",
            url: data
          }
        : {
            kind: "direct",
            url: data
          };
    }
  }

  return {
    kind: "none"
  };
}

/** Whether the attachment is a picture a browser can show: a raster image. */
export function isImageAttachment(attachment: {
  type?: string;
  contentType?: string;
  name?: string;
}): boolean {
  return Boolean(rasterImageType(attachment.contentType));
}

/**
 * Whether the attachment is a picture at all, by its type or its name. A HEIC photo or an SVG is
 * one, though a browser shows no preview of it.
 */
export function isPictureAttachment(attachment: {
  type?: string;
  contentType?: string;
  name?: string;
}): boolean {
  return (
    isImageAttachment(attachment) ||
    resolveFileType({ filename: attachment.name, mimeType: attachment.contentType }).id === "image"
  );
}
