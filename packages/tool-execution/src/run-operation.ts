import { unreadableInputMessage } from "./unreadable-input";
import {
  AppError,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  INTERRUPTED_RUN_ERROR,
  POLICY_VALUES,
  assertOperationChecksRights,
  createPlatformId,
  holdsForPublishedRun,
  isAuthenticatedServicePrincipal,
  operationDenialError,
  recordsAllowedCalls,
  type ActorAccess,
  type AlwaysAllowWithheld,
  type GuardrailAnswerRef,
  type JsonObject,
  type NewOperationRun,
  type OperationAuthorization,
  type OperationCall,
  type OperationCallRuntime,
  type OperationDefinition,
  type OperationDenial,
  type OperationRun,
  type OperationRunActor,
  type PolicyResolution
} from "@work-shape/catalyst-core";
import {
  accessOf,
  authorizeRights,
  decideTarget,
  draftCallOf,
  rightsOf,
  simulateRun,
  simulationOf
} from "./draft-calls";
import {
  authorizeOrigin,
  createRunContext,
  denyRun,
  endRun,
  executeAdmitted,
  failRun,
  recordAuthorization,
  requireModuleOn,
  waitingRestriction,
  type DirectDecision,
  unrecordedRun,
  type OperationEnding,
  type OperationOutcome,
  type RunContext,
  type RunOperationDeps
} from "./operation-execution";
import {
  approvedByCaller,
  resolveGuardedPolicy,
  operationWorkspace
} from "./operation-policy-call";
import { interruptedRunError, recordedResult } from "./operation-recorded-result";
import {
  moduleToolBinding,
  moduleToolVisible,
  hiddenModuleOperation,
  moduleResource
} from "./module-calls";
import { moduleOutput } from "./module-output";
import { hashInput } from "./input-hash";
import { z } from "zod";

/**
 * How long a call waits for another person's approval before it expires unexecuted. The
 * caller then reads 409 OPERATION_EXPIRED and calls again with a new key.
 */
const PENDING_APPROVAL_EXPIRES_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a call an Agent Run holds waits for its person's confirmation (S8). */
const PENDING_CONFIRMATION_EXPIRES_AFTER_MS = 24 * 60 * 60 * 1000;

/** How long a confirmation waits in its person's Inbox, as an approval waits (OP-4b). */
const INBOX_CONFIRMATION_EXPIRES_AFTER_MS = PENDING_APPROVAL_EXPIRES_AFTER_MS;

/** How often a call looks again when the holder of its key changed while it looked. */
const IDEMPOTENCY_CLAIM_ATTEMPTS = 3;

/**
 * The one path every call of a registered operation takes, from whichever surface: validate
 * the input, start the run, check what the surface and the actor may do, resolve the policy,
 * ask the guardrails, execute, and record how it ended. A call whose input is invalid throws
 * before a run exists; every call that gets further has one.
 */
