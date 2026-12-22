import { Upload } from "lucide-react";
import { useState, type DragEvent } from "react";
import { useTranslation } from "../../shared/i18n";

export interface ChatFileDropzoneInput {
  enabled: boolean;
  /** No file can be taken for the moment: one dragged over the chat is not, and opens nothing. */
  waits?: boolean;
  onFilesSelected(files: File[]): void;
}

export interface ChatFileDropzoneController {
  draggingFiles: boolean;
  onChatDragEnter(event: DragEvent<HTMLElement>): void;
  onChatDragOver(event: DragEvent<HTMLElement>): void;
  onChatDragLeave(event: DragEvent<HTMLElement>): void;
  onChatDrop(event: DragEvent<HTMLElement>): void;
}

export function useChatFileDropzone(input: ChatFileDropzoneInput): ChatFileDropzoneController {
  const [draggingFiles, setDraggingFiles] = useState(false);

  function onChatDragEnter(event: DragEvent<HTMLElement>) {
    if (!input.enabled) {
      return;
    }
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    setDraggingFiles(!input.waits);
  }

  function onChatDragOver(event: DragEvent<HTMLElement>) {
    if (!input.enabled) {
      return;
    }
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = input.waits ? "none" : "copy";
    setDraggingFiles(!input.waits);
  }

  function onChatDragLeave(event: DragEvent<HTMLElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    setDraggingFiles(false);
  }

  function onChatDrop(event: DragEvent<HTMLElement>) {
    if (!input.enabled) {
      return;
    }
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    setDraggingFiles(false);
    if (input.waits) return;
    input.onFilesSelected([...event.dataTransfer.files]);
  }

  return {
    draggingFiles,
    onChatDragEnter,
    onChatDragOver,
    onChatDragLeave,
    onChatDrop
  };
}

/** The mark over an area while files are dragged over it; by default it names the chat. */
export function ChatDropOverlay({
  title,
  description
}: { title?: string; description?: string } = {}) {
  const { t } = useTranslation();
  return (
    <div className="pointer-events-none absolute inset-0 z-40 p-3">
      <div className="grid h-full w-full place-items-center rounded-xl border-2 border-dashed border-primary/70 bg-primary/5">
        <div className="inline-flex items-center gap-3 rounded-full border border-primary/30 bg-card px-5 py-2.5 text-card-foreground shadow-lg">
          <Upload size={18} className="text-primary" aria-hidden="true" />
          <div className="grid gap-0.5 text-left">
            <strong className="text-sm font-semibold leading-none">
              {title ?? t("fileDropTitle")}
            </strong>
            <span className="text-xs text-muted-foreground">
              {description ?? t("fileDropDescription")}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function hasDraggedFiles(event: DragEvent<HTMLElement>): boolean {
  return [...event.dataTransfer.types].includes("Files");
}
