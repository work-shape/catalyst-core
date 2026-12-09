import {
  ComposerPrimitive,
  useComposer,
  useComposerRuntime,
  useThreadRuntime
} from "@assistant-ui/react";
import { AlertCircle, FolderCheck, Library, Paperclip, RotateCcw, X } from "lucide-react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { DraftAttachment } from "@work-shape/catalyst-api-client";
import { Button, Chip, ChipList, ComposerFrame, cn, Spinner } from "@work-shape/catalyst-ui";
import { scrollEdgeFadeStyle, useScrollEdgeFade } from "@work-shape/catalyst-ui";
import type { AgentSelectableModel, ReasoningEffort } from "../workspace/agent-model-selection";
import { AttachmentPreview } from "../files/attachment-preview";
import { resolveFileType } from "../files/file-type";
import { FileTypeIcon } from "../files/file-type-icon";
import { ContextIndicator } from "./context-indicator";
import { useComposerFocusRequest } from "./composer-focus-request";
import { ModelPicker } from "./model-picker";
import { useTranslation, type TranslationContextValue } from "../../shared/i18n";
import { FollowUpQueue, useFollowUpQueue } from "./follow-up-queue";
import { holdsFiles, shouldQueueSend, type SendBlock } from "./send-block";
import { ComposerAction } from "./composer-action";
import {
  browserRecords,
  DictationButton,
  DictationNotice,
  useComposerDictation,
  type DictationPlace
} from "./composer-dictation";
import { followUpModeOfSend } from "./follow-up-shortcut";
import { AddFromProjectButton } from "../projects/add-from-project";
import { ChatInputNotice } from "../guardrails/chat-input-notice";
import { useChatShare } from "../share/chat-share";
import { ShareChips, ShareMenu, useComposerMention, useShareSendBlock } from "../share/share-menu";

export interface LocalUploadingAttachment {
  id: string;
  filename: string;
  byteSize: number;
  mimeType?: string;
  /**
   * A file waits in the composer of a new conversation and uploads once the message is sent. An
   * unpacked .zip leaves a line (`note`) where its upload was, for a moment: nothing to send.
   * A file whose upload failed stays, saying why (`error`), to be retried or removed.
   */
  status: "uploading" | "staged" | "unpacked" | "failed";
  note?: string;
  error?: string;
}