export async function runOperation(
  made: OperationCall,
  deps: RunOperationDeps,
  runtime: OperationCallRuntime = {}
): Promise<OperationOutcome> {
  let call = draftCallOf(made, runtime.workflowAgent);
  requireModuleOn(call, deps.modules);
  const registered = await deps.registry.resolve(call.operation);
  if (!registered) {
    throw new AppError("NOT_FOUND", `Operation '${call.operation}' is not registered`);
  }
  let definition = registered;
  assertOperationChecksRights(definition);
  if (definition.completion && definition.effect !== "changing") {
    // Its run stays open after the call, which only a recorded call under a key has.
    throw new AppError("INTERNAL", `Operation '${call.operation}' ends later, so it is changing`);
  }
  if (definition.effect !== call.effect) {
    throw new AppError("INTERNAL", `Operation '${call.operation}' is ${definition.effect}`);
  }
  // The surface is asked before the input is read: a caller it does not admit learns nothing
  // of the operation's input from a refused input.
  const surface = await authorizeOrigin(call, definition, deps);
  if (call.origin.kind === "agent" && definition.agentTool) {
    if (!surface.allowed || !(await moduleToolVisible(call, definition, deps)))
      throw hiddenModuleOperation();
    call = { ...call, moduleCallBinding: moduleToolBinding(call) };
  }
  if (definition.moduleRule && !surface.allowed) throw hiddenModuleOperation();
  const input = await parseInput(call, definition, runtime, surface);
  const readPages = runtime.readPages;
  if (readPages) {
    if (
      call.origin.kind !== "workflow" ||
      definition.effect !== "reading" ||
      !definition.paging ||
      definition.completion
    )
      throw new AppError(
        "VALIDATION_FAILED",
        "Only a reading Workflow operation with paging can read pages"
      );
    definition = {
      ...definition,
      execute: (_input, execution) =>
        readPages(async (pageInput, nextLink, signal, address) => {
          const current = await deps.registry.resolve(call.operation);
          if (!current) throw new AppError("NOT_FOUND", "The paged operation no longer exists");
          runtime.signal?.throwIfAborted();
          const parsed = await current.inputSchema.safeParseAsync(pageInput);
          if (!parsed.success)
            throw new AppError("VALIDATION_FAILED", "The page input does not fit the operation");
          const pageCall = { ...call, input: parsed.data };
          const surface = await authorizeOrigin(pageCall, current, deps);
          if (!surface.allowed) throw operationDenialError({ kind: "forbidden", ...surface });
          if (current.effect !== "reading" || !current.paging || current.completion)
            throw new AppError(
              "VALIDATION_FAILED",
              "The operation no longer supports a paged read"
            );
          const resolved = current.moduleRule
            ? await moduleResource(current, pageCall, deps)
            : current.action === null
              ? { resource: current.resource(parsed.data) }
              : await deps.resolveResource(current.resource(parsed.data));
          const right = await authorizeRights(
            { definition: current, call: pageCall, ...resolved, runtime },
            await rightsOf(pageCall, current, deps)
          );
          if (!right.allowed) throw operationDenialError({ kind: "forbidden", ...right });
          return current.execute(parsed.data, {
            ...execution,
            runtime: {
              ...execution.runtime,
              ...(nextLink ? { pageAddress: nextLink } : {}),
              ...(address?.previous ? { previousPageAddress: address.previous } : {}),
              ...(address ? { notePageAddress: address.resolved } : {}),
              ...(signal
                ? {
                    signal: execution.runtime.signal
                      ? AbortSignal.any([execution.runtime.signal, signal])
                      : signal
                  }
                : {})
            }
          });
        }, execution.runId)
    };
  }
  const idempotencyKey = readIdempotencyKey(call, definition);
  // A self-checked write may create the asset: its declared scope governs creation guardrails.
  const resolved =
    definition.moduleRule || call.moduleCallBinding
      ? await moduleResource(definition, { ...call, input }, deps)
      : definition.action === null && definition.effect === "changing"
        ? { resource: definition.resource(input) }
        : await deps.resolveResource(definition.resource(input));
  const { resource } = resolved;
  const now = deps.now ?? (() => new Date());
  const actor = runActor(call);
  const frozen: OperationCall = {
    ...call,
    input,
    workspaceId:
      definition.moduleRule || call.moduleCallBinding
        ? (call.workspaceId ?? resource?.workspaceId)
        : (operationWorkspace(call, resource) ?? runtime.fallbackWorkspaceId)
  };
  // The hash is kept and shown with the run, so it is never taken over a secret of the input.
  const withoutSecrets = definition.inputWithoutSecrets?.(input);
  const inputHash = hashInput(
    withoutSecrets === undefined ? input : withoutSecrets,
    call.moduleCallBinding
  );
  if (withoutSecrets !== undefined && !definition.secret) {
    // This call's input holds a secret. A held call would keep it, so the call is one that
    // never waits and keeps no answer, like an operation whose answer is the secret.
    definition = { ...definition, secret: true };
  }
  const secretInput = withoutSecrets !== undefined;
  // A module write with an unverifiable answer also holds an interrupted run. Even a
  // handler that normally retries interruptions must not be called again for that key.
  const takesInterrupted =
    definition.repeatsUnderKey === true && !definition.moduleRule && !call.moduleCallBinding;
  const admitted = async () =>
    surface.allowed &&
    (
      await authorizeRights(
        { definition, call: frozen, ...resolved, runtime },
        await rightsOf(frozen, definition, deps)
      )
    ).allowed;
  if (call.draft && definition.effect !== "reading" && idempotencyKey !== undefined) {
    // A changing call of a draft sent again under the key of a call that went live or to a
    // test target is answered by that call's run. It never carries that run out again: a
    // changing call of a draft goes live only through "Run live once" (ADR-0031).
    const find = (key: string) =>
      deps.runs.findByIdempotencyKey({
        clientInstanceId: deps.clientInstanceId,
        actor,
        idempotencyKey: key
      });
    const held = (await find(idempotencyKey)) ?? (await find(testTargetKey(idempotencyKey)));
    if (held && !runsAgain(held, takesInterrupted)) {
      if (definition.moduleRule && !(await admitted())) throw hiddenModuleOperation();
      return replay(held, definition, actor, inputHash, secretInput, deps);
    }
  }
  const target = await decideTarget({ call, definition, deps, admitted });
  // A dry run holds no key: it would only ever answer a simulation again, and the same key
  // stays free for the live call (ADR-0031). A call sent to a test target holds the key apart
  // from a live call's: a live call under the same key is carried out live, never answered
  // with what a test copy or a tester's mail answered.
  const heldKey =
    target === "dry_run" || idempotencyKey === undefined
      ? undefined
      : target === "test"
        ? testTargetKey(idempotencyKey)
        : idempotencyKey;

  for (let attempt = 0; attempt < IDEMPOTENCY_CLAIM_ATTEMPTS; attempt++) {
    const start: NewOperationRun = {
      id: createPlatformId<"OperationRunId">("oprun"),
      clientInstanceId: deps.clientInstanceId,
      operation: definition.name,
      effect: definition.effect,
      actor,
      ...(definition.personalConnection && actor.kind === "user" ? { ownerUserId: actor.id } : {}),
      workspaceId: frozen.workspaceId,
      origin: call.origin,
      target,
      conversationId: "conversationId" in call.origin ? call.origin.conversationId : undefined,
      idempotencyKey: heldKey,
      inputHash,
      correlationId: call.correlationId,
      startedAt: now().toISOString(),
      // What carries the call out is handed its key and carries out one call per key.
      ...(takesInterrupted && heldKey !== undefined ? { takesInterrupted: true as const } : {})
    };
    // Every agent call leaves a trace, including tools that project native API operations.
    // Other allowed reads leave none unless the definition records every call; refusals and
    // failures are recorded either way.
    const recorded = call.origin.kind === "agent" || recordsAllowedCalls(definition);
    let run;
    if (runtime.resumeReadingRunId) {
      const held = await deps.runs.get({
        clientInstanceId: deps.clientInstanceId,
        id: runtime.resumeReadingRunId
      });
      if (
        !readPages ||
        !held ||
        !["running", "done"].includes(held.status) ||
        !sameCall(held, definition, actor, inputHash) ||
        held.actor.id !== actor.id ||
        held.origin.kind !== "workflow" ||
        call.origin.kind !== "workflow" ||
        held.origin.workflowRunId !== call.origin.workflowRunId ||
        held.origin.stepRunId !== call.origin.stepRunId
      )
        throw new AppError("CONFLICT", "The paged operation cannot resume this call");
      if (held.status === "done") {
        const right = await authorizeRights(
          { definition, call: frozen, ...resolved, runtime },
          await rightsOf(frozen, definition, deps)
        );
        if (!surface.allowed || !right.allowed)
          throw new AppError("FORBIDDEN", "The paged call is no longer allowed");
        const output = await readPages(async () => {
          throw new AppError("CONFLICT", "A completed paged call cannot read another page");
        }, held.id);
        return { result: { status: "done", runId: held.id, output }, run: held, replayed: true };
      }
      run = held;
    } else run = recorded ? await deps.runs.create(start) : unrecordedRun(start);
    if (run) {
      const context = createRunContext({
        run,
        ...(recorded ? {} : { unrecordedStart: start }),
        definition,
        // A call a conversation caused is in that conversation's workspace, as its run says.
        call: { ...frozen, workspaceId: frozen.workspaceId ?? run.workspaceId },
        ...resolved,
        deps,
        runtime
      });
      const ending = await admitAndExecute(context, surface);
      if (
        call.moduleCallBinding &&
        call.origin.kind !== "agent" &&
        ending.run.error?.code === INTERRUPTED_RUN_ERROR.code
      )
        throw interruptedRunError(ending.run);
      return {
        ...ending,
        replayed: false,
        ...(context.unrecorded ? { unrecorded: true } : {}),
        ...(context.publishedWouldAsk ? { publishedWouldAsk: context.publishedWouldAsk } : {})
      };
    }
    if (heldKey === undefined) break;
    const held = await deps.runs.findByIdempotencyKey({
      clientInstanceId: deps.clientInstanceId,
      actor,
      idempotencyKey: heldKey
    });
    // A direct module call must still have access to the record before even a
    // conflict or a stored answer can reveal it. Other callers keep their replay rule.
    if (held && (definition.moduleRule || call.moduleCallBinding) && !(await admitted()))
      throw hiddenModuleOperation();
    // A run that may be run again is taken by the next `create`; a run that is gone frees the
    // key. Every other run answers again what it answered, to the actor that holds its key and
    // without asking for the right again: the actor had it when the call ran, and a refusal
    // now would hide an outcome that happened and invite the same change under a new key.
    if (held && !runsAgain(held, takesInterrupted)) {
      return replay(held, definition, actor, inputHash, secretInput, deps, call.moduleCallBinding);
    }
    if (held && !sameCall(held, definition, actor, inputHash)) {
      throw keyReused();
    }
  }
  throw new AppError("INTERNAL", `Operation '${definition.name}' could not start a run`);
}

