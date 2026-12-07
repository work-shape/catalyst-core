import type { ApiClient, ArtifactPreviewResponse } from "@work-shape/catalyst-api-client";
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";
import { ArtifactPreviewFrame, ArtifactPreviewMessage } from "./artifact-preview-shell";
import { viewerObjectUrl, type FileViewer } from "./viewer-object-url";
import {
  artifactDisplayFilename,
  getArtifactPreviewKind,
  readArtifactImagePagesPreview,
  type ArtifactFileType,
  type ToolArtifactDownloadRef,
  type ToolArtifactImagePagesPreview
} from "../tools/tool-artifacts";

const ARTIFACT_PREVIEW_POLL_DELAYS_MS = [1000, 2000, 3000, 5000, 5000, 5000, 5000, 5000] as const;

type ReadyArtifactPreview = Extract<ArtifactPreviewResponse, { status: "ready" }>;

export type ArtifactSourceFallbackKind = FileViewer;

export type ArtifactPreviewView =
  | {
      kind: "loading";
      fallbackKind?: ArtifactSourceFallbackKind;
    }
  | {
      kind: "pending";
      pollDelayMs?: number;
      fallbackKind?: ArtifactSourceFallbackKind;
    }
  | {
      kind: "ready";
      preview: ReadyArtifactPreview;
      refreshing: boolean;
      fallbackKind?: ArtifactSourceFallbackKind;
    }
  | {
      kind: "failed";
      errorCode?: string;
      retryable: boolean;
      fallbackKind?: ArtifactSourceFallbackKind;
    }
  | {
      kind: "unsupported";
      errorCode?: string;
      fallbackKind?: ArtifactSourceFallbackKind;
    }
  | {
      kind: "error";
      fallbackKind?: ArtifactSourceFallbackKind;
    };

export function artifactPreviewPollDelayMs(input: {
  status: ArtifactPreviewResponse["status"];
  pendingAttempt: number;
}): number | undefined {
  if (input.status !== "pending") {
    return undefined;
  }
  return ARTIFACT_PREVIEW_POLL_DELAYS_MS[
    Math.min(input.pendingAttempt, ARTIFACT_PREVIEW_POLL_DELAYS_MS.length - 1)
  ];
}

export function createArtifactPreviewView(input: {
  artifact: ToolArtifactDownloadRef;
  preview?: ArtifactPreviewResponse;
  refreshing: boolean;
  apiError: boolean;
  pendingAttempt: number;
}): ArtifactPreviewView {
  const fallbackKind = getArtifactSourceFallbackKind(input.artifact);
  if (input.apiError) {
    return { kind: "error", fallbackKind };
  }
  if (!input.preview) {
    return { kind: "loading", fallbackKind };
  }
  if (input.preview.status === "ready") {
    return {
      kind: "ready",
      preview: input.preview,
      refreshing: input.refreshing,
      fallbackKind
    };
  }
  if (input.preview.status === "pending") {
    return {
      kind: "pending",
      pollDelayMs: artifactPreviewPollDelayMs({
        status: input.preview.status,
        pendingAttempt: input.pendingAttempt
      }),
      fallbackKind
    };
  }
  if (input.preview.status === "failed") {
    return {
      kind: "failed",
      errorCode: input.preview.errorCode,
      retryable: input.preview.retryable === true,
      fallbackKind
    };
  }
  return {
    kind: "unsupported",
    errorCode: input.preview.errorCode,
    fallbackKind
  };
}

export function shouldUseLiveArtifactPreviewState(artifact: ToolArtifactDownloadRef): boolean {
  const previewKind = getArtifactPreviewKind(artifact);
  return (
    previewKind === "image-pages" || previewKind === "document" || previewKind === "presentation"
  );
}

export function getArtifactSourceFallbackKind(
  artifact: ToolArtifactDownloadRef
): ArtifactSourceFallbackKind | undefined {
  const descriptor =
    `${artifact.mimeType ?? ""} ${artifact.kind ?? ""} ${artifact.filename ?? ""}`.toLowerCase();
  if (
    descriptor.includes("image/png") ||
    descriptor.includes("image/jpeg") ||
    descriptor.includes("image/webp") ||
    descriptor.includes("image/gif") ||
    artifactPreviewDescriptorHasExtension(descriptor, ["png", "jpg", "jpeg", "webp", "gif"])
  ) {
    return "image";
  }
  if (
    descriptor.includes("application/pdf") ||
    artifactPreviewDescriptorHasExtension(descriptor, ["pdf"])
  ) {
    return "pdf";
  }
  if (
    descriptor.includes("text/") ||
    descriptor.includes("application/json") ||
    descriptor.includes("markdown") ||
    artifactPreviewDescriptorHasExtension(descriptor, ["txt", "md", "csv", "json", "html", "rtf"])
  ) {
    return "text";
  }
  return undefined;
}