export function AssistantComposer({
  attachments,
  localUploadingAttachments,
  sendBlock: givenSendBlock,
  sendQueued,
  conversationRunning,
  optimisticPending,
  attachmentsEnabled,
  attachmentAccept,
  selectableModels,
  personalData,
  selectedModelBindingId,
  selectedReasoningEffort,
  showContextIndicator,
  contextSnapshot,
  costConversationId,
  focusRequestId,
  onCancelRun,
  onSelectModelBinding,
  onSelectReasoningEffort,
  onFilesSelected,
  onRemoveAttachment,
  onRetryAttachment,
  onQueueSend,
  onSubmitMessage,
  chip,
  inputLabel,
  knowledgeBases = [],
  dictation: dictationPlace
}: {
  attachments: DraftAttachment[];
  localUploadingAttachments: LocalUploadingAttachment[];
  sendBlock?: SendBlock;
  /** A send is waiting for a loading block to lift. */
  sendQueued: boolean;
  conversationRunning?: boolean;
  optimisticPending?: boolean;
  attachmentsEnabled: boolean;
  attachmentAccept: string;
  /** The active agent's own model first, then the models users may pick instead. */
  selectableModels: AgentSelectableModel[];
  /** The conversation holds data from personal connections; blocked models show disabled. */
  personalData?: boolean;
  selectedModelBindingId: string | undefined;
  selectedReasoningEffort: ReasoningEffort | undefined;
  showContextIndicator: boolean;
  contextSnapshot:
    | {
        inputTokens: number;
        compactThresholdTokens: number;
      }
    | undefined;
  /** The conversation whose cost so far the context indicator shows, where the instance shows it. */
  costConversationId?: string | undefined;
  focusRequestId: number;
  onCancelRun: () => void;
  onSelectModelBinding: (modelBindingId: string) => void;
  onSelectReasoningEffort: (modelBindingId: string, effort: ReasoningEffort) => void;
  onFilesSelected: (files: File[]) => void;
  onRemoveAttachment: (attachmentId: string) => void;
  onRetryAttachment: (attachmentId: string) => void;
  /** Remembers a send asked for during a loading block; it goes out once the block lifts. */
  onQueueSend: (text: string) => void;
  onSubmitMessage?: (text: string) => boolean;
  /**
   * A chip in the frame's first row that says where the message goes, such as the project a new
   * chat starts in. The field and its controls move one row down.
   */
  chip?: ReactNode;
  /** The field's accessible name where the chip says more than the placeholder. */
  inputLabel?: string;
  /** The Knowledge Bases the agent answers from that the person may read, named under the card. */
  knowledgeBases?: ReadonlyArray<{ name: string; title: string; description?: string }>;
  /**
   * Set where the instance turns speech into text (STT-1): the microphone left of Send, for
   * the chat it names or a new one.
   */
  dictation?: DictationPlace;
}) {
  const { t } = useTranslation();
  // With a chip the field stands in the second row, and its controls in the third once it grows.
  const fieldRow = chip ? "row-start-2" : "row-start-1";
  const grownRow = chip ? "row-start-3" : "row-start-2";
  const currentText = useComposer((state) => state.text);
  const composerShellRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const attachmentActionRef = useRef<HTMLSpanElement | null>(null);
  const composerControlsRef = useRef<HTMLDivElement | null>(null);
  const previousComposerLayoutRef = useRef<ComposerLayoutSnapshot | null>(null);
  const composerLayoutAnimationsRef = useRef<Animation[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dictation = useComposerDictation(dictationPlace ?? {}, composerInputRef);
  const [records] = useState(browserRecords);
  const offersDictation = Boolean(dictationPlace) && records;
  const hasAttachments = attachments.length > 0 || localUploadingAttachments.length > 0;
  // The people picked with @ are shared with before the message goes (CHAT-SHARE-2): while
  // that runs, or where one was refused, Send waits.
  const share = useChatShare();
  const mention = useComposerMention(composerInputRef, currentText);
  const shareSendBlock = useShareSendBlock();
  const sendBlock = givenSendBlock ?? shareSendBlock;
  const submitBlocked = Boolean(sendBlock);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const composerRuntime = useComposerRuntime();
  const threadRuntime = useThreadRuntime();
  const followUps = useFollowUpQueue();
  // While a run goes, a message waits in the conversation's queue and starts as the next turn.
  const queuesFollowUp = Boolean(conversationRunning && followUps);
  // The reader's own mode, or with the modifier the other one (FU-2). The server queues a
  // steer that cannot reach the run, such as one into someone else's run.
  // Sends the message once the picked people read the chat. It goes through the runtime, not the form:
  // the form's handler of the last render still holds the share's block of Send.
  const resubmit = useCallback(() => {
    if (composerRuntime.getState().canSend) composerRuntime.send();
  }, [composerRuntime]);
  const clearText = useCallback(() => composerRuntime.setText(""), [composerRuntime]);
  const queueFollowUp = useCallback(
    (otherMode = false) => {
      const currentText = composerRuntime.getState().text;
      const text = currentText.trim();
      if (!followUps || followUps.queueing || text.length === 0) {
        return;
      }
      // Once the picked people read the chat, the follow-up goes as it would have.
      if (share?.beforeSend(currentText, () => queueFollowUp(otherMode), clearText)) return;
      followUps.queue(
        text,
        () => {
          // Text typed while the message went out stays in the field.
          if (composerRuntime.getState().text === currentText) {
            composerRuntime.setText("");
          }
        },
        followUpModeOfSend(followUps.mode, otherMode)
      );
    },
    [clearText, composerRuntime, followUps, share]
  );
  // A keystroke updates the composer before React renders it. Submission reads that current
  // state, so a fast Enter or click never sends the previous render's text (or starter).
  // Readiness is read the same way: an open conversation sends through the thread runtime,
  // which takes up a lifted block one render after the composer does, and a run can start or
  // end between renders. An Enter the runtime would still ignore waits.
  const runtimeReady = useCallback(
    () =>
      Boolean(onSubmitMessage) ||
      composerRuntime.getState().canSend ||
      threadRuntime.getState().isRunning,
    [composerRuntime, onSubmitMessage, threadRuntime]
  );
  // A picture or file may go without text: in an open conversation once one is ready, on the
  // start page as soon as one waits to upload with the message.
  const attachmentsGoAlone =
    !submitBlocked &&
    !queuesFollowUp &&
    (onSubmitMessage
      ? holdsFiles(localUploadingAttachments)
      : attachments.some((attachment) => attachment.status === "ready"));
  const sendWithoutText = useCallback(() => {
    if (onSubmitMessage) {
      onSubmitMessage("");
      return;
    }
    // The thread runtime's own send needs text; the ready attachments join the message.
    void threadRuntime.append({ role: "user", content: [] });
  }, [onSubmitMessage, threadRuntime]);
  // A message of chips alone: its text goes, and the pictures and files waiting with it are
  // sent on their own once the people read the chat.
  const sendChipsOnly = useCallback(() => {
    clearText();
    if (attachmentsGoAlone) sendWithoutText();
  }, [attachmentsGoAlone, clearText, sendWithoutText]);
  const queueSend = useCallback(() => {
    const { text } = composerRuntime.getState();
    if (shouldQueueSend({ sendBlock, sendQueued, text, runtimeReady: runtimeReady() })) {
      onQueueSend(text);
    }
  }, [composerRuntime, onQueueSend, runtimeReady, sendBlock, sendQueued]);
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      if (
        !submitBlocked &&
        !queuesFollowUp &&
        share?.beforeSend(composerRuntime.getState().text, resubmit, sendChipsOnly)
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (submitBlocked || queuesFollowUp) {
        event.preventDefault();
        event.stopPropagation();
        if (!submitBlocked) {
          queueFollowUp();
        }
        return;
      }
      if (!onSubmitMessage) {
        // The form can still hold a disabled send callback from its previous render after
        // the conversation becomes ready. Submit through the runtime as it stands now.
        event.preventDefault();
        event.stopPropagation();
        if (composerRuntime.getState().canSend) composerRuntime.send();
        return;
      }
      if (onSubmitMessage(composerRuntime.getState().text)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [
      composerRuntime,
      onSubmitMessage,
      queueFollowUp,
      queuesFollowUp,
      resubmit,
      sendChipsOnly,
      share,
      submitBlocked
    ]
  );
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      // The open @ menu takes its keys first: arrows, Enter, Tab and Escape.
      if (mention.onKeyDown(event)) return;
      if (
        event.key !== "Enter" ||
        event.shiftKey ||
        event.altKey ||
        event.nativeEvent.isComposing
      ) {
        return;
      }
      // Cmd+Enter (Ctrl+Enter) sends in the other mode during a run, and just sends without one.
      const otherMode = event.ctrlKey || event.metaKey;

      if (queuesFollowUp && !submitBlocked) {
        event.preventDefault();
        queueFollowUp(otherMode);
        return;
      }
      if (attachmentsGoAlone && composerRuntime.getState().text.trim().length === 0) {
        event.preventDefault();
        sendWithoutText();
        return;
      }
      if (submitBlocked || !runtimeReady()) {
        event.preventDefault();
        queueSend();
        return;
      }
      if (!onSubmitMessage) {
        return;
      }

      event.preventDefault();
      onSubmitMessage(composerRuntime.getState().text);
    },
    [
      attachmentsGoAlone,
      composerRuntime,
      mention,
      onSubmitMessage,
      queueFollowUp,
      queueSend,
      queuesFollowUp,
      runtimeReady,
      sendWithoutText,
      submitBlocked
    ]
  );

  const inputFade = useScrollEdgeFade<HTMLTextAreaElement>();
  // Text scrolled out above or below fades at that edge. The field takes the mask alone: its
  // own style type knows no other property of the library's.
  const inputFadeMask = scrollEdgeFadeStyle(inputFade.overflow);
  const inputFadeStyle = inputFadeMask && {
    maskImage: inputFadeMask.maskImage,
    WebkitMaskImage: inputFadeMask.WebkitMaskImage
  };
  useComposerFocusRequest(composerInputRef, focusRequestId);

  useLayoutEffect(() => {
    const shell = composerShellRef.current;
    const input = composerInputRef.current;
    const controls = composerControlsRef.current;
    if (!shell || !input || !controls) {
      return;
    }

    const updateExpandedState = () => {
      const compactInputWidth = getCompactComposerInputWidth(
        shell,
        attachmentActionRef.current,
        controls,
        attachmentsEnabled
      );
      setComposerExpanded(
        shouldExpandComposer(currentText, textareaWrapsAtWidth(input, compactInputWidth))
      );
    };

    updateExpandedState();
    const resizeObserver = new ResizeObserver(updateExpandedState);
    resizeObserver.observe(shell);
    resizeObserver.observe(controls);
    return () => resizeObserver.disconnect();
  }, [attachmentsEnabled, currentText]);

  // Grid placement changes immediately; replay the previous screen position so
  // the input and controls glide into their new rows instead of snapping.
  useLayoutEffect(() => {
    const input = composerInputRef.current;
    const controls = composerControlsRef.current;
    if (!input || !controls) {
      return;
    }

    const nextLayout: ComposerLayoutSnapshot = {
      expanded: composerExpanded,
      input: input.getBoundingClientRect(),
      attachment: attachmentActionRef.current?.getBoundingClientRect(),
      controls: controls.getBoundingClientRect()
    };
    const previousLayout = previousComposerLayoutRef.current;
    previousComposerLayoutRef.current = nextLayout;

    if (
      !previousLayout ||
      previousLayout.expanded === composerExpanded ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    for (const animation of composerLayoutAnimationsRef.current) {
      animation.cancel();
    }

    composerLayoutAnimationsRef.current = [
      animateComposerLayoutShift(input, previousLayout.input, nextLayout.input, composerExpanded),
      attachmentActionRef.current && previousLayout.attachment && nextLayout.attachment
        ? animateComposerLayoutShift(
            attachmentActionRef.current,
            previousLayout.attachment,
            nextLayout.attachment
          )
        : undefined,
      animateComposerLayoutShift(controls, previousLayout.controls, nextLayout.controls)
    ].filter((animation): animation is Animation => Boolean(animation));
  });

  return (
    <ComposerPrimitive.Root className="relative grid w-full gap-2" onSubmitCapture={handleSubmit}>
      <ChatInputNotice onSendAnyway={() => composerInputRef.current?.form?.requestSubmit()} />
      {offersDictation ? <DictationNotice dictation={dictation} /> : null}
      <FollowUpQueue />
      <ComposerPrimitive.Attachments>
        {() => <AttachmentPreview removable />}
      </ComposerPrimitive.Attachments>
      {mention.menu ? <ShareMenu menu={mention.menu} /> : null}
      <ShareChips />
      {hasAttachments ? (
        <DraftAttachmentList
          attachments={attachments}
          localUploadingAttachments={localUploadingAttachments}
          onRemoveAttachment={onRemoveAttachment}
          onRetryAttachment={onRetryAttachment}
        />
      ) : null}
      <ComposerPrimitive.AttachmentDropzone disabled asChild>
        <ComposerFrame
          ref={composerShellRef}
          className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-1"
        >
          {chip ? (
            <div className="col-span-3 col-start-1 row-start-1 flex min-w-0 px-1 pt-0.5">
              {chip}
            </div>
          ) : null}
          {attachmentsEnabled ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                className="sr-only"
                multiple
                accept={attachmentAccept}
                onChange={(event) => {
                  const files = [...(event.currentTarget.files ?? [])];
                  event.currentTarget.value = "";
                  if (files.length > 0) {
                    onFilesSelected(files);
                  }
                }}
              />
              <span
                ref={attachmentActionRef}
                className={cn(
                  "col-start-1 flex shrink-0 items-center",
                  composerExpanded ? grownRow : fieldRow
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-9 shrink-0 rounded-full text-muted-foreground"
                  title={t("addAttachment")}
                  aria-label={t("addAttachment")}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip size={16} aria-hidden="true" />
                </Button>
                <AddFromProjectButton className="rounded-full" />
              </span>
            </>
          ) : null}
          <ComposerPrimitive.Input
            ref={(node) => {
              composerInputRef.current = node;
              inputFade.ref.current = node;
            }}
            className={cn(
              // The field starts 8 px under the composer's top line (the shell's padding and
              // this margin), so text that scrolls is cut clear of the rounded corner. Margin
              // and padding together keep a single line where it was. The field grows to the
              // library's cap and scrolls from there.
              "mt-0.5 max-h-(--layout-composer-max) min-h-8.5 min-w-0 resize-none bg-transparent px-2 pt-1 pb-1.5 text-sm leading-6 outline-none placeholder:text-muted-foreground",
              fieldRow,
              attachmentsEnabled ? "col-start-2" : "col-span-2 col-start-1",
              composerExpanded && "col-span-3 col-start-1 min-h-11.5 w-full"
            )}
            style={inputFadeStyle}
            onScroll={inputFade.onScroll}
            placeholder={t("messagePlaceholder")}
            aria-label={inputLabel}
            {...mention.inputProps}
            rows={1}
            submitMode={onSubmitMessage ? "none" : "enter"}
            // Escape closes the open @ menu, not the run.
            cancelOnEscape={!mention.open}
            onKeyDown={handleKeyDown}
            onSelect={mention.onCaretChange}
            // A pasted picture uploads like a picked file. The library's own paste keeps it in
            // the browser, where the message goes without it.
            addAttachmentOnPaste={false}
            onPaste={(event) => {
              mention.onPaste();
              const files = [...event.clipboardData.files];
              if (!attachmentsEnabled || files.length === 0) return;
              event.preventDefault();
              onFilesSelected(files);
            }}
          />
          <div
            ref={composerControlsRef}
            className={cn(
              "col-start-3 flex min-w-0 items-end gap-1",
              composerExpanded ? grownRow : fieldRow
            )}
          >
            {offersDictation ? <DictationButton dictation={dictation} /> : null}
            <ComposerAction
              sendBlock={sendBlock}
              sendQueued={sendQueued}
              conversationRunning={conversationRunning}
              optimisticPending={optimisticPending}
              currentText={currentText}
              canQueueFollowUp={Boolean(followUps)}
              queueingFollowUp={followUps?.queueing ?? false}
              followUpMode={followUps?.mode ?? "queue"}
              steersOwnRun={followUps?.ownRun ?? false}
              onCancelRun={onCancelRun}
              onQueueFollowUp={() => queueFollowUp()}
              onQueueSend={queueSend}
              onSubmitMessage={
                onSubmitMessage ??
                (share && share.chips.length > 0
                  ? (text) => share.beforeSend(text, resubmit, sendChipsOnly)
                  : undefined)
              }
              onSendWithoutText={attachmentsGoAlone ? sendWithoutText : undefined}
            />
          </div>
        </ComposerFrame>
      </ComposerPrimitive.AttachmentDropzone>
      {/*
       * Under the card, in one row and muted: at the left what the agent answers from, at the
       * right which model answers and how full the context is. The field keeps what writes and
       * sends the message: attach, the text, dictation and send. After the field in the
       * document, so the keys reach the field and send first, then the Knowledge Bases, the
       * model and the context. The row is one line at every width: the Knowledge Bases without
       * room stand behind "+3", then the model's name gives way. With nothing to show it takes
       * no room.
       */}
      <div
        data-testid="composer-below"
        className="-mt-1 -mb-2 flex min-w-0 items-center justify-end gap-0.5 px-1 empty:hidden"
      >
        {knowledgeBases.length === 0 ? null : (
          // The labels send nothing, and each says on hover or focus what it holds.
          <div className="mr-2 min-w-28 flex-1 basis-0">
            <ChipList
              label={t("chatKnowledge")}
              size="sm"
              tone="quiet"
              moreLabel={(count) => t("chatKnowledgeMore", { count })}
            >
              {knowledgeBases.map((knowledgeBase) => (
                <Chip
                  key={knowledgeBase.name}
                  size="sm"
                  tone="quiet"
                  className="max-w-[min(100%,14rem)]"
                  leading={<Library aria-hidden="true" />}
                  description={knowledgeBase.description}
                  accessibleLabel={t("chatKnowledgeTag", { title: knowledgeBase.title })}
                >
                  {knowledgeBase.title}
                </Chip>
              ))}
            </ChipList>
          </div>
        )}
        <ModelPicker
          models={selectableModels}
          personalData={personalData}
          selectedModelBindingId={selectedModelBindingId}
          reasoningEffort={selectedReasoningEffort}
          disabled={conversationRunning}
          above={composerShellRef}
          onSelectModelBinding={onSelectModelBinding}
          onSelectReasoningEffort={onSelectReasoningEffort}
        />
        {showContextIndicator && contextSnapshot ? (
          <ContextIndicator
            inputTokens={contextSnapshot.inputTokens}
            compactThresholdTokens={contextSnapshot.compactThresholdTokens}
            costConversationId={costConversationId}
          />
        ) : null}
      </div>
    </ComposerPrimitive.Root>
  );
}

type AttachmentChipStatus = DraftAttachment["status"] | LocalUploadingAttachment["status"];

interface AttachmentChipItem {
  id: string;
  filename: string;
  note?: string;
  error?: string;
  mimeType?: string;
  byteSize: number;
  status: AttachmentChipStatus;
  removable: boolean;
  retryable: boolean;
}

const ATTACHMENT_FADE_HEIGHT = "1rem";

function DraftAttachmentList({
  attachments,
  localUploadingAttachments,
  onRemoveAttachment,
  onRetryAttachment
}: {
  attachments: DraftAttachment[];
  localUploadingAttachments: LocalUploadingAttachment[];
  onRemoveAttachment: (attachmentId: string) => void;
  onRetryAttachment: (attachmentId: string) => void;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState({ above: false, below: false });

  const items: AttachmentChipItem[] = [
    ...localUploadingAttachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      ...(attachment.note === undefined ? {} : { note: attachment.note }),
      ...(attachment.error === undefined ? {} : { error: attachment.error }),
      mimeType: attachment.mimeType,
      byteSize: attachment.byteSize,
      status: attachment.status,
      removable: attachment.status === "staged" || attachment.status === "failed",
      retryable: attachment.status === "failed"
    })),
    ...attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      byteSize: attachment.byteSize,
      status: attachment.status,
      removable: true,
      retryable: attachment.status === "failed"
    }))
  ].sort(
    (left, right) => attachmentAttentionRank(left.status) - attachmentAttentionRank(right.status)
  );

  const files = items.filter((item) => item.status !== "unpacked");
  const totalBytes = files.reduce((sum, item) => sum + item.byteSize, 0);
  const failedCount = files.filter(
    (item) => item.status === "failed" || item.status === "unsupported"
  ).length;

  const syncOverflow = useCallback(() => {
    const node = listRef.current;
    if (!node) {
      return;
    }
    const above = node.scrollTop > 1;
    const below = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
    setOverflow((previous) =>
      previous.above === above && previous.below === below ? previous : { above, below }
    );
  }, []);

  useLayoutEffect(() => {
    syncOverflow();
    const node = listRef.current;
    if (!node || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(syncOverflow);
    observer.observe(node);
    return () => observer.disconnect();
  }, [syncOverflow, items.length]);

  return (
    <div className="grid gap-1.5">
      {files.length > 1 ? (
        <div className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <Paperclip size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">
              {files.length === 1
                ? t("attachmentsSummaryOne", { size: formatFileSize(totalBytes) })
                : t("attachmentsSummary", {
                    count: files.length,
                    size: formatFileSize(totalBytes)
                  })}
              {failedCount > 0 ? ` · ${t("attachmentsFailedCount", { count: failedCount })}` : null}
            </span>
          </span>
          {attachments.length > 1 ? (
            <button
              type="button"
              className="shrink-0 rounded px-1 py-0.5 underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
              onClick={() => {
                for (const attachment of attachments) {
                  onRemoveAttachment(attachment.id);
                }
              }}
            >
              {t("attachmentsRemoveAll")}
            </button>
          ) : null}
        </div>
      ) : null}
      {/* Paint containment keeps offscreen grid rows out of the thread's
          scrollable overflow while this nested list remains scrollable. */}
      <div className="max-h-36 overflow-hidden [contain:paint]">
        <div
          ref={listRef}
          className="grid max-h-36 gap-1.5 overflow-y-auto sm:grid-cols-2"
          style={{
            maskImage: attachmentFadeMask(overflow),
            WebkitMaskImage: attachmentFadeMask(overflow)
          }}
          onScroll={syncOverflow}
        >
          {items.map((item) =>
            item.note !== undefined ? (
              <span
                key={item.id}
                role="status"
                data-testid="zip-unpacked-note"
                className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/45 px-2.5 py-2 text-label text-foreground sm:col-span-2"
              >
                <FolderCheck
                  size={16}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="truncate">{item.note}</span>
              </span>
            ) : (
              <AttachmentChip
                key={item.id}
                filename={item.filename}
                mimeType={item.mimeType}
                byteSize={item.byteSize}
                status={item.status}
                error={item.error}
                onRemove={item.removable ? () => onRemoveAttachment(item.id) : undefined}
                onRetry={item.retryable ? () => onRetryAttachment(item.id) : undefined}
              />
            )
          )}
        </div>
      </div>
    </div>
  );
}