/**
 * How deeply the input of a call may be nested. No operation reads an input near it. What is
 * done with an input before a run exists follows it as deep as it goes: its schema, the hash a
 * run keeps of it. An input deeper than the stack would end the call with an error of the
 * process where it should end as an input that is invalid.
 */
export const OPERATION_INPUT_MAX_DEPTH = 256;

/** Whether no value of the input is nested deeper than `OPERATION_INPUT_MAX_DEPTH`. */
function withinInputDepth(input: unknown): boolean {
  // A list of what is left to look at, so the check itself needs no stack.
  const open: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { value, depth } = next;
    if (typeof value !== "object" || value === null) continue;
    if (depth >= OPERATION_INPUT_MAX_DEPTH) return false;
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
      open.push({ value: child, depth: depth + 1 });
    }
  }
  return true;
}

/**
 * The validated input, or the refusal of a call whose input no run can be started with. The
 * schema is asked without blocking: an operation of an outside system checks its input in a
 * worker thread, and its check can end with an error of its own instead of an answer. A caller
 * the surface does not admit learns nothing of that either.
 */
async function parseInput(
  call: OperationCall,
  definition: OperationDefinition,
  runtime: OperationCallRuntime,
  surface: OperationAuthorization
): Promise<unknown> {
  const german = runtime.locale === "de";
  const unreadable = runtime.unreadableInput
    ? {
        code: runtime.unreadableInput.code,
        message: unreadableInputMessage(runtime.unreadableInput, runtime.locale)
      }
    : withinInputDepth(call.input)
      ? undefined
      : {
          code: "input_invalid",
          message: german
            ? "Die Eingabe für diesen Aufruf ist zu tief verschachtelt."
            : "Operation input is nested too deeply"
        };
  const parsed = unreadable
    ? undefined
    : await definition.inputSchema
        .safeParseAsync(call.input, {
          error: (german ? z.locales.de() : z.locales.en()).localeError
        })
        .catch((error: unknown) => {
          if (!surface.allowed) throw operationDenialError({ kind: "forbidden", ...surface });
          throw error;
        });
  if (parsed?.success) {
    return parsed.data;
  }
  if (!surface.allowed) {
    throw operationDenialError({ kind: "forbidden", ...surface });
  }
  throw new AppError(
    "VALIDATION_FAILED",
    unreadable
      ? unreadable.message
      : german
        ? "Die Eingabe für diesen Aufruf ist ungültig."
        : "Operation input is invalid",
    {
      issues: unreadable
        ? [{ code: unreadable.code, path: [], message: unreadable.message }]
        : (parsed?.error.issues ?? [])
    }
  );
}

