import {
  POLICY_VALUES,
  WORKFLOW_ASSET_KIND,
  callConfirmedByCaller,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  isPersonInOwnSession,
  mayAlwaysAllow,
  offersAlwaysAllow,
  type ActorAccess,
  type AlwaysAllowWithheld,
  type OperationApproval,
  type OperationCall,
  type OperationRun,
  resolvePolicy,
  strictestOutcome,
  type GuardrailAnswerRef,
  type OperationDenial,
  type PolicyInput,
  type PolicyOwner,
  type PolicyPerson,
  type PolicyResolution,
  type PolicyTarget,
  type PolicyValue
} from "@work-shape/catalyst-core";
import {
  approvalAskedBy,
  shownGuardrailAnswers,
  askBeforeEvents,
  guardrailDenial,
  type GuardrailNamed
} from "./before-events";
import type { RunContext, RunOperationDeps } from "./operation-execution";

/** The read-only inputs shared by runtime admission and publish previews. */
export interface OperationPolicyContext {
  definition: RunContext["definition"];
  run?: Pick<OperationRun, "decision">;
  /** A preview without a caller passes no `actor`: nobody's setting applies to it. */
  call: Pick<OperationCall, "input" | "origin" | "workspaceId" | "draft" | "workflowDeleted"> &
    Partial<Pick<OperationCall, "actor">>;
  resource: RunContext["resource"];
  deps: Pick<RunOperationDeps, "policy"> & Partial<Pick<RunOperationDeps, "resolveResource">>;
  runtime: RunContext["runtime"];
  emit: RunContext["emit"];
}

// What the policy asks of one call: what it is resolved from, and what the guardrails of the
// call's before-events add to it.

/** What the policy is asked about: what the operation names itself, else its resource. */
async function targetsOf(context: OperationPolicyContext): Promise<readonly PolicyTarget[]> {
  const { call, definition, resource, runtime } = context;
  // An operation says itself what the policy is asked about where its resource does not
  // say it all. It is asked again, the same way, before a call that waited is executed.
  if (definition.policyTargets) return definition.policyTargets(call.input);
  const target = { workspaceId: call.workspaceId, assetKind: resource?.kind };
  // A module page supplies a workspace only where the resource has none. The page's choice may
  // tighten what a direct call is asked and never loosen it, so the direct call's target stays.
  const suppliedByPage =
    call.workspaceId !== undefined &&
    call.workspaceId === runtime.fallbackWorkspaceId &&
    resource?.workspaceId === undefined;
  return suppliedByPage ? [target, { assetKind: resource?.kind }] : [target];
}

/**
 * The owners of what an agent's or an App's call touches. The call keeps its own workspace for
 * its policy, its run and its approval; another workspace only tightens it, by what it set itself
 * and by its guardrails. The call's own workspace is asked here for the operation the call stands
 * for alone: what it set for the call's own name is in the call's targets already, where a person's
 * "Always allow" may still lower a `confirm`.
 */
async function ownersOf(
  { call, definition, resource, deps }: OperationPolicyContext,
  targets: readonly PolicyTarget[]
): Promise<readonly PolicyOwner[]> {
  if (!call.workspaceId || (call.origin.kind !== "agent" && call.origin.kind !== "app")) return [];
  const targetOf = async (touched: typeof resource): Promise<PolicyTarget> => ({
    // A write that checks its own rights declares its resource without reading the owner.
    workspaceId:
      touched?.workspaceId ?? (await deps.resolveResource?.(touched))?.resource?.workspaceId,
    assetKind: touched?.kind
  });
  const further = await definition.touches?.(call.input, call.origin);
  const touched: (PolicyTarget & { operation?: string })[] = [
    ...(definition.policyTargets ? targets : [await targetOf(resource)]),
    ...(further ? [{ ...(await targetOf(further.resource)), operation: further.operation }] : [])
  ];
  return touched.flatMap(({ workspaceId, operation, ...target }) => {
    if (workspaceId === undefined) return [];
    const operations = [
      ...(workspaceId === call.workspaceId ? [] : [definition.name]),
      ...(operation === undefined ? [] : [operation])
    ];
    return operations.length === 0 ? [] : [{ ...target, workspaceId, operations }];
  });
}

