import { createHash } from "node:crypto";
import {
  previewCaptureObjectPrefix,
  PREVIEW_CAPTURE_ARTIFACT_SOURCE,
  type ClientInstanceId,
  type ConversationId,
  type FileSetId,
  type ManagedArtifactId,
  type ObjectStorage,
  type PlatformStores
} from "@work-shape/catalyst-core";

/** The request ended before its picture was kept: nothing of the picture stays. */
class RequestEnded extends Error {}

/**
 * Keeps a picture of a preview (PREVIEW-SEE-1, SRV-1) as an artifact of its conversation. The
 * artifact and the request's end are one transaction: `finish` ends the request with the
 * artifact and says whether it still could. When it could not, or anything fails, the artifact
 * is rolled back and the object removed, so a picture nobody waits for stays nowhere.
 * Resolves `false` when the request had ended, and rethrows any other failure.
 */
export async function keepPreviewCapturePicture(input: {
  clientInstanceId: ClientInstanceId;
  objects: ObjectStorage;
  transaction: <Result>(fn: (stores: PlatformStores) => Promise<Result>) => Promise<Result>;
  conversationId: ConversationId;
  captureId: string;
  fileSetId: FileSetId;
  bytes: Uint8Array;
  size: { width: number; height: number };
  finish: (stores: PlatformStores, artifactId: ManagedArtifactId) => Promise<boolean>;
}): Promise<boolean> {
  const objectKey = `${previewCaptureObjectPrefix(input.conversationId)}${input.captureId}.webp`;
  await input.objects.put(objectKey, input.bytes, { contentType: "image/webp" });
  try {
    await input.transaction(async (stores) => {
      const artifact = await stores.files.createManagedArtifact({
        clientInstanceId: input.clientInstanceId,
        conversationId: input.conversationId,
        kind: "image.webp",
        objectKey,
        filename: `preview-${input.captureId}.webp`,
        mimeType: "image/webp",
        byteSize: input.bytes.byteLength,
        checksum: `sha256:${createHash("sha256").update(input.bytes).digest("hex")}`,
        metadata: {
          source: PREVIEW_CAPTURE_ARTIFACT_SOURCE,
          // Shown to the model and in the run's work, never in the conversation's files.
          purpose: "inspection",
          fileSetId: input.fileSetId,
          width: input.size.width,
          height: input.size.height
        }
      });
      if (!(await input.finish(stores, artifact.id))) throw new RequestEnded();
    });
    return true;
  } catch (error) {
    await input.objects.delete(objectKey).catch(() => undefined);
    if (error instanceof RequestEnded) return false;
    throw error;
  }
}