function readIdempotencyKey(call: OperationCall, definition: OperationDefinition) {
  if (definition.effect === "reading") return undefined;
  const key = call.idempotencyKey;
  if (key === undefined) {
    // No person repeats these calls by hand: a frame, a step and a due time are run again by
    // code, and a changing call that code repeats without a key would change twice.
    if (
      call.origin.kind === "app" ||
      call.origin.kind === "workflow" ||
      call.origin.kind === "schedule"
    ) {
      throw new AppError("VALIDATION_FAILED", "This call needs an Idempotency-Key");
    }
    return undefined;
  }
  if (key.length === 0 || key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new AppError(
      "VALIDATION_FAILED",
      `An Idempotency-Key has 1 to ${IDEMPOTENCY_KEY_MAX_LENGTH} characters`
    );
  }
  return key;
}

/** The actor as the run keeps it: who, and for a delegated call through whom. */
function runActor(call: OperationCall): OperationRunActor {
  const { actor } = call;
  if (isAuthenticatedServicePrincipal(actor)) {
    return { kind: "service_principal", id: actor.id, label: actor.displayLabel };
  }
  return {
    kind: "user",
    id: actor.id,
    label: actor.displayLabel,
    ...(actor.delegatedActor ? { delegatedActor: actor.delegatedActor } : {})
  };
}