/**
 * What the policy is resolved from for this call, before a guardrail answered. Where the
 * personal data of the conversation raised the floor, `withoutPersonalFloor` is the same input
 * without it, so the card can say that this floor is why "Always allow" is not offered.
 */
async function policyInputOf(
  context: OperationPolicyContext
): Promise<{ input: PolicyInput; withoutPersonalFloor?: PolicyInput }> {
  const { definition, call, deps, runtime } = context;
  const callFloor = await definition.policyFloorOf?.(
    call.origin,
    call.input,
    call.actor,
    call.workspaceId
  );
  const personalFloor = await personalDataFloor(context);
  const workerCall =
    call.origin.kind === "agent" && runtime.runFence?.runId === call.origin.agentRunId;
  const person = await personOf(context);
  const targets = await targetsOf(context);
  const withFloor = (floor: PolicyValue | undefined): PolicyInput["definition"] =>
    floor === undefined
      ? definition
      : { ...definition, policyFloor: stricterPolicy(floor, definition.policyFloor) };
  const input: PolicyInput = {
    definition: withFloor(personalFloor ? stricterPolicy(personalFloor, callFloor) : callFloor),
    origin: call.origin,
    instanceDefaults: deps.policy.instanceDefaults,
    centralSettings: await deps.policy.centralSettings(),
    targets,
    owners: await ownersOf(context, targets),
    // A Workflow agent step's call is never confirmed by its caller: a published run has
    // nobody to ask, and its test run answers as that run will (CR-2).
    ...(person ? { person } : {}),
    callerCanConfirm:
      (runtime.workflowAgent !== true && callConfirmedByCaller(call)) ||
      (isAgentPublish(context) && context.run?.decision?.mode === "confirmed"),
    // A step of a run of what is published carries no draft; one of a test run always does.
    publishedRun: call.origin.kind === "workflow" && call.draft === undefined,
    // A changing call its Workflow's publish granted `within`: the test of a draft answers as
    // its published run will, inside the container its run names (AW-3).
    withinGrant:
      runtime.workflowAgent === true &&
      call.origin.kind === "agent" &&
      // Only the agent step's own call: a code tool's call inside it is the tool's to ask.
      call.origin.byTool === undefined &&
      definition.effect === "changing" &&
      (await deps.policy.withinGrant?.(call.origin.agentRunId, definition.name)) === true,
    workflowDeleted: call.workflowDeleted === true,
    // Only an Agent Run's worker holds a call for its actor's confirmation: the run pauses
    // and resumes when its person decided. The hold of the run says the worker makes the call.
    // A code tool handler's call is taken as one that could wait: `admit` makes it without
    // waiting where the tool's call asked as much already, and refuses it otherwise (TOOL-2c).
    canPause: workerCall || (call.origin.kind === "agent" && call.origin.byTool !== undefined),
    // Nobody present who could be asked, while the call acts for a person: a run marked
    // unattended, in its worker, or a CLI call sent unattended. A subagent's call never is
    // one: it is refused before it could wait (CR-1).
    personAbsent:
      (workerCall && runtime.unattended === true && runtime.subagent !== true) ||
      (call.origin.kind === "cli" && call.origin.unattended === true)
  };
  return personalFloor
    ? { input, withoutPersonalFloor: { ...input, definition: withFloor(callFloor) } }
    : { input };
}

/**
 * The floor the personal data of a conversation raises on an agent's changing call (CS-9b,
 * CS-9d): once a personal Connection ran there, a change is at least `confirm`, so no admin's
 * `allow` and no "Always allow" lets it carry that data to other people or outside unasked.
 * A change that stays with the person (`reachesOwnOnly`: the chat's own files, the person's own
 * Connection) takes none in a chat only that person reads (Felix, 2026-12-14). A read that
 * cannot be made keeps the floor.
 */
async function personalDataFloor(
  context: OperationPolicyContext
): Promise<PolicyValue | undefined> {
  const { definition, call, deps } = context;
  if (call.origin.kind !== "agent" || definition.effect !== "changing") return undefined;
  const { conversationId, agentRunId } = call.origin;
  if (!(await deps.policy.personalConversation?.(conversationId, agentRunId))) return undefined;
  if (
    definition.reachesOwnOnly === true &&
    definition.changeClass !== "outward" &&
    call.actor !== undefined &&
    !isAuthenticatedServicePrincipal(call.actor) &&
    (await deps.policy
      .readOnlyBy?.(conversationId, getSubjectUserId(call.actor))
      .catch(() => false)) === true
  ) {
    return undefined;
  }
  return "confirm";
}

