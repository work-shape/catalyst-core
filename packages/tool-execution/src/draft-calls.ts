import {
  AppError,
  createActorAccess,
  asUserId,
  boundedActorAccess,
  draftCallTarget,
  isAuthenticatedServicePrincipal,
  type ActingServicePrincipal,
  type ActorAccess,
  type LiveOnceSwitch,
  type OperationAuthorization,
  type OperationCall,
  type OperationDefinition,
  type OperationTarget,
  type PlatformEventName,
  type PolicyResolution
} from "@work-shape/catalyst-core";
import {
  actorAccessForCall,
  authorizeActor,
  endRun,
  failRun,
  type OperationEnding,
  type RunContext,
  type RunOperationDeps
} from "./operation-execution";

// Calls made by a draft (ADR-0031). Where a call goes is decided here, from the call's draft
// context and from the called asset, and by no caller, so an App draft, a Workflow test run
// and an agent testing a draft cannot differ.

/**
 * The call as its run keeps it. A call of a Workflow test run names in its origin the
 * principal that bounded it, whether a step or the agent of an agent step made it. Refuses a
 * draft context that bounds anything else: only a person's call from a Workflow test run is.
 */
export function draftCallOf(call: OperationCall, workflowAgent = false): OperationCall {
  if (call.draft?.kind === "agent_preview" && call.origin.kind === "agent") {
    const { asset, revisionId, part } = call.draft;
    call = {
      ...call,
      origin: { ...call.origin, draft: { kind: "agent_preview", asset, revisionId, part } }
    };
  }
  const boundBy = call.draft?.boundBy;
  if (!boundBy) return call;
  const { origin, actor } = call;
  const bounded =
    !isAuthenticatedServicePrincipal(actor) &&
    (origin.kind === "workflow" ||
      (workflowAgent && origin.kind === "agent" && actor.authSource === "workflow_test_run"));
  if (!bounded || (origin.kind !== "workflow" && origin.kind !== "agent")) {
    throw new AppError("INTERNAL", "Only a person's call from a Workflow test run is bounded");
  }
  return { ...call, origin: { ...origin, boundBy: principalRef(boundBy) } };
}

/**
 * Where the call goes, by the rule of `draftCallTarget`. A call of what is live goes live. A
 * reading call of a draft goes to the called asset's test target where one is present (a Data
 * Store's test copy), and live otherwise, with the rights of the person testing. A changing call
 * of a draft goes to the test target, also one it makes (a Data Store's first changing draft
 * call makes its copy), and is simulated where the asset has none, unless its caller switched
 * "Run live once" on for its action or step of its revision. An App call uses the switch up. A
 * call of a Workflow test run binds the switch to its run, and every call of that step in that
 * run goes live, each item of a loop and each retry. Only a call that may be made takes the
 * switch: a caller the surface or the right refuses leaves it, so nobody without the right uses
 * up a builder's switch. An operation with a test target of its own (`liveOnceTarget`) is sent
 * there by the switch instead of live: `mail.send` mails the tester alone.
 */
export async function decideTarget(input: {
  call: OperationCall;
  definition: OperationDefinition;
  deps: RunOperationDeps;
  /** Whether the surface and the right admit the call, asked only where a switch could apply. */
  admitted: () => Promise<boolean>;
}): Promise<OperationTarget> {
  const { call, definition, deps, admitted } = input;
  const { draft } = call;
  if (!draft) return "live";
  const testTarget = await definition.testTarget?.state();
  const unswitched = draftCallTarget({
    effect: definition.effect,
    liveOnce: false,
    ...(testTarget === undefined ? {} : { testTarget })
  });
  if (definition.effect === "reading") return unswitched;
  if (definition.draftTarget) return definition.draftTarget;
  if (draft.kind !== undefined) return unswitched;
  if (!deps.liveOnce || !(await admitted())) return unswitched;
  const forRun = call.origin.kind === "workflow" ? call.origin.workflowRunId : draft.workflowRunId;
  const now = deps.now ?? (() => new Date());
  const { taken, firstUse, cleared } = await deps.liveOnce.take({
    clientInstanceId: deps.clientInstanceId,
    assetId: draft.asset.id,
    revisionId: draft.revisionId,
    part: draft.part,
    switchedBy: call.actor.id,
    ...(forRun === undefined ? {} : { forRun }),
    at: now().toISOString()
  });
  for (const stale of cleared) {
    await emitSwitchEvent("live_once.cleared", stale, call, deps, { reason: "draft_changed" });
  }
  if (!taken) return unswitched;
  // A switch is used once: by the call that took it, or by the test run it was bound to.
  if (firstUse) {
    await emitSwitchEvent("live_once.used", taken, call, deps, {
      operation: definition.name,
      ...(forRun === undefined ? {} : { workflowRunId: forRun })
    });
  }
  return definition.liveOnceTarget ?? "live";
}

/** One audit row of a switch, with the asset as its subject. */
async function emitSwitchEvent(
  name: Extract<PlatformEventName, `live_once.${string}`>,
  set: LiveOnceSwitch,
  call: OperationCall,
  deps: RunOperationDeps,
  payload: Record<string, string>
): Promise<void> {
  await deps.events.emit(
    name,
    {
      kind: set.asset.kind,
      name: set.asset.name,
      revisionId: set.revisionId,
      part: set.part,
      switchedBy: set.switchedBy.id,
      ...payload
    },
    {
      actor: call.actor,
      origin: call.origin,
      workspaceId: call.workspaceId,
      correlationId: call.correlationId,
      subject: { kind: set.asset.kind, id: set.asset.id },
      phase: "after"
    }
  );
}