/** The key a call to a test target holds, apart from the same key of a live call. */
function testTargetKey(idempotencyKey: string): string {
  return `test:${idempotencyKey}`;
}

function sameCall(
  held: OperationRun,
  definition: OperationDefinition,
  actor: OperationRunActor,
  inputHash: string
): boolean {
  return (
    held.operation === definition.name &&
    held.inputHash === inputHash &&
    held.actor.kind === actor.kind
  );
}

/**
 * Whether the key of a failed run starts its call again. A read changed nothing. A changing
 * call does where it failed before its implementation started: one that started may have
 * changed something before it threw or was cut off. One that was cut off is made again all
 * the same where its operation says so (`repeatsUnderKey`): what carries it out is handed
 * the key and carries out one call per key.
 */
function runsAgain(run: OperationRun, takesInterrupted: boolean): boolean {
  if (run.status !== "failed") return false;
  if (run.effect === "reading" || run.error?.unexecuted === true) return true;
  return takesInterrupted && run.error?.code === INTERRUPTED_RUN_ERROR.code;
}

function keyReused(): AppError {
  return new AppError(
    "IDEMPOTENCY_KEY_REUSED",
    "This Idempotency-Key was used for another call. Send a new key."
  );
}

/** Recheck a stored module answer without starting another run. Other tools and
 * interrupted synchronous calls keep their ordinary recovery path. */
export async function replayModuleTool(
  run: OperationRun,
  call: OperationCall,
  deps: RunOperationDeps,
  runtime: OperationCallRuntime
): Promise<OperationOutcome | undefined> {
  // A withdrawn tool is no longer listed. Only ordinary tools have an unbound input hash.
  if (!deps.moduleAgentTools?.has(run.operation) && hashInput(call.input) === run.inputHash)
    return undefined;
  requireModuleOn(call, deps.modules);
  const definition = await deps.registry.resolve(run.operation);
  const binding = moduleToolBinding(call);
  const inputHash = hashInput(call.input, binding);
  if (!definition?.agentTool || !binding || inputHash !== run.inputHash)
    throw hiddenModuleOperation();
  if (run.status === "running" && !definition.completion) return undefined;
  call = { ...call, moduleCallBinding: binding };
  if (
    (await waitingRestriction(call, definition, deps)) ||
    !(await authorizeOrigin(call, definition, deps)).allowed
  )
    throw hiddenModuleOperation();
  const resolved = await moduleResource(definition, call, deps, true);
  const right = await authorizeRights(
    { call, definition, runtime, ...resolved },
    await rightsOf(call, definition, deps)
  );
  if (!right.allowed) throw hiddenModuleOperation();
  return replay(run, definition, runActor(call), inputHash, false, deps, binding);
}

/** What the same call answers again, read from the run that holds its key. */
async function replay(
  held: OperationRun,
  definition: OperationDefinition,
  actor: OperationRunActor,
  inputHash: string,
  /** The call's input held a secret, so no answer was kept whatever the answer was. */
  secretInput: boolean,
  deps: RunOperationDeps,
  moduleCallBinding?: string
): Promise<OperationOutcome> {
  if (!sameCall(held, definition, actor, inputHash)) throw keyReused();
  let run = held;
  if (definition.completion && held.resultRef?.startsWith("operation_run:")) {
    const joined = await deps.runs.get({
      clientInstanceId: deps.clientInstanceId,
      id: held.resultRef.slice("operation_run:".length)
    });
    if (
      !joined ||
      joined.operation !== definition.name ||
      (moduleCallBinding && joined.inputHash !== inputHash)
    )
      throw new AppError("INTERNAL", "The joined operation run is unavailable");
    run = joined;
  }
  const result = recordedResult(run, definition, secretInput);
  // Only an async worker stores a result outside executeAdmitted's output validation.
  if (moduleCallBinding && definition.completion && result.status === "done")
    result.output = await moduleOutput(definition, result.output, run.id);
  return { result, run, replayed: true };
}

