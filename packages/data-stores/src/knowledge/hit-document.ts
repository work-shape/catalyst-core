import {
  AppError,
  asManagedFileId,
  type AccessResource,
  type KnowledgeFiles,
  type KnowledgeHitDocument,
  type KnowledgeHitOriginal,
  type KnowledgeHitPage
} from "@work-shape/catalyst-core";
import { decodeKnowledgeText, normalizeKnowledgeText } from "./builtin/chunking";
import { isExtracted, readCopy, readExtraction } from "./index-extraction";
import { indexTargetOf } from "./index-job";
import { requireKnowledgeReadExposure, type KnowledgeCaller } from "./outside-reach";
import type { KnowledgeRuntime } from "./runtime";
import { assetResource } from "../store-audience";
import { cachePageOriginal, type KnowledgePageReader } from "./page-cache";

/**
 * The document a search hit names by its file id (KB-7c): the copy a published Knowledge Base
 * owns, of a document not withdrawn whose content was indexed, with the resource on which the
 * caller checks `knowledge_base.use`. Its text is the one the index read. `openOriginal` makes its
 * bytes readable for a page view by `reader` (KB-14), once the caller has checked that right.
 */
export async function knowledgeHitDocument(
  runtime: KnowledgeRuntime,
  files: KnowledgeFiles | undefined,
  fileId: string,
  caller: KnowledgeCaller,
  signal?: AbortSignal
): Promise<
  | {
      resource: AccessResource;
      document: Omit<KnowledgeHitDocument, "openOriginal">;
      openOriginal(
        reader: KnowledgePageReader,
        signal?: AbortSignal
      ): Promise<KnowledgeHitOriginal>;
    }
  | undefined
> {
  if (!files) return undefined;
  const file = await runtime.stores.files.getManagedFile({
    clientInstanceId: runtime.clientInstanceId,
    fileId: asManagedFileId(fileId)
  });
  if (
    file?.owner?.kind !== "knowledge_base" ||
    (file.status !== "available" && file.status !== "released")
  )
    return undefined;
  const knowledgeBaseId = file.owner.id;
  const found = await indexTargetOf(runtime, knowledgeBaseId);
  if (!found) return undefined;
  await requireKnowledgeReadExposure(
    runtime,
    { assetId: knowledgeBaseId, definition: found.definition },
    caller,
    signal
  );
  const document = await found.store.documentOfFile(file.id, signal);
  if (!document) return undefined;
  const content = { knowledgeBaseId, contentSha256: document.contentSha256 };
  const released = file.status === "released";
  // A reader may hold the hit across a withdrawal, a publish or a grant change.
  const requireCurrent = async (readSignal?: AbortSignal) => {
    if (!document.synced) return;
    const current = await found.store.documentOfFile(file.id, readSignal);
    if (
      current?.documentId !== document.documentId ||
      current.contentSha256 !== document.contentSha256
    )
      throw unavailable();
  };
  return {
    resource: assetResource(found.asset),
    // A released original is read from the page cache, fetched through its source on a miss,
    // as the cited page's chip opens it: no copy of it is kept for viewing.
    async openOriginal(reader, readSignal) {
      if (!released) {
        await requireCurrent(readSignal);
        return { kind: "copy" };
      }
      const objectKey = await cachePageOriginal(
        runtime,
        files,
        {
          knowledgeBaseId,
          knowledgeBase: found.asset.name,
          definition: found.definition,
          store: found.store,
          documentId: document.documentId,
          reader
        },
        readSignal
      );
      await requireCurrent(readSignal);
      return { kind: "page_cache", objectKey };
    },
    document: {
      fileId: file.id,
      filename: file.filename,
      ...(file.mimeType ? { mimeType: file.mimeType } : {}),
      byteSize: file.byteSize,
      checksum: file.checksum,
      knowledgeBase: found.asset.name,
      format: document.format,
      ...(document.pageCount === undefined ? {} : { pageCount: document.pageCount }),
      original: file.status,
      async pages(): Promise<KnowledgeHitPage[]> {
        if (isExtracted(document.format) || document.synced) {
          const stored = await readExtraction(files, content);
          if (stored === undefined || stored === "invalid" || stored.status !== "extracted")
            throw unavailable();
          await requireCurrent(signal);
          return stored.pages.map((page) => ({
            page: page.page,
            text: normalizeKnowledgeText(page.text)
          }));
        }
        const bytes = await readCopy(runtime, files, knowledgeBaseId, file.id);
        const text = bytes && decodeKnowledgeText(bytes);
        if (text === undefined) throw unavailable();
        return [{ page: 1, text: normalizeKnowledgeText(text) }];
      }
    }
  };
}

function unavailable(): AppError {
  return new AppError("NOT_FOUND", "The source document is no longer available.", undefined, {
    exposeMessage: true
  });
}