export interface ImagePagesArtifactPreviewLoadPlan {
  key: string;
  pages: ToolArtifactImagePagesPreview["pages"];
}

export function createImagePagesArtifactPreviewLoadPlan(
  artifact: ToolArtifactDownloadRef
): ImagePagesArtifactPreviewLoadPlan | undefined {
  const preview = readArtifactImagePagesPreview(artifact);
  return preview
    ? {
        key: JSON.stringify(preview.pages.map((page) => page.artifactId)),
        pages: preview.pages
      }
    : undefined;
}

export function LiveArtifactPreview({
  artifact,
  client,
  conversationId,
  fileType
}: {
  artifact: ToolArtifactDownloadRef;
  client: ApiClient;
  conversationId: string;
  fileType: ArtifactFileType;
}) {
  const { t } = useTranslation();
  const embeddedPreviewKey = artifactPreviewStateKey(artifact.preview);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [state, setState] = useState<{
    apiError: boolean;
    pendingAttempt: number;
    preview?: ArtifactPreviewResponse;
    refreshing: boolean;
  }>(() => ({
    apiError: false,
    pendingAttempt: 0,
    preview: artifact.preview,
    refreshing: Boolean(artifact.preview)
  }));

  useEffect(() => {
    let cancelled = false;
    let initialized = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const poll = (pendingAttempt: number) => {
      setState((current) => ({
        apiError: false,
        pendingAttempt,
        preview: current.preview,
        refreshing: true
      }));
      const params = { conversationId, artifactId: artifact.artifactId };
      const read = !initialized
        ? client.conversations.artifacts.start_preview({ params })
        : client.conversations.artifacts.get_preview({ params });
      void read
        .then((preview) => {
          initialized = true;
          if (cancelled) {
            return;
          }
          setState({
            apiError: false,
            pendingAttempt,
            preview,
            refreshing: false
          });
          const delay = artifactPreviewPollDelayMs({
            status: preview.status,
            pendingAttempt
          });
          if (delay !== undefined) {
            timeout = setTimeout(() => poll(pendingAttempt + 1), delay);
          }
        })
        .catch(() => {
          if (cancelled) {
            return;
          }
          setState((current) => ({
            apiError: !current.preview,
            pendingAttempt,
            preview: current.preview,
            refreshing: false
          }));
          timeout = setTimeout(
            () => poll(pendingAttempt + 1),
            artifactPreviewPollDelayMs({ status: "pending", pendingAttempt }) ?? 5000
          );
        });
    };

    setState((current) => {
      const preview =
        current.preview?.artifactId === artifact.artifactId ? current.preview : artifact.preview;
      return {
        apiError: false,
        pendingAttempt: 0,
        preview,
        refreshing: Boolean(preview)
      };
    });
    poll(0);

    return () => {
      cancelled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
    };
  }, [artifact.artifactId, client, conversationId, embeddedPreviewKey, refreshNonce]);

  function retryPreview() {
    setRetrying(true);
    void client.conversations.artifacts
      .retry_preview({ params: { conversationId, artifactId: artifact.artifactId } })
      .then((preview) => {
        setState({
          apiError: false,
          pendingAttempt: 0,
          preview,
          refreshing: false
        });
        setRefreshNonce((value) => value + 1);
      })
      .catch(() => {
        setState((current) => ({
          ...current,
          apiError: true,
          refreshing: false
        }));
      })
      .finally(() => {
        setRetrying(false);
      });
  }

  const view = createArtifactPreviewView({
    artifact,
    apiError: state.apiError,
    pendingAttempt: state.pendingAttempt,
    preview: state.preview,
    refreshing: state.refreshing
  });

  if (view.kind === "ready") {
    return (
      <ArtifactPreviewFrame>
        <ImagePagesArtifactPreview
          artifact={{ ...artifact, preview: view.preview }}
          client={client}
          conversationId={conversationId}
          fileType={fileType}
        />
      </ArtifactPreviewFrame>
    );
  }

  if (view.kind === "loading" || view.kind === "pending") {
    return (
      <ArtifactPreviewMessage
        fileType={fileType}
        title={t(view.kind === "pending" ? "artifactPreviewCreating" : "artifactPreviewLoading")}
        detail={artifactDisplayFilename(artifact)}
      />
    );
  }

  if (view.kind === "failed") {
    return (
      <ArtifactPreviewMessage
        fileType={fileType}
        title={t("artifactPreviewFailed")}
        detail={artifactPreviewStatusDetail(artifact, view.errorCode)}
        action={
          view.retryable ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={retryPreview}
              disabled={retrying}
            >
              <RotateCcw aria-hidden="true" />
              <span>{retrying ? t("artifactPreviewRetrying") : t("artifactPreviewRetry")}</span>
            </Button>
          ) : undefined
        }
      />
    );
  }

  if (view.kind === "unsupported") {
    return (
      <ArtifactPreviewMessage
        fileType={fileType}
        title={t("artifactPreviewUnavailable")}
        detail={artifactPreviewStatusDetail(artifact, view.errorCode)}
      />
    );
  }

  return (
    <ArtifactPreviewMessage
      fileType={fileType}
      title={t("artifactPreviewFailed")}
      detail={artifactDisplayFilename(artifact)}
    />
  );
}