async function admitAndExecute(
  context: RunContext,
  surface: OperationAuthorization
): Promise<OperationEnding> {
  let admitted: Admission;
  try {
    admitted = await admit(context, surface);
  } catch (error) {
    // Nothing of the operation ran: a check before it failed.
    return failRun(context, error, true);
  }
  return "ending" in admitted
    ? admitted.ending
    : executeAdmitted(context, admitted.access, admitted.decision);
}

/** A call that may run now, or how it ended before it could. */
type Admission = { ending: OperationEnding } | { access: ActorAccess; decision?: DirectDecision };

async function admit(context: RunContext, surface: OperationAuthorization): Promise<Admission> {
  const { run, definition, call, deps, now } = context;
  const rights = await rightsOf(call, definition, deps);
  // The surface and the right are asked here for every operation, so nobody without them
  // learns what the policy says or receives an approval.
  const right = await recordAuthorization(
    context,
    surface.allowed ? await authorizeRights(context, rights) : surface
  );
  if (!right.allowed) {
    return {
      ending: await denyRun(context, {
        kind: "forbidden",
        action: right.action,
        reason: right.reason,
        ...(right.message === undefined ? {} : { message: right.message }),
        ...(right.boundBy ? { boundBy: right.boundBy } : {})
      })
    };
  }

  const guarded = await resolveGuardedPolicy(context);
  if ("denial" in guarded) {
    return { ending: await denyRun(context, guarded.denial) };
  }
  const { policy, approvalAskedBy } = guarded;
  const offers = "offersAlwaysAllow" in guarded && guarded.offersAlwaysAllow === true;
  const withheld = "alwaysAllowWithheld" in guarded ? guarded.alwaysAllowWithheld : undefined;
  // What the person is shown of the guardrails where the call waits (GR-3).
  const shown = guarded.shown ?? [];
  // A call of a test run resolves `confirm` as its tester's own call when their start was the
  // confirmation. A run of the published revision runs a `confirm` too, as its publish was the
  // confirmation, except where the operation's floor asks for one: there it asks for an approval.
  if (
    call.draft?.boundBy !== undefined &&
    policy.value === "confirm" &&
    holdsForPublishedRun(definition.policyFloor)
  ) {
    context.publishedWouldAsk = "approval";
  }
  // A Workflow agent step cannot be confirmed, so its call fails before a test run would
  // simulate it: the test shows what the published run will do (CR-2).
  if (context.runtime.workflowAgent && policy.next === "await_confirmation") {
    return {
      ending: await denyRun(context, {
        kind: "policy",
        operation: definition.name,
        reason: "confirmation_unattended"
      })
    };
  }
  if (run.target === "dry_run") {
    return { ending: await simulateRun(context, policy) };
  }
  // A call a code tool's handler made waits for nobody: the call of the tool asked the policy
  // of every Connection operation it declares before the handler started (TOOL-2c). It runs
  // where the policy asks no more of it now than it asked then, when the tool's call was
  // admitted and as its handler started. A floor that rose since, such
  // as a person's own server after another Connection ran, a setting raised meanwhile, or a
  // guardrail that asks about this call's own input, would make it wait: it is refused.
  if (
    call.origin.kind === "agent" &&
    call.origin.byTool !== undefined &&
    (policy.next === "await_confirmation" || policy.next === "await_approval")
  ) {
    const { asked } = call.origin.byTool;
    if (
      guarded.guardrailAsked === true ||
      POLICY_VALUES.indexOf(policy.value) > POLICY_VALUES.indexOf(asked)
    ) {
      return {
        ending: await denyRun(context, {
          kind: "policy",
          operation: definition.name,
          reason: "confirmation_required",
          ...(approvalAskedBy ? { guardrail: approvalAskedBy } : {})
        })
      };
    }
    return { access: accessOf(rights), decision: { mode: "direct", reason: "tool_call" } };
  }
  // A subagent never waits for a decision: the call does not run, and the agent that started
  // the subagent makes it where its person is asked (CR-1).
  if (
    context.runtime.subagent &&
    (policy.next === "await_confirmation" || policy.next === "await_approval")
  ) {
    return {
      ending: await denyRun(context, {
        kind: "policy",
        operation: definition.name,
        reason: "confirmation_required"
      })
    };
  }
  // A file sent with the call lives as long as the call: nothing could carry it out later,
  // so a call with one that would wait is refused before anything waits for it.
  if (context.runtime.upload && policy.next === "await_confirmation") {
    return {
      ending: await denyRun(context, {
        kind: "policy",
        operation: definition.name,
        reason: "confirmation_required"
      })
    };
  }
  if (policy.next === "await_confirmation") {
    return {
      ending:
        policy.deliver === "inbox"
          ? await holdInInbox(context, policy, offers, shown)
          : await holdForConfirmation(context, offers, shown, withheld)
    };
  }
  if (policy.next === "await_approval") {
    const approval = await definition.approval?.(call.input, call.actor);
    if (approval && approvedByCaller(context.call, policy, approval, accessOf(rights))) {
      return {
        access: accessOf(rights),
        decision: { mode: "approved", reason: "approved_by_caller" }
      };
    }
    // Personal calls never freeze their input in an approval outside the conversation.
    // A held call is executed later, when nobody is there to be shown the secret once. An
    // approval the instance default alone asks for never gets here: the policy takes it as a
    // confirmation. So this refuses what a setting for the operation or a guardrail asked.
    if (definition.secret || definition.personalConnection) {
      return { ending: await denyRun(context, { kind: "policy", operation: definition.name }) };
    }
    const unavailable: OperationDenial = {
      kind: "policy",
      operation: definition.name,
      reason: "approval_unavailable",
      ...(approvalAskedBy ? { guardrail: approvalAskedBy } : {})
    };
    // A file sent with the call is not kept for a later approval (see above).
    if (context.runtime.upload) {
      return { ending: await denyRun(context, unavailable) };
    }
    // A call of a draft that "Run live once" sent live does not wait: an approved call is
    // executed from the registry, which holds what is published and no draft, and a test run
    // has nothing that could ask its principal again. The approval gates it by refusing it.
    if (call.draft) {
      return { ending: await denyRun(context, unavailable) };
    }
    // The approval is asked and nothing can hold the call for it: the refusal says so.
    if (!deps.approvals) {
      return { ending: await denyRun(context, unavailable) };
    }
    const expiresAt = new Date(now().getTime() + PENDING_APPROVAL_EXPIRES_AFTER_MS).toISOString();
    // The call the approval answers reads what the approval is asked about: what could change
    // meanwhile, such as the newest revision of a Page, is held beside its input, in the keys
    // the operation declares.
    const heldInput = await heldInputOf(context);
    const filed = await deps.approvals.request({
      run,
      call,
      ...(Object.keys(heldInput).length > 0 ? { heldInput } : {}),
      resource: context.resource,
      runtime: context.runtime,
      expiresAt,
      policySource: policy.source,
      ...(approval ? { approval } : {}),
      ...(shown.length > 0 ? { guardrails: shown } : {})
    });
    if (!filed) {
      return { ending: await denyRun(context, unavailable) };
    }
    const { approvalRequestId } = filed;
    const pending = await endRun(context, {
      status: "pending_approval",
      finishedAt: now().toISOString(),
      approvalRequestId,
      inputRef: `approval_request:${approvalRequestId}`,
      expiresAt
    });
    return {
      ending: {
        result: {
          status: "pending_approval",
          runId: run.id,
          approvalRequestId,
          expiresAt,
          ...(shown.length > 0 ? { guardrails: shown } : {})
        },
        waitingInput: call.input,
        run: pending
      }
    };
  }
  return {
    access: accessOf(rights),
    decision:
      "decisionMode" in policy
        ? { mode: policy.decisionMode, reason: policy.decisionReason }
        : undefined
  };
}

