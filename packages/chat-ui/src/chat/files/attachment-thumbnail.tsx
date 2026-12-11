import { AttachmentPrimitive, useAuiState } from "@assistant-ui/react";
import { useContext } from "react";
import { Spinner, ThumbnailTile } from "@work-shape/catalyst-ui";
import {
  isImageAttachment,
  PictureViewerContext,
  useAttachmentImageUrl,
  useOpenAttachmentFile,
  type AttachmentSnapshot
} from "./attachment-preview";
import { resolveFileType } from "./file-type";
import { FileTypeIcon } from "./file-type-icon";
import { useImageFailed } from "./image-failure";
import { useTranslation } from "../../shared/i18n";

/**
 * One picture of a sent message as a small square tile. A picture the browser shows opens in
 * the message's viewer. One it cannot show (a HEIC photo, a file that does not decode) is a tile
 * with the file's icon and name, and opens as the file it is.
 */
export function AttachmentThumbnail({ className }: { className?: string }) {
  const { t } = useTranslation();
  const attachment = useAuiState((state) => state.attachment as AttachmentSnapshot);
  const viewer = useContext(PictureViewerContext);
  const imageUrl = useAttachmentImageUrl(attachment);
  const image = useImageFailed(imageUrl);
  const file = useOpenAttachmentFile(attachment);
  const filename = attachment.name || t("attachmentFallbackName");
  const viewable = isImageAttachment(attachment) && !image.failed;

  return (
    <AttachmentPrimitive.Root className={className} data-attachment-thumbnail="">
      <ThumbnailTile
        label={t("openArtifactPreview", { filename })}
        loading={file.opening}
        disabled={!viewable && !file.available}
        onClick={viewable && viewer ? () => viewer.open(attachment.id) : file.open}
      >
        {viewable && imageUrl ? (
          <img src={imageUrl} alt="" onError={image.onError} />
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

/** The picture of the attachment at its full size, as the viewer shows it. */
export function ViewerPicture() {
  const { t } = useTranslation();
  const attachment = useAuiState((state) => state.attachment as AttachmentSnapshot);
  const imageUrl = useAttachmentImageUrl(attachment);
  const image = useImageFailed(imageUrl);

  if (image.failed) {
    return (
      <span className="grid justify-items-center gap-2 text-label text-muted-foreground">
        <FileTypeIcon type={resolveFileType({ kind: "image" })} className="size-10" />
        {t("imageViewerNoPreview")}
      </span>
    );
  }
  if (!imageUrl) {
    return <Spinner />;
  }
  return (
    <img
      src={imageUrl}
      alt={attachment.name || t("attachmentImageFallbackAlt")}
      onError={image.onError}
    />
  );
}
