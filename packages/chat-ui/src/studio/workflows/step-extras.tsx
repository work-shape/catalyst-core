import {
  Button,
  CodeBlock,
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
  InlineError
} from "@work-shape/catalyst-ui";
import type { StepExtras } from "@work-shape/catalyst-workflow-ui/internal";
import { formatMoment } from "../../shared/locale-format";
import { useTranslation } from "../../shared/i18n";
import { StepFiles } from "./step-files";
import { StepPin, type StepPinControl } from "./step-pin";
import { StepRerun, type StepRerunControl } from "./step-rerun";
import type { LiveOnceControl } from "./test-run";
import { useStepTranscript } from "./workflow-data";
import type { WorkflowStepTranscriptView } from "./workflow-views";

// What the interface adds to the panel of a step, which itself only shows the step and its run.

/** What a reader who may write or start the Workflow is offered on one step. */
export function stepExtras({
  pin,
  rerun,
  liveOnce,
  run
}: {
  /** The reader's pin on the step's output for their test runs, where it is offered (EW-10). */
  pin?: StepPinControl | undefined;
  /** On an ended run: "Run again from here", or why the run is not re-run from the step (EW-11). */
  rerun?: StepRerunControl | undefined;
  /** In a test run, on a step that changes something: "Run live once" for the next test run. */
  liveOnce?: LiveOnceControl | undefined;
  /** On the page of a run: the run the step's output was taken from by a pin, if any. */
  run?: { pinnedFrom?: string | undefined } | undefined;
}): StepExtras {
  const again = rerun === undefined ? null : <StepRerun control={rerun} />;
  return {
    what: (
      <>
        {run === undefined && pin !== undefined ? <StepPin control={pin} /> : null}
        {again}
      </>
    ),
    run: liveOnce === undefined ? null : <LiveOnce control={liveOnce} />,
    output: (
      <>
        {again}
        {pin === undefined ? null : (
          <StepPin
            control={pin}
            sameAsRun={pin.pinned !== undefined && pin.pinned.runId === run?.pinnedFrom}
          />
        )}
      </>
    )
  };
}

/** How many lines of a transcript are shown. */
const TRANSCRIPT_LINES = 40;

/**
 * The transcript of an agent step's run, as `workflows.get_step_transcript` answers it for a
 * reader with run-data access: who said what, and the tools the agent called.
 */
export function StepTranscriptView({ transcript }: { transcript: WorkflowStepTranscriptView }) {
  const { t } = useTranslation();
  const code = transcript.messages
    .map((message) => {
      const speaker = t(
        message.role === "user"
          ? "workflows.panel.agentInput"
          : message.role === "tool"
            ? "workflows.panel.agentToolResult"
            : "workflows.panel.agentSpeaker"
      );
      const work = (message.toolCalls ?? [])
        .map((call) =>
          call.input === undefined
            ? call.toolName
            : `${call.toolName} ${JSON.stringify(call.input)}`
        )
        .join("\n");
      return `${speaker}: ${message.text}${work ? `\n${work}` : ""}`;
    })
    .join("\n\n");
  return (
    <Disclosure defaultOpen>
      <DisclosureTrigger>{t("workflows.panel.agentTranscript")}</DisclosureTrigger>
      <DisclosureContent>
        <CodeBlock
          label={t("workflows.panel.agentTranscript")}
          code={code}
          lineNumbers={false}
          maxLines={TRANSCRIPT_LINES}
        />
        {transcript.truncated ? (
          <p className="text-caption text-muted-foreground">
            {t("workflows.panel.agentTranscriptTruncated")}
          </p>
        ) : null}
      </DisclosureContent>
    </Disclosure>
  );
}

/** Reads an agent step's transcript while its panel is open. Nothing for a reader without it. */
export function StepTranscript({
  runId,
  stepRunId,
  following
}: {
  runId: string;
  stepRunId: string;
  following: boolean;
}) {
  const transcript = useStepTranscript({ runId, stepRunId, following });
  if (transcript === undefined) return null;
  return (
    <>
      {transcript.files?.length ? (
        <StepFiles
          runId={runId}
          stepRunId={stepRunId}
          files={transcript.files}
          truncated={transcript.filesTruncated === true}
        />
      ) : null}
      <StepTranscriptView transcript={transcript} />
    </>
  );
}

/** "Run live once" for a step of a test run: the step runs for real in the reader's next one. */
function LiveOnce({ control }: { control: LiveOnceControl }) {
  const { locale, t } = useTranslation();
  const offered = control.state === "off" || control.state === "busy" || control.state === "used";
  return (
    <section data-live-once={control.state} className="grid justify-items-start gap-2">
      {control.state === "set" ? <p className="text-body">{t("workflows.liveOnce.done")}</p> : null}
      {control.used === undefined ? null : (
        <p className="text-body">
          {t("workflows.liveOnce.used", { time: formatMoment(control.used.at, locale) })}
        </p>
      )}
      {offered ? (
        <>
          <p className="text-caption text-muted-foreground">{t("workflows.liveOnce.hint")}</p>
          <Button
            variant="outline"
            size="sm"
            loading={control.state === "busy"}
            onClick={control.switchOn}
          >
            {t(
              control.used === undefined ? "workflows.liveOnce.button" : "workflows.liveOnce.again"
            )}
          </Button>
        </>
      ) : null}
      {control.error === undefined ? null : <InlineError>{control.error}</InlineError>}
    </section>
  );
}