/**
 * Holds the call of an Agent Run for its person's confirmation: the run pauses and keeps the
 * input, and the call is executed once its person confirmed. Only the run's worker gets here
 * (`canPause`). A call whose answer holds a secret, or a draft's call sent live, cannot wait.
 */
async function holdForConfirmation(
  context: RunContext,
  /** Its person may answer "Always allow" (OP-6). */
  offersAlwaysAllow: boolean,
  /** The guardrails the card shows beside the call (GR-3). */
  guardrails: readonly GuardrailAnswerRef[],
  /** Why the card offers no "Always allow", where it says it. */
  withheld?: AlwaysAllowWithheld
): Promise<OperationEnding> {
  const { run, definition, call, now } = context;
  // A read that records only its refusals has no run that could wait.
  if (definition.secret || call.draft || context.unrecorded || call.origin.kind !== "agent") {
    return denyRun(context, { kind: "policy", operation: definition.name });
  }
  // The person is shown what the call will do where the operation can say it, such as the mail
  // as it will go out. A call its simulation refuses is refused now, before anybody is asked:
  // it changed nothing, and the live call would be refused the same way.
  let simulation: unknown;
  try {
    simulation = await simulationOf(context);
  } catch (error) {
    return failRun(context, error, true);
  }
  const expiresAt = new Date(now().getTime() + PENDING_CONFIRMATION_EXPIRES_AFTER_MS).toISOString();
  const pending = await endRun(context, {
    status: "pending_confirmation",
    finishedAt: now().toISOString(),
    ...(definition.personalConnection ? {} : { inputRef: `agent_run:${call.origin.agentRunId}` }),
    expiresAt,
    ...(offersAlwaysAllow ? { offersAlwaysAllow: true as const } : {})
  });
  return {
    result: {
      status: "pending_confirmation",
      ...(context.resource?.title ? { targetTitle: context.resource.title } : {}),
      runId: run.id,
      expiresAt,
      preview: call.input,
      ...(simulation === undefined ? {} : { simulation }),
      inputHash: run.inputHash,
      ...(offersAlwaysAllow ? { alwaysAllow: true as const } : {}),
      ...(withheld ? { alwaysAllowWithheld: withheld } : {}),
      ...(guardrails.length > 0 ? { guardrails: [...guardrails] } : {})
    },
    run: pending
  };
}