function attachmentAttentionRank(status: AttachmentChipStatus): number {
  if (status === "failed" || status === "unsupported") {
    return 0;
  }
  return status === "ready" || status === "staged" || status === "deleted" || status === "unpacked"
    ? 2
    : 1;
}

function attachmentFadeMask(overflow: { above: boolean; below: boolean }): string | undefined {
  if (!overflow.above && !overflow.below) {
    return undefined;
  }
  const stops = [
    overflow.above ? `transparent 0, #000 ${ATTACHMENT_FADE_HEIGHT}` : "#000 0",
    overflow.below ? `#000 calc(100% - ${ATTACHMENT_FADE_HEIGHT}), transparent 100%` : "#000 100%"
  ];
  return `linear-gradient(to bottom, ${stops.join(", ")})`;
}

function AttachmentChip({
  filename,
  mimeType,
  byteSize,
  status,
  error,
  onRemove,
  onRetry
}: {
  filename: string;
  mimeType?: string;
  byteSize: number;
  status: AttachmentChipStatus;
  /** Why its upload failed, where the composer knows. */
  error?: string;
  onRemove?: () => void;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const failed = status === "failed" || status === "unsupported";
  const pending = status === "uploading" || status === "queued" || status === "preprocessing";

  const fileType = resolveFileType({ filename, mimeType });

  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-lg border bg-muted/45 py-1.5 pr-2 pl-2.5",
        failed ? "border-destructive/40" : "border-border"
      )}
      title={error === undefined ? filename : `${filename}: ${error}`}
    >
      <FileTypeIcon type={fileType} className="size-7" />
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-label text-foreground">{filename}</span>
        {/* The second line says what the file is and how large, or where its upload stands. */}
        <span
          className={cn(
            "flex min-w-0 items-center gap-1 text-caption",
            failed ? "text-destructive" : "text-muted-foreground"
          )}
        >
          {failed ? (
            <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
          ) : pending ? (
            <Spinner size="xs" className="shrink-0" />
          ) : null}
          <span className="truncate">
            {failed && error !== undefined
              ? error
              : failed || pending
                ? attachmentStatusLabel(status, t)
                : `${t(fileType.labelKey)} · ${formatFileSize(byteSize)}`}
          </span>
          {failed || pending ? null : (
            <span className="sr-only">{attachmentStatusLabel(status, t)}</span>
          )}
        </span>
      </span>
      {onRetry ? (
        <button
          type="button"
          className="grid size-5 shrink-0 place-items-center rounded transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
          aria-label={t("attachmentRetry")}
          title={t("attachmentRetry")}
          onClick={onRetry}
        >
          <RotateCcw size={13} aria-hidden="true" />
        </button>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
          aria-label={t("attachmentRemove")}
          title={t("attachmentRemove")}
          onClick={onRemove}
        >
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

function attachmentStatusLabel(
  status: AttachmentChipStatus,
  t: TranslationContextValue["t"]
): string {
  switch (status) {
    case "failed":
      return t("attachmentStatusFailed");
    case "unsupported":
      return t("attachmentStatusUnsupported");
    case "uploading":
      return t("attachmentStatusUploading");
    case "queued":
      return t("attachmentStatusQueued");
    case "preprocessing":
      return t("attachmentStatusPreparing");
    default:
      return t("attachmentStatusReady");
  }
}

function formatFileSize(byteSize: number): string {
  if (byteSize < 1024) {
    return `${byteSize} B`;
  }
  if (byteSize < 1024 * 1024) {
    return `${Math.round(byteSize / 102.4) / 10} KB`;
  }
  return `${Math.round(byteSize / 1024 / 102.4) / 10} MB`;
}

function shouldExpandComposer(text: string, wrapsAtCompactWidth = false): boolean {
  return text.includes("\n") || wrapsAtCompactWidth;
}

function getCompactComposerInputWidth(
  shell: HTMLDivElement,
  attachment: HTMLElement | null,
  controls: HTMLDivElement,
  attachmentsEnabled: boolean
): number {
  const style = window.getComputedStyle(shell);
  const contentWidth =
    shell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const gapCount = attachmentsEnabled ? 2 : 1;
  const occupiedWidth =
    controls.offsetWidth + (attachmentsEnabled ? (attachment?.offsetWidth ?? 0) : 0);
  return Math.max(1, contentWidth - occupiedWidth - parseFloat(style.columnGap) * gapCount);
}

function textareaWrapsAtWidth(input: HTMLTextAreaElement, width: number): boolean {
  if (input.value.length === 0) {
    return false;
  }

  const style = window.getComputedStyle(input);
  const lineHeight = parseFloat(style.lineHeight);
  const singleLineHeight =
    lineHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const measurementInput = input.cloneNode() as HTMLTextAreaElement;
  measurementInput.value = input.value;
  measurementInput.tabIndex = -1;
  measurementInput.setAttribute("aria-hidden", "true");
  Object.assign(measurementInput.style, {
    position: "fixed",
    left: "-10000px",
    top: "0",
    width: `${width}px`,
    height: "0",
    minHeight: "0",
    maxHeight: "none",
    overflow: "hidden",
    visibility: "hidden"
  });
  document.body.append(measurementInput);
  const wraps = measurementInput.scrollHeight > singleLineHeight + 1;
  measurementInput.remove();
  return wraps;
}

interface ComposerLayoutSnapshot {
  expanded: boolean;
  input: DOMRect;
  attachment: DOMRect | undefined;
  controls: DOMRect;
}

function animateComposerLayoutShift(
  element: HTMLElement,
  previous: DOMRect,
  next: DOMRect,
  revealAddedWidth = false
): Animation | undefined {
  const x = previous.x - next.x;
  const y = previous.y - next.y;
  const clippedWidth = revealAddedWidth ? Math.max(0, next.width - previous.width) : 0;
  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && clippedWidth < 0.5) {
    return undefined;
  }

  return element.animate(
    [
      {
        transform: `translate3d(${x}px, ${y}px, 0)`,
        clipPath: `inset(0 ${clippedWidth}px 0 0)`
      },
      {
        transform: "translate3d(0, 0, 0)",
        clipPath: "inset(0)"
      }
    ],
    {
      duration: 180,
      easing: "cubic-bezier(0.2, 0, 0, 1)"
    }
  );
}