/**
 * The person a call acts for and what they set for its operation (OP-6): only an agent's call
 * for a signed-in person, in chat or in their scheduled run, made with that person's own
 * identity. A Workflow's call, an agent step of a Workflow and a service principal's call act
 * for nobody who sets values, and a person's setting never reaches another person's call.
 * A call made with a key (a personal API key, an embedding host's token) or for a delegated
 * actor keeps the person's Ask me and Never but never gets their Always allow: as with
 * personal Connections, only the person's own first-party session and what it starts do.
 */
async function personOf(context: OperationPolicyContext): Promise<PolicyPerson | undefined> {
  const { call, definition, deps, runtime } = context;
  if (
    !call.actor ||
    call.origin.kind !== "agent" ||
    runtime.workflowAgent === true ||
    isAuthenticatedServicePrincipal(call.actor) ||
    !deps.policy.personSetting
  ) {
    return undefined;
  }
  const setting = await deps.policy.personSetting({
    userId: getSubjectUserId(call.actor),
    operation: definition.name
  });
  // A worker's actor is rebuilt from the run and no longer shows a key; the run recorded it.
  const workerCall = runtime.runFence?.runId === call.origin.agentRunId;
  const firstParty =
    isPersonInOwnSession(call.actor) && (!workerCall || runtime.firstPartyRun === true);
  if (!firstParty) {
    return { ...(setting && setting !== "always_allow" ? { setting } : {}), mayAlwaysAllow: false };
  }
  return {
    ...(setting ? { setting } : {}),
    mayAlwaysAllow: mayAlwaysAllow(definition, (await deps.policy.alwaysAllowLocked?.()) ?? [])
  };
}

function stricterPolicy(left: PolicyValue, right: PolicyValue | undefined): PolicyValue {
  return right !== undefined && POLICY_VALUES.indexOf(right) > POLICY_VALUES.indexOf(left)
    ? right
    : left;
}

/**
 * What the policy asks of a call once the guardrails answered, or why it is refused. Asked
 * when a call is made, and again, as the caller is then, before a call that waited for an
 * approval is executed.
 */
export async function resolveGuardedPolicy(context: OperationPolicyContext): Promise<
  | {
      policy: PolicyResolution;
      approvalAskedBy?: GuardrailNamed;
      offersAlwaysAllow?: true;
      /** Why the card offers no "Always allow" where only the personal-data floor holds it. */
      alwaysAllowWithheld?: AlwaysAllowWithheld;
      /** The answers the person is shown where the call waits (GR-3). */
      shown?: GuardrailAnswerRef[];
      /**
       * A guardrail asked for an approval of this call's input, whether or not that made the
       * policy stricter: a value set already at `approval` keeps its own source.
       */
      guardrailAsked?: true;
    }
  | { denial: OperationDenial; policy: PolicyResolution }