/**
 * Holds a call that acts for a person who is not present until that person confirms it in
 * their Inbox (OP-4b): an `operation_call` request with the frozen call, addressed to them
 * alone. The run waits `pending_confirmation` on that item for 7 days. A call whose answer
 * holds a secret, a draft's call, and a call nobody could address cannot wait there.
 */
async function holdInInbox(
  context: RunContext,
  policy: PolicyResolution,
  /** Its person may answer "Always allow" (OP-6). */
  offersAlwaysAllow: boolean,
  /** The guardrails the item shows beside the call (GR-3). */
  guardrails: readonly GuardrailAnswerRef[]
): Promise<OperationEnding> {
  const { run, definition, call, deps, now } = context;
  const refused: OperationDenial = { kind: "policy", operation: definition.name };
  if (
    definition.secret ||
    definition.personalConnection ||
    call.draft ||
    context.unrecorded ||
    !deps.approvals
  ) {
    return denyRun(context, refused);
  }
  const expiresAt = new Date(now().getTime() + INBOX_CONFIRMATION_EXPIRES_AFTER_MS).toISOString();
  const heldInput = await heldInputOf(context);
  // What the call is about, where its operation names it, so the item shows it as the
  // approval it may file next does: the publish review of a publish.
  const approval = await definition.approval?.(call.input, call.actor);
  const filed = await deps.approvals.request({
    run,
    call,
    ...(Object.keys(heldInput).length > 0 ? { heldInput } : {}),
    resource: context.resource,
    runtime: context.runtime,
    expiresAt,
    policySource: policy.source,
    ...(approval ? { approval } : {}),
    confirmation: true,
    ...(guardrails.length > 0 ? { guardrails } : {})
  });
  if (!filed) {
    return denyRun(context, refused);
  }
  const { approvalRequestId } = filed;
  const pending = await endRun(context, {
    status: "pending_confirmation",
    finishedAt: now().toISOString(),
    approvalRequestId,
    inputRef: `approval_request:${approvalRequestId}`,
    expiresAt,
    ...(offersAlwaysAllow ? { offersAlwaysAllow: true as const } : {})
  });
  return {
    result: {
      status: "pending_confirmation",
      ...(context.resource?.title ? { targetTitle: context.resource.title } : {}),
      runId: run.id,
      expiresAt,
      preview: call.input,
      inputHash: run.inputHash,
      approvalRequestId,
      ...(offersAlwaysAllow ? { alwaysAllow: true as const } : {}),
      ...(guardrails.length > 0 ? { guardrails: [...guardrails] } : {})
    },
    waitingInput: call.input,
    run: pending
  };
}

/** What the before-events of a call hold beside its input, in the keys its operation declares. */
async function heldInputOf(context: RunContext): Promise<JsonObject> {
  const keys = context.definition.heldInputKeys ?? [];
  const held: JsonObject = {};
  if (keys.length === 0) return held;
  for (const event of context.beforeEvents ?? []) {
    const fields = await event.heldInput?.();
    for (const key of keys) {
      const value = fields?.[key];
      if (value !== undefined) held[key] = value;
    }
  }
  return held;
}
