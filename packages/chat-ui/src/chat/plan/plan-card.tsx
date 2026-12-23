import {
  Badge,
  Button,
  cn,
  Disclosure,
  DisclosureTrigger,
  Step,
  Steps,
  type StepState
} from "@work-shape/catalyst-ui";
import { useState } from "react";
import { useTranslation, type TranslationContextValue } from "../../shared/i18n";
import {
  planRows,
  planStartsFolded,
  type PlanRunState,
  type ShownPlan,
  type ShownPlanStep,
  type ShownPlanStepState
} from "./plan-model";

const stepStates: Record<ShownPlanStepState, StepState> = {
  done: "done",
  running: "running",
  waiting: "waiting",
  open: "queued",
  skipped: "skipped",
  stopped: "stopped",
  failed: "failed"
};

/** The plan's one line: how far it has come, or that it is done. */
export function planHeadLabel(
  plan: ShownPlan,
  run: PlanRunState,
  t: TranslationContextValue["t"]
): string {
  // Only a run that goes on or ended well reads as done, whatever its last plan said: not one
  // that was stopped or failed, and not one whose end the thread does not know.
  if (!plan.complete || run === "stopped" || run === "failed" || run === "ended") {
    return t("planProgress", { done: plan.done, total: plan.steps.length });
  }
  return plan.skipped > 0 ? t("planCompleteSkipped", { count: plan.skipped }) : t("planComplete");
}

/**
 * The agent's plan in a quiet card: a head that folds it, then the steps. Folded, it keeps its
 * head and the step the run is on. It draws no spinner, no time and no tool name: the thread's
 * activity line says what happens this second.
 */
export function PlanCard({
  plan,
  run,
  startsOpen = false,
  className
}: {
  plan: ShownPlan;
  run: PlanRunState;
  /** The plan stands unfolded, as at the head of a finished run's work history. */
  startsOpen?: boolean;
  className?: string;
}) {
  const { locale, t } = useTranslation();
  // The person's fold holds while the run stays as it is: a plan folded while the run waits
  // opens again when the run goes on.
  const [chosen, setChosen] = useState<{ run: PlanRunState; open: boolean }>();
  const open = chosen?.run === run ? chosen.open : startsOpen || !planStartsFolded(run);
  const [whole, setWhole] = useState(false);
  const rows = open
    ? planRows(plan.steps, whole)
    : plan.current
      ? [{ kind: "step" as const, step: plan.current }]
      : [];

  return (
    <Disclosure
      open={open}
      onOpenChange={(next) => setChosen({ run, open: next })}
      role="group"
      aria-label={t("planLabel")}
      data-testid="agent-plan"
      data-plan-run={run}
      className={cn("chat-agent-plan max-w-3xl rounded-lg bg-muted px-4 pt-1.5 pb-3", className)}
    >
      <DisclosureTrigger data-testid="agent-plan-head">
        {planHeadLabel(plan, run, t)}
      </DisclosureTrigger>
      {rows.length > 0 ? (
        <Steps size="compact" label={t("planLabel")} className="mt-1.5">
          {rows.map((row) =>
            row.kind === "step" ? (
              <PlanStepRow key={row.step.id} step={row.step} locale={locale} t={t} />
            ) : (
              <Step
                key={row.kind}
                state={row.kind === "done" ? "done" : "none"}
                muted
                // The line that stands for the steps to come has no marker of its own.
                marker={row.kind === "more" ? <span /> : undefined}
                className={row.kind === "more" ? "[&_[data-slot=step-marker]]:border-none" : ""}
                title={
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto px-0 text-body font-normal text-muted-foreground underline"
                    onClick={() => setWhole(true)}
                  >
                    {row.kind === "more"
                      ? t("planRowsMore", { count: row.count })
                      : row.skipped === 0
                        ? t("planRowsDone", { count: row.count })
                        : t("planRowsDoneSkipped", { count: row.count, skipped: row.skipped })}
                  </Button>
                }
              />
            )
          )}
        </Steps>
      ) : null}
    </Disclosure>
  );
}

function PlanStepRow({
  step,
  locale,
  t
}: {
  step: ShownPlanStep;
  locale: string;
  t: TranslationContextValue["t"];
}) {
  const current = step.state === "running" || step.state === "waiting";
  const badge =
    step.state === "skipped" ? t("planStepSkipped") : step.added ? t("planStepNew") : undefined;
  return (
    <Step
      state={stepStates[step.state]}
      still
      tone={step.state === "running" ? "accent" : undefined}
      // An open step is still to come: its text does not recede as a step never reached does.
      muted={step.state === "done" || step.state === "skipped"}
      data-plan-step={step.state}
      title={
        // Two lines with hyphenation, then cut. The current step is never cut.
        <span
          lang={locale}
          className={cn("[overflow-wrap:anywhere] hyphens-auto", !current && "line-clamp-2")}
        >
          {step.text}
        </span>
      }
      badge={badge === undefined ? undefined : <Badge size="sm">{badge}</Badge>}
      note={
        step.state === "stopped" ? (
          t("planStepStopped")
        ) : step.state === "failed" ? (
          <span className="text-destructive-soft-foreground">{t("planStepFailed")}</span>
        ) : undefined
      }
    />
  );
}