> {
  const { definition } = context;
  const { input: policyInput, withoutPersonalFloor } = await policyInputOf(context);
  const before = resolvePolicy(policyInput);
  if (before.next === "refuse")
    return { denial: policyDenial(before, definition.name), policy: before };
  const owners = new Set(policyInput.owners?.map(({ workspaceId }) => workspaceId));
  // The guardrails of the call's own workspace answer anyway.
  if (context.call.workspaceId) owners.delete(context.call.workspaceId);
  const answers = await askBeforeEvents(context, [...owners]);
  const guardrailOutcome = strictestOutcome(answers.map((answer) => answer.outcome));
  const policy = resolvePolicy({ ...policyInput, guardrailOutcome });
  const shown = shownGuardrailAnswers(answers);
  const withShown = shown.length > 0 ? { shown } : {};
  if (confirmsFirst(context, before, policy)) return { policy: before, ...withShown };
  // Inside a private part (SPC-3) no approval request opens: the approver would see its data.
  if (
    policy.next === "await_approval" &&
    context.call.origin.kind === "agent" &&
    (await context.deps.policy.privatePart?.(context.call.origin.agentRunId))
  ) {
    return {
      policy,
      denial: { kind: "policy", operation: definition.name, reason: "private_part" }
    };
  }
  if (policy.next !== "refuse") {
    const asking = policy.source === "guardrail" ? approvalAskedBy(answers) : undefined;
    // The card offers "Always allow" only where it would let this call run: the admin
    // permits it and no floor, guardrail or approval would still hold the call.
    const offers = offersAlwaysAllow({ ...policyInput, guardrailOutcome }, policy);
    const withheld =
      !offers &&
      policy.next === "await_confirmation" &&
      withoutPersonalFloor !== undefined &&
      personalFloorWithholds({ ...withoutPersonalFloor, guardrailOutcome });
    return {
      policy,
      ...(asking ? { approvalAskedBy: asking } : {}),
      ...(offers ? { offersAlwaysAllow: true as const } : {}),
      ...(withheld ? { alwaysAllowWithheld: "personal_data" as const } : {}),
      ...(guardrailOutcome === "require_approval" ? { guardrailAsked: true as const } : {}),
      ...withShown
    };
  }
  return {
    policy,
    denial:
      policy.source === "guardrail"
        ? guardrailDenial(
            answers,
            definition.events?.before ?? "operation.before_call",
            context.runtime.locale
          )
        : policyDenial(policy, definition.name)
  };
}

/**
 * Whether the personal-data floor is what holds a waiting call to one confirmation: without it
 * the call would run, or its card would offer "Always allow".
 */
function personalFloorWithholds(withoutFloor: PolicyInput): boolean {
  const resolution = resolvePolicy(withoutFloor);
  return resolution.next === "run" || offersAlwaysAllow(withoutFloor, resolution);
}

/**
 * The person's click precedes an approver's: an unattended CLI call asks in the Inbox;
 * an agent's App or Workflow publish asks for confirmation (and an App's audience). Both recheck the
 * guardrails after that click and wait for an approver where one still asks.
 */
function confirmsFirst(
  context: OperationPolicyContext,
  before: PolicyResolution,
  policy: PolicyResolution
): boolean {
  return (
    before.next === "await_confirmation" &&
    ((context.call.origin.kind === "cli" && before.deliver === "inbox") ||
      isAgentPublish(context)) &&
    policy.next === "await_approval"
  );
}

function isAgentPublish(context: OperationPolicyContext): boolean {
  const input = context.call.input;
  return (
    context.call.origin.kind === "agent" &&
    context.definition.name === "assets.publish" &&
    typeof input === "object" &&
    input !== null &&
    "kind" in input &&
    (input.kind === "app" || input.kind === WORKFLOW_ASSET_KIND)
  );
}

/** The refusal of a call the policy itself refused, with why where a reason names it. */
function policyDenial(policy: PolicyResolution, operation: string): OperationDenial {
  return policy.source === "workflow_deleted"
    ? { kind: "policy", operation, reason: "workflow_deleted" }
    : { kind: "policy", operation };
}

/**
 * Whether the caller's own call is the approval a guardrail asked for: they clicked in the
 * interface and hold the right where the request it would file is decided, on the approval's
 * resource (for a workspace's agent, `agent.approve` on that workspace), or on the instance
 * where the approval names none. Their Publish click, their confirmation of an agent's publish
 * and their Allow in the Inbox ask the same. A CLI origin never counts: the server cannot tell
 * a person at a terminal from an agent driving it.
 */
export function approvedByCaller(
  call: Pick<OperationCall, "origin" | "draft">,
  policy: PolicyResolution,
  approval: OperationApproval,
  access: ActorAccess
): boolean {
  return (
    policy.source === "guardrail" &&
    call.origin.kind === "user" &&
    call.draft === undefined &&
    access.authorize(approval.action, approval.resource).allowed &&
    (approval.alsoRequires ?? []).every(
      ({ action, resource }) => access.authorize(action, resource).allowed
    )
  );
}

/** A call carries its own workspace only when its surface supplies one. */
export function operationWorkspace(
  call: Pick<OperationCall, "workspaceId">,
  resource: OperationPolicyContext["resource"]
): OperationCall["workspaceId"] {
  return call.workspaceId ?? resource?.workspaceId;
}