/** The rights a call is made with: its actor's, and in a test run the principal's beside them. */
export interface CallRights {
  own: ActorAccess;
  bound?: { principal: ActingServicePrincipal; access: ActorAccess };
}

export async function rightsOf(
  call: OperationCall,
  definition: OperationDefinition,
  deps: RunOperationDeps
): Promise<CallRights> {
  const own = await actorAccessForCall(call, definition, deps);
  const principal = call.draft?.boundBy;
  if (!principal) return { own };
  const derived = call.draft?.boundRights;
  const access =
    derived === undefined
      ? await deps.authorizer.forActor(principal)
      : createActorAccess(
          {
            kind: "service_principal",
            id: principal.id,
            clientInstanceId: principal.clientInstanceId,
            roles: [],
            permissionRefs: []
          },
          {
            holderActive: true,
            grants: derived.map((right, index) => ({
              id: `draft-${index}`,
              clientInstanceId: principal.clientInstanceId,
              holderKind: "service_principal",
              holderId: principal.id,
              action: right.action,
              effect: "allow",
              scopeKind: "asset",
              scopeId: right.assetId,
              grantedBy: asUserId(call.actor.id),
              createdAt: "1970-01-01T00:00:00.000Z"
            }))
          }
        );
  return { own, bound: { principal, access } };
}

/** What the operation is executed with: the actor's rights, bounded where the call is. */
export function accessOf(rights: CallRights): ActorAccess {
  return rights.bound
    ? boundedActorAccess(rights.own, rights.bound.access, principalRef(rights.bound.principal))
    : rights.own;
}

/**
 * Asks the operation's right of the actor and, in a test run, of the principal as a live run
 * of the published Workflow would ask it. A refusal on the principal's side names it.
 */
export async function authorizeRights(
  context: Pick<RunContext, "definition" | "call" | "resource" | "resourceNotFound" | "runtime">,
  rights: CallRights
): Promise<OperationAuthorization> {
  const own = await authorizeActor(context, rights.own);
  if (!own.allowed || !rights.bound) return own;
  const { principal, access } = rights.bound;
  const bound = await authorizeActor(
    { ...context, call: { ...context.call, actor: principal } },
    access
  );
  if (bound.allowed) return bound;
  // The operation's own sentence speaks of the person calling; the denial names the principal.
  return {
    allowed: false,
    action: bound.action,
    reason: bound.reason,
    boundBy: principalRef(principal)
  };
}

/**
 * Ends a changing call of a draft that is not made. Policy was resolved as for the live call,
 * so a refusal refused it already; the answer says whether the live call would have waited.
 * The run keeps no input and no answer, and holds no key.
 */
export async function simulateRun(
  context: RunContext,
  policy: PolicyResolution
): Promise<OperationEnding> {
  const { run, definition, call, now } = context;
  // An operation that cannot be called now is not simulated: a simulation would answer as if
  // the live call could succeed. The call fails as the live one would, and nothing ran.
  if (definition.available === false) {
    return failRun(
      context,
      new AppError(
        "CONFLICT",
        `'${definition.name}' cannot be called now, so its call was not simulated either`,
        { reason: "operation_unavailable" }
      ),
      true
    );
  }
  const wouldAsk: "confirmation" | "approval" | undefined =
    policy.next === "await_confirmation"
      ? "confirmation"
      : policy.next === "await_approval"
        ? "approval"
        : undefined;
  // An operation that simulates itself answers what it would have done, and refuses where the
  // live call would be refused: such a refusal fails the simulated call, which changed nothing.
  let output: unknown;
  if (definition.simulate) {
    try {
      output = await simulationOf(context);
    } catch (error) {
      return failRun(context, error, true);
    }
  }
  const simulated = await endRun(context, { status: "done", finishedAt: now().toISOString() });
  await context.emit("operation.simulated", "after", {
    status: "success",
    ...(wouldAsk ? { wouldAsk } : {})
  });
  return {
    result: {
      status: "dry_run",
      runId: run.id,
      // An input that holds a secret is not handed back.
      ...(definition.secret ? {} : { input: call.input }),
      ...(definition.simulate ? { output } : {}),
      ...(wouldAsk ? { wouldAsk } : {})
    },
    run: simulated
  };
}

/**
 * What the operation's own simulation answers for the call of a run (`simulate`): what a
 * changing call of a draft would have done, or what a call that waits for its person's
 * confirmation will do, as the card shows it. It throws where the live call would be refused.
 */
export async function simulationOf(context: RunContext): Promise<unknown> {
  const { run, definition, call, deps } = context;
  if (!definition.simulate) return undefined;
  return definition.simulate(call.input, {
    runId: run.id,
    actor: call.actor,
    origin: call.origin,
    ...(call.workspaceId === undefined ? {} : { workspaceId: call.workspaceId }),
    correlationId: call.correlationId,
    runtime: context.runtime,
    // The rows written inside a call name its actor and its run and share its correlation id.
    audit: deps.audit.bind({ actor: call.actor, correlationId: call.correlationId, runId: run.id }),
    target: run.target
  });
}

function principalRef(principal: ActingServicePrincipal) {
  return { id: principal.id, label: principal.displayLabel };
}
