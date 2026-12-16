import { AttachmentPrimitive, useAuiState } from "@assistant-ui/react";
import { useContext } from "react";
import { Button, Spinner, ThumbnailTile } from "@work-shape/catalyst-ui";
import {
  isImageAttachment,
  PictureViewerContext,
  useAttachmentImage,
  useOpenAttachmentFile,
  type AttachmentSnapshot
} from "./attachment-preview";
import { resolveFileType } from "./file-type";
import { FileTypeIcon } from "./file-type-icon";
import { useImageFailed } from "./image-failure";
import { useTranslation } from "../../shared/i18n";

/**
 * One picture of a sent message as a small square tile. A picture the browser shows opens in
 * the message's viewer. One it cannot show (a HEIC photo, a file that cannot be fetched or does
 * not decode) is a tile with the file's icon and name, and opens as the file it is.
 */
export function AttachmentThumbnail({ className }: { className?: string }) {
  const { t } = useTranslation();
  const attachment = useAuiState((state) => state.attachment as AttachmentSnapshot);
  const viewer = useContext(PictureViewerContext);
  const picture = useAttachmentImage(attachment);
  const image = useImageFailed(picture.url);
  const file = useOpenAttachmentFile(attachment);
  const filename = attachment.name || t("attachmentFallbackName");
  const viewable = isImageAttachment(attachment) && !picture.failed && !image.failed;

  return (
    <AttachmentPrimitive.Root className={className} data-attachment-thumbnail="">
      <ThumbnailTile
        label={t("openArtifactPreview", { filename })}
        loading={file.opening}
        disabled={!viewable && !file.available}
        onClick={viewable && viewer ? () => viewer.open(attachment.id) : file.open}
      >
        {viewable && picture.url ? (
          <img src={picture.url} alt="" onError={image.onError} />
        ) : (
          <>
            <FileTypeIcon type={resolveFileType({ kind: "image" })} />
            <span className="max-w-full truncate text-caption">{filename}</span>
          </>
        )}
      </ThumbnailTile>
    </AttachmentPrimitive.Root>
  );
}

/** A thumbnail the narrow two-row grid has no room for. The wide grid shows it. */
export function WideAttachmentThumbnail() {
  return <AttachmentThumbnail className="hidden @sm:block" />;
}

/**
 * The picture of the attachment at its full size, as the viewer shows it. One that cannot be
 * fetched or does not decode says so and opens as the file it is.
 */
export function ViewerPicture() {
  const { t } = useTranslation();
  const attachment = useAuiState((state) => state.attachment as AttachmentSnapshot);
  const viewer = useContext(PictureViewerContext);
  const picture = useAttachmentImage(attachment);
  const image = useImageFailed(picture.url);
  const file = useOpenAttachmentFile(attachment);

  if (picture.failed || image.failed) {
    return (
      <span className="grid justify-items-center gap-3 text-label text-muted-foreground">
        <FileTypeIcon type={resolveFileType({ kind: "image" })} className="size-10" />
        {t("imageViewerNoPreview")}
        {file.available ? (
          // The file opens beside the chat, which the viewer covers, so the viewer closes.
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              file.open();
              viewer?.close();
            }}
          >
            {t("imageViewerOpenFile")}
          </Button>
        ) : null}
      </span>
    );
  }
  if (!picture.url) {
    return <Spinner />;
  }
  return (
    <img
      src={picture.url}
      alt={attachment.name || t("attachmentImageFallbackAlt")}
      onError={image.onError}
    />
  );
}