function ImagePagesArtifactPreview({
  artifact,
  client,
  conversationId,
  fileType
}: {
  artifact: ToolArtifactDownloadRef;
  client: ApiClient;
  conversationId: string;
  fileType: ArtifactFileType;
}) {
  const { t } = useTranslation();
  const previewPlan = createImagePagesArtifactPreviewLoadPlan(artifact);
  if (!previewPlan) {
    return (
      <ArtifactPreviewMessage
        fileType={fileType}
        title={t("artifactPreviewUnavailable")}
        detail={artifactDisplayFilename(artifact)}
      />
    );
  }

  return (
    <div className="h-full overflow-auto bg-slate-100">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-6 py-6">
        {artifact.preview?.truncated && artifact.preview.pageCount ? (
          <div className="rounded-md border bg-background px-4 py-3 text-sm text-muted-foreground">
            {t("artifactPreviewPartial", {
              shown: previewPlan.pages.length,
              total: artifact.preview.pageCount
            })}
          </div>
        ) : null}
        {previewPlan.pages.map((page, index) => (
          <LazyArtifactPreviewPage
            key={page.artifactId}
            client={client}
            conversationId={conversationId}
            page={page}
            alt={imagePageAltText(artifact, page, index)}
          />
        ))}
      </div>
    </div>
  );
}

function LazyArtifactPreviewPage({
  client,
  conversationId,
  page,
  alt
}: {
  client: ApiClient;
  conversationId: string;
  page: ToolArtifactImagePagesPreview["pages"][number];
  alt: string;
}) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(client.browserManagedDownloads);
  const [url, setUrl] = useState<string | undefined>(() =>
    client.browserManagedDownloads
      ? client.urlFor("conversations.artifacts.get_content", {
          params: { conversationId, artifactId: page.artifactId },
          query: { inline: "true" }
        })
      : undefined
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (visible || !containerRef.current) {
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || client.browserManagedDownloads) {
      return undefined;
    }
    let active = true;
    let objectUrl: string | undefined;
    void client.conversations.artifacts
      .get_content({ params: { conversationId, artifactId: page.artifactId } })
      .then((blob) => {
        objectUrl = viewerObjectUrl(blob, "image");
        if (active) {
          setUrl(objectUrl);
        } else {
          URL.revokeObjectURL(objectUrl);
        }
      })
      .catch(() => {
        if (active) {
          setFailed(true);
        }
      });
    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [client, conversationId, page.artifactId, visible]);

  return (
    <div
      ref={containerRef}
      className="grid min-h-64 place-items-center rounded-sm bg-white shadow-sm ring-1 ring-border/70"
    >
      {failed ? (
        <span className="p-6 text-sm text-muted-foreground">{t("artifactPreviewFailed")}</span>
      ) : url ? (
        <img
          src={url}
          alt={alt}
          loading="lazy"
          className="mx-auto block h-auto w-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="p-6 text-sm text-muted-foreground">{t("artifactPreviewLoading")}</span>
      )}
    </div>
  );
}

function artifactPreviewDescriptorHasExtension(value: string, extensions: string[]): boolean {
  return extensions.some((extension) =>
    new RegExp(`\\.${escapeArtifactPreviewRegExp(extension)}(?:\\s|$)`, "iu").test(value)
  );
}

function escapeArtifactPreviewRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function artifactPreviewStateKey(preview: ArtifactPreviewResponse | undefined): string {
  if (!preview) {
    return "";
  }
  if (preview.status !== "ready") {
    return `${preview.status}:${preview.artifactId}`;
  }
  return `${preview.status}:${preview.artifactId}:${preview.pages.map((page) => page.artifactId).join("|")}`;
}

function artifactPreviewStatusDetail(
  artifact: ToolArtifactDownloadRef,
  errorCode: string | undefined
): string {
  const filename = artifactDisplayFilename(artifact);
  return errorCode ? `${filename}: ${errorCode}` : filename;
}

function imagePageAltText(
  artifact: ToolArtifactDownloadRef,
  page: ToolArtifactImagePagesPreview["pages"][number],
  index: number
): string {
  const ordinal = page.slideNumber ?? page.pageNumber ?? index + 1;
  return `${artifactDisplayFilename(artifact)} ${ordinal}`;
}
