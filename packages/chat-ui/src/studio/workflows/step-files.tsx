import { useEffect, useState } from "react";
import { InlineError, List, ListRow, SkeletonList } from "@work-shape/catalyst-ui";
import { formatFileBytes } from "../build-area/skill-form-model";
import { rasterImageType, viewerObjectUrl } from "../../chat/files/viewer-object-url";
import { useTranslation } from "../../shared/i18n";
import type { WorkflowStepFileView } from "./workflow-views";
import { useWorkflowsSource } from "./workflow-source";

/** An image larger than this is named but not shown. */
const PREVIEW_MAX_BYTES = 10 * 1024 * 1024;

/**
 * The files an agent step saved in its workspace, such as the screenshots of a browser: each
 * named with its size, and each image shown under its name while the row is open.
 */
export function StepFiles({
  runId,
  stepRunId,
  files,
  truncated = false
}: {
  runId: string;
  stepRunId: string;
  files: readonly WorkflowStepFileView[];
  /** The step saved more files than these. */
  truncated?: boolean;
}) {
  const { t, locale } = useTranslation();
  return (
    <section data-step-files="" className="grid min-w-0 gap-2">
      <h3 className="text-caption font-medium text-muted-foreground">
        {t("workflows.panel.stepFiles")}
      </h3>
      <List>
        {files.map((file) => {
          const image =
            rasterImageType(file.mimeType) !== undefined && file.bytes <= PREVIEW_MAX_BYTES;
          return (
            <ListRow
              key={file.id}
              size="compact"
              data-step-file={file.path}
              title={file.path}
              time={formatFileBytes(file.bytes, locale)}
              {...(image
                ? {
                    expandable: true,
                    defaultExpanded: true,
                    children: (
                      <StepImage
                        runId={runId}
                        stepRunId={stepRunId}
                        fileId={file.id}
                        name={file.path}
                      />
                    )
                  }
                : {})}
            />
          );
        })}
      </List>
      {truncated ? (
        <p className="text-caption text-muted-foreground">
          {t("workflows.panel.stepFilesTruncated", { count: files.length })}
        </p>
      ) : null}
    </section>
  );
}

function StepImage({
  runId,
  stepRunId,
  fileId,
  name
}: {
  runId: string;
  stepRunId: string;
  fileId: string;
  name: string;
}) {
  const { t } = useTranslation();
  const read = useWorkflowsSource().runs?.getStepFile;
  const [state, setState] = useState<
    { status: "loading" } | { status: "failed" } | { status: "shown"; url: string }
  >({ status: "loading" });
  useEffect(() => {
    if (!read) return undefined;
    const controller = new AbortController();
    let url: string | undefined;
    setState({ status: "loading" });
    read(runId, stepRunId, fileId, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = viewerObjectUrl(blob, "image");
        setState({ status: "shown", url });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "failed" });
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [read, runId, stepRunId, fileId]);
  if (!read) return null;
  if (state.status === "loading") return <SkeletonList rows={2} />;
  if (state.status === "failed")
    return <InlineError>{t("workflows.panel.stepFilePreviewFailed")}</InlineError>;
  return (
    <img
      src={state.url}
      alt={name}
      className="max-h-[50dvh] w-full rounded-md border border-input object-contain"
    />
  );
}
