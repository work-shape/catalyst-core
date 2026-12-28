import { apiOperations } from "@work-shape/catalyst-api-contract";
import {
  AppError,
  CONNECTION_OPERATION_PREFIX,
  createPersonLabelLookup,
  requireUnmarkedConversation,
  WORKFLOW_ACTIONS,
  WORKFLOW_ASSET_KIND,
  WORKFLOW_OUTSIDE_TRIGGER,
  WORKFLOW_WEBHOOK_LIMITS,
  answersOutsideClient,
  auditActorFromIdentity,
  isAuthenticatedServicePrincipal,
  isOutsideCall,
  type AccessResource,
  type ActorAccess,
  type AuthenticatedIdentity,
  type OperationAuthorization,
  type OperationOrigin,
  type OperationRunActor,
  type OperationResource,
  type ClientInstanceId,
  type PlatformStores,
  type WorkflowRunError,
  type WorkflowRunStartedFrom,
  type WorkflowRunView,
  type WorkflowStepRunView
} from "@work-shape/catalyst-core";
import { paginate, pageScope, readablePage, storePage } from "../http/paging";

import { decide } from "../assets/asset-access";
import type { ModuleRoutes, RouteRegistration } from "../http/route";
import { listedWorkflowActions, workflowOf } from "../workflows/workflow-listing";
import type { WorkflowRunsPort } from "../workflows/workflow-runs-port";
import { connectionTitles, type AssetTitleSource } from "../publish-narrative/asset-titles";

type WorkflowSubjects = {
  clientInstanceId: ClientInstanceId;
  stores: {
    conversations: Pick<PlatformStores["conversations"], "getConversation" | "createdAsset">;
    /** Whose name a run shows as who started it, as it is now. Without it, the stored one. */
    users?: Pick<PlatformStores["users"], "getUser">;
  } & AssetTitleSource["stores"];
};

/** The module these operations belong to. */
const WORKFLOWS_MODULE = "workflows";

/** What a caller may do with a run, decided on the Workflow of the run or on no Workflow. */
type RunDecision = (
  run: WorkflowRunView | undefined,
  resource: AccessResource
) => OperationAuthorization | Promise<OperationAuthorization>;

/** Root runs read once for one request, and whether its outside caller may read each root. */
interface RootReads {
  readRun(id: string): Promise<WorkflowRunView | undefined>;
  readsRoot(rootRunId: string): Promise<boolean>;
}

/**
 * The runs of a Workflow: the start by hand, the test run of its draft, the reads and the cancel. Each is an operation
 * of the registry and brings its check, because the right is decided on the Workflow the
 * call or its run names. The right of the caller opens the call and nothing more: a run acts
 * with the grants of the service principal its Workflow names.
 *
 * The assembly registers them through the seam of the module, with the engine of the process.
 * Without an engine, which is an instance with the module off, the module gate refuses each
 * call before it reaches one of them.
 */
export function createWorkflowRoutes(
  workflows: WorkflowRunsPort | undefined,
  subjects: WorkflowSubjects
): RouteRegistration {
  return (route) => registerWorkflowRoutes(route, workflows, subjects);
}

function registerWorkflowRoutes(
  route: ModuleRoutes,
  workflows: WorkflowRunsPort | undefined,
  subjects: WorkflowSubjects
): void {
  function required(): WorkflowRunsPort {
    if (!workflows) throw new AppError("NOT_FOUND", "This instance has no Workflows");
    return workflows;
  }

  /**
   * Decided on the Workflow of the run, or on no Workflow where no run has the id. A run whose
   * Workflow refuses the caller is decided as one that does not exist, so a right or a deny on
   * one Workflow tells nobody which run ids there are: the caller is refused the same way, or
   * let through to the same `NOT_FOUND` (`runOf`).
   */
  async function authorizeOnRun(
    runId: string,
    decideOn: RunDecision
  ): Promise<OperationAuthorization> {
    const run = await workflows?.readRun(runId);
    const onRun = run ? await decideOn(run, await resourceOf(run.workflow)) : undefined;
    return onRun?.allowed ? onRun : decideOn(undefined, { kind: WORKFLOW_ASSET_KIND });
  }

  /** The Workflow a run belongs to: an agent's read of the run touches what its owner owns. */
  async function workflowOfRun({ runId }: { runId: string }) {
    const run = await workflows?.readRun(runId);
    return run && { resource: workflowResource(run) };
  }

  /** The Workflow of this name as rights are decided on it, with its asset where it has one. */
  async function resourceOf(workflow: string): Promise<AccessResource> {
    return workflowOf(workflow, await workflows?.assetOf(workflow));
  }

  /**
   * The runs with the name of the person who started each as it is now: a deleted account's
   * is empty, which the interface shows as "Deleted account".
   */
  async function namedNow(runs: WorkflowRunView[]): Promise<WorkflowRunView[]> {
    const users = subjects.stores.users;
    if (!users) return runs;
    const labelOf = createPersonLabelLookup(users, subjects.clientInstanceId);
    return Promise.all(
      runs.map(async (run) =>
        run.startedBy.kind === "user"
          ? {
              ...run,
              startedBy: {
                ...run.startedBy,
                label: await labelOf(run.startedBy.id, run.startedBy.label)
              }
            }
          : run
      )
    );
  }

  /** The run, for a caller its Workflow lets through. Any other is told there is none. */
  async function runOf(runId: string, decideOn: RunDecision): Promise<WorkflowRunView> {
    const run = await required().readRun(runId);
    if (!run || !(await decideOn(run, await resourceOf(run.workflow))).allowed) {
      throw new AppError("NOT_FOUND", "There is no such Workflow Run");
    }
    return run;
  }

  /**
   * The runs or step runs with the display name of the Connection a refusal names, where the
   * reader may be shown it, so a failure never names a Connection by its machine name alone.
   */
  async function withConnectionTitles<View extends { error?: WorkflowRunError }>(
    access: ActorAccess,
    views: View[]
  ): Promise<View[]> {
    const titleOf = connectionTitles(subjects, access);
    return Promise.all(
      views.map(async (view) => {
        const connection = view.error?.connection;
        if (!view.error || connection === undefined) return view;
        const connectionTitle = await titleOf(connection);
        return connectionTitle === connection
          ? view
          : { ...view, error: { ...view.error, connectionTitle } };
      })
    );
  }

  const mayRead =
    (access: ActorAccess): RunDecision =>
    (_run, resource) =>
      decide(access, WORKFLOW_ACTIONS.read, resource);
  /**
   * Whoever may read its Workflow may read a run. An App frame also reads the run its viewer
   * started through one of its actions: the right to start is not the right to read, and the
   * App shows the starter what the Workflow answers whoever starts it. The frame admits only
   * runs of the Workflows its manifest starts.
   */
  const mayReadRun =
    (access: ActorAccess, actor: AuthenticatedIdentity, origin: OperationOrigin): RunDecision =>
    (run, resource) =>
      origin.kind === "app" && run && startedBy(run, actor)
        ? { allowed: true }
        : decide(access, WORKFLOW_ACTIONS.read, resource);
  /** Whoever started the run may end it, and whoever may write its Workflow. */
  const mayCancel =
    (access: ActorAccess, actor: AuthenticatedIdentity): RunDecision =>
    (run, resource) =>
      run && startedBy(run, actor)
        ? { allowed: true }
        : decide(access, WORKFLOW_ACTIONS.write, resource);

  /**
   * The roots of runs, read once per request: a root's trigger, Workflow and starter never
   * change, and a list of child runs often shares one root.
   */
  function rootReads(access: ActorAccess, actor: AuthenticatedIdentity): RootReads {
    const runs = new Map<string, Promise<WorkflowRunView | undefined>>();
    const readers = new Map<string, Promise<boolean>>();
    const readRun = (id: string) => {
      let read = runs.get(id);
      if (read === undefined) {
        read = required().readRun(id);
        runs.set(id, read);
      }
      return read;
    };
    return {
      readRun,
      readsRoot(rootRunId) {
        let decided = readers.get(rootRunId);
        if (decided === undefined) {
          decided = readRun(rootRunId).then(
            async (root) =>
              root !== undefined &&
              (startedByThisCredential(root, actor) ||
                access.authorize(WORKFLOW_ACTIONS.readRunData, await resourceOf(root.workflow))
                  .allowed)
          );
          readers.set(rootRunId, decided);
        }
        return decided;
      }
    };
  }

  /**
   * Whether a run's data may answer this outside caller at all. A live child inherits its
   * root's outside trigger, and shows no more than its root would: its caller also started the
   * root, or may read the root's run data. A test run answers only the credential that started it.
   */
  async function answersOutside(
    run: WorkflowRunView,
    caller: { actor: AuthenticatedIdentity; access: ActorAccess },
    roots: RootReads = rootReads(caller.access, caller.actor)
  ): Promise<boolean> {
    if (run.mode === "test") return startedByThisCredential(run, caller.actor);
    const outside = await answersOutsideClient(
      { readRun: ({ id }) => roots.readRun(id) },
      subjects.clientInstanceId,
      run
    );
    return outside && (run.rootRunId === run.id || (await roots.readsRoot(run.rootRunId)));
  }

  /**
   * Whether the run's data may answer this caller, where its other rights let it read the run:
   * its result, its steps' outputs and logs, and the labels, run key and loop item label that
   * a step read. An outside client (an API credential, or a call made for one) reads them only
   * of a run that may answer outside (`answersOutside`): for a run it started itself, and for
   * other runs with `workflow.read_run_data`. A person in the interface reads them as before.
   */
  async function runDataReadable(
    run: WorkflowRunView,
    caller: { actor: AuthenticatedIdentity; origin: OperationOrigin; access: ActorAccess },
    readRunData: boolean,
    roots?: RootReads
  ): Promise<boolean> {
    if (!isOutsideCall(caller.actor, caller.origin)) return true;
    return (
      (await answersOutside(run, caller, roots)) &&
      (readRunData || startedByThisCredential(run, caller.actor))
    );
  }

  /**
   * Refuses an outside client the data of a run that answers none, where the call reads it.
   * The check of the call decides on the run where it can, and on the kind where it cannot;
   * this one holds whatever the kind let through.
   */
  async function requireAnswersOutside(
    runId: string,
    caller: { actor: AuthenticatedIdentity; origin: OperationOrigin; access: ActorAccess }
  ): Promise<void> {
    if (!isOutsideCall(caller.actor, caller.origin)) return;
    const run = await required().readRun(runId);
    if (run && !(await answersOutside(run, caller))) {
      throw new AppError(
        "FORBIDDEN",
        OUTSIDE_REFUSAL_MESSAGE,
        {
          reason: "no_grant",
          action: OUTSIDE_REFUSAL_ACTION
        },
        { exposeMessage: true }
      );
    }
  }

  /**
   * A run a start or a test answers: the new run, or the one its starter already holds the key
   * with. A key is held per starter, so another person's or credential's run never answers.
   */
  async function startedRun(
    run: WorkflowRunView,
    context: { access: ActorAccess; actor: AuthenticatedIdentity; origin: OperationOrigin }
  ) {
    const readable = await runDataReadable(
      run,
      context,
      context.access.authorize(WORKFLOW_ACTIONS.readRunData, await resourceOf(run.workflow)).allowed
    );
    return forCaller(toRunResource(run, readable), readable);
  }

  route.operation(apiOperations["workflows.list"], {
    // The list is of what the caller may be shown: the right is asked of each Workflow below.
    authorize: () => ({ allowed: true }),
    module: WORKFLOWS_MODULE,
    // The published revision of an asset is shown to whoever reads it or uses it, as a read
    // of the asset shows it. A Workflow that cannot be started is listed all the same. Each
    // names what this caller may do with it, so a page offers a start only where one is let
    // through: the right on this Workflow and a credential whose scope reaches the call.
    execute: async (input, context) => {
      const { access, actor } = context;
      const scope = pageScope("workflows.list", {}, input);
      const rows = await readablePage(
        storePage(input, ["id"], scope),
        (page) => required().listWorkflows(page),
        (workflow) =>
          listedWorkflowActions(access, actor, workflowOf(workflow.id, workflow.asset)).length > 0,
        (workflow) => [workflow.id]
      );
      const page = paginate(rows, input, ["id"], false, scope);
      const outside = isOutsideCall(actor, context.origin);
      return {
        ...page,
        items: page.items.flatMap(({ asset, ...listed }) => {
          // An outside client is told which Workflows it cannot start: those whose trigger does
          // not name `outside`. Whether their Connections answer outside is asked at the start.
          const workflow =
            outside && listed.triggers?.includes(WORKFLOW_OUTSIDE_TRIGGER) !== true
              ? {
                  ...listed,
                  runnable: false,
                  reasons: [
                    ...listed.reasons,
                    {
                      code: "no_outside_trigger",
                      message: `The Workflow '${listed.id}' is not started from outside`
                    }
                  ]
                }
              : listed;
          const actions = listedWorkflowActions(access, actor, workflowOf(workflow.id, asset));
          // The workspace that owns it, so a page names the owner (WS-OWN-1b).
          const owner =
            asset?.scope.kind === "workspace" ? { workspaceId: asset.scope.workspaceId } : {};
          return actions.length > 0 ? [{ ...workflow, ...owner, actions }] : [];
        })
      };
    }
  });

  route.operation(apiOperations["workflows.start"], {
    authorize: async (input, { access }) =>
      decide(access, WORKFLOW_ACTIONS.use, await resourceOf(input.workflow)),
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) =>
      startedRun(
        await required().start({
          workflow: input.workflow,
          input: input.input,
          ...(input.key === undefined ? {} : { key: input.key }),
          startedBy: context.actor,
          operationRunId: context.runId,
          // An operation step or an agent's tool in a Workflow run calls it too: that run is
          // the started run's starter (WF-OUT).
          callOrigin: context.origin,
          correlationId: context.correlationId,
          // An outside client starts only a Workflow exposed to it (connections-and-secrets.md,
          // Exposure to outside clients). Asked here, where the call runs, after any wait.
          outside: isOutsideCall(context.actor, context.origin)
        }),
        context
      )
  });

  /**
   * An agent tests the conversation's subject Workflow, or a Workflow draft the conversation
   * created (BUILD-ALL-1). Refuses before a policy can prompt, and re-reads at dispatch after
   * any wait.
   */
  async function requireTestSubject(workflow: string, origin: OperationOrigin): Promise<void> {
    await requireUnmarkedConversation(subjects.stores, subjects.clientInstanceId, origin);
    if (origin.kind !== "agent") return;
    const conversation = await subjects.stores.conversations.getConversation(
      subjects.clientInstanceId,
      origin.conversationId
    );
    const isSubject =
      conversation?.subject?.kind === WORKFLOW_ASSET_KIND && conversation.subject.name === workflow;
    const testable =
      conversation?.status === "active" &&
      (isSubject ||
        (await subjects.stores.conversations.createdAsset({
          clientInstanceId: subjects.clientInstanceId,
          conversationId: conversation.id,
          kind: WORKFLOW_ASSET_KIND,
          name: workflow
        })));
    if (!testable) {
      throw new AppError(
        "FORBIDDEN",
        "An agent may test only the conversation's subject Workflow or a Workflow draft the conversation created",
        { reason: "workflow_not_subject" },
        { exposeMessage: true }
      );
    }
  }

  /**
   * Which revision a test run starts and the right that admits it. A person's own test runs
   * the draft and asks `workflow.write`. A click of a `workflow` action in an App's draft
   * (DP-1) runs the draft for a tester who may write the Workflow, and otherwise its published
   * revision, still in mode test, admitted by `workflow.use`: a draft never starts a live run.
   */
  function testRevisionOf(
    access: ActorAccess,
    resource: AccessResource,
    origin: OperationOrigin
  ): { revision: WorkflowRunStartedFrom["workflowRevision"]; decision: OperationAuthorization } {
    const write = decide(access, WORKFLOW_ACTIONS.write, resource);
    if (write.allowed || origin.kind !== "app") return { revision: "draft", decision: write };
    return { revision: "published", decision: decide(access, WORKFLOW_ACTIONS.use, resource) };
  }

  // A test run of the draft (ADR-0031). It acts as the person who starts it, bounded by the
  // Workflow's principal, so it needs the right to write the Workflow and nothing that lends
  // the principal's grants: publishing still asks that. Only a person starts one.
  route.operation(apiOperations["workflows.test"], {
    defaultPolicy: "allow",
    authorize: async (input, { access, actor, origin }) => {
      const decision: OperationAuthorization = isAuthenticatedServicePrincipal(actor)
        ? {
            allowed: false,
            action: WORKFLOW_ACTIONS.write,
            reason: "no_grant",
            message: "Only a person starts a test run of a Workflow's draft"
          }
        : testRevisionOf(access, await resourceOf(input.workflow), origin).decision;
      if (decision.allowed) await requireTestSubject(input.workflow, origin);
      return decision;
    },
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) => {
      const { actor, origin } = context;
      // The check above refused every other caller; the types do not carry it here.
      if (isAuthenticatedServicePrincipal(actor)) {
        throw new AppError("FORBIDDEN", "Only a person starts a test run of a Workflow's draft");
      }
      await requireTestSubject(input.workflow, origin);
      const { revision } = testRevisionOf(context.access, await resourceOf(input.workflow), origin);
      return startedRun(
        await required().test({
          workflow: input.workflow,
          input: input.input,
          ...(input.key === undefined ? {} : { key: input.key }),
          startedBy: actor,
          operationRunId: context.runId,
          callOrigin: origin,
          correlationId: context.correlationId,
          // Its dataset inputs are held to what an outside client may read.
          ...(isOutsideCall(actor, origin) ? { outside: true } : {}),
          revision,
          ...(origin.kind === "app" && origin.appName !== undefined
            ? {
                startedFrom: {
                  kind: "app" as const,
                  app: origin.appName,
                  appRevisionId: origin.appRevisionId,
                  action: origin.actionName,
                  workflowRevision: revision
                }
              }
            : {})
        }),
        context
      );
    }
  });

  // Pinned step outputs (EW-10): a person's own, on the draft, for those who may write it.
  function pinsOf(): NonNullable<WorkflowRunsPort["pins"]> {
    const pins = required().pins;
    if (!pins) throw new AppError("NOT_FOUND", "This instance pins no step outputs");
    return pins;
  }
  const mayPin = async (
    input: { workflow: string },
    { access, actor }: { access: ActorAccess; actor: AuthenticatedIdentity }
  ): Promise<OperationAuthorization> =>
    isAuthenticatedServicePrincipal(actor)
      ? {
          allowed: false,
          action: WORKFLOW_ACTIONS.write,
          reason: "no_grant",
          message: "Only a person pins a step's output for their test runs"
        }
      : decide(access, WORKFLOW_ACTIONS.write, await resourceOf(input.workflow));

  // EW-4. A Workflow's webhook: a reader of the Workflow sees its state, a publisher makes its
  // secret, and anybody who holds the secret starts a run by a signed request.
  function webhooksOf(): NonNullable<WorkflowRunsPort["webhooks"]> {
    const webhooks = required().webhooks;
    if (!webhooks) throw new AppError("NOT_FOUND", "This instance keeps no webhook secrets");
    return webhooks;
  }

  route.operation(apiOperations["workflows.webhook"], {
    authorize: async (input, { access }) =>
      decide(access, WORKFLOW_ACTIONS.read, await resourceOf(input.workflow)),
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input) => webhooksOf().status(input.workflow)
  });

  // The secret lets whoever holds it start runs as the Workflow's account: making it asks the
  // right that lets the account act, `workflow.publish`.
  route.operation(apiOperations["workflows.rotate_webhook_secret"], {
    defaultPolicy: "allow",
    authorize: async (input, { access }) =>
      decide(access, WORKFLOW_ACTIONS.publish, await resourceOf(input.workflow)),
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) =>
      webhooksOf().rotate({
        workflow: input.workflow,
        actor: auditActorFromIdentity(context.actor),
        correlationId: context.correlationId
      })
  });

  route.receive(apiOperations["workflows.webhook_receive"], {
    bodyLimitBytes: WORKFLOW_WEBHOOK_LIMITS.maxBodyBytes,
    handle: async ({ params, body, rawBody, headers, context }) => {
      // The same answer as every refusal before a valid signature: the address tells nothing.
      const workflow = params.workflow;
      const webhooks = required().webhooks;
      if (workflow === undefined || !webhooks)
        throw new AppError("NOT_FOUND", "There is no webhook at this address");
      return webhooks.receive({
        workflow,
        headers,
        body: rawBody,
        input: body,
        correlationId: context.correlationId
      });
    }
  });

  route.operation(apiOperations["workflows.list_pins"], {
    authorize: mayPin,
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, { actor }) => ({
      items: await pinsOf().list({ workflow: input.workflow, pinnedBy: actor.id })
    })
  });

  route.operation(apiOperations["workflows.pin_step"], {
    defaultPolicy: "allow",
    authorize: mayPin,
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) => {
      const { access, actor } = context;
      // A run of another Workflow, or one the caller may not read, is no run here.
      const source = await required().readRun(input.runId);
      const resource = await resourceOf(input.workflow);
      if (
        source?.workflow !== input.workflow ||
        !decide(access, WORKFLOW_ACTIONS.read, resource).allowed
      ) {
        throw new AppError("NOT_FOUND", "There is no such Workflow Run");
      }
      // The output is the run's data: the caller reads it as the run's page shows it to them.
      const readRunData = access.authorize(WORKFLOW_ACTIONS.readRunData, resource).allowed;
      const outputsReadable =
        (await runDataReadable(source, context, readRunData)) &&
        (source.hasAgentSteps !== true || readRunData);
      if (!outputsReadable) {
        throw new AppError(
          "FORBIDDEN",
          "Pinning a step's output needs the right to read that run's step outputs",
          { reason: "no_grant", action: WORKFLOW_ACTIONS.readRunData },
          { exposeMessage: true }
        );
      }
      return pinsOf().pin({
        workflow: input.workflow,
        step: input.step,
        source,
        pinnedBy: actor.id
      });
    }
  });

  route.operation(apiOperations["workflows.unpin_step"], {
    defaultPolicy: "allow",
    authorize: mayPin,
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, { actor }) => ({
      removed: await pinsOf().unpin({
        workflow: input.workflow,
        step: input.step,
        pinnedBy: actor.id
      })
    })
  });

  // Re-running an ended run from a chosen step (EW-11).
  /**
   * Whoever may start the run's Workflow re-runs a live run, as `workflows.start` asks; a person
   * who may write it re-runs a test run, on the draft, as `workflows.test` asks.
   */
  const mayRerun =
    (access: ActorAccess, actor: AuthenticatedIdentity): RunDecision =>
    (run, resource) => {
      if (run?.mode !== "test") return decide(access, WORKFLOW_ACTIONS.use, resource);
      if (isAuthenticatedServicePrincipal(actor)) {
        return {
          allowed: false,
          action: WORKFLOW_ACTIONS.write,
          reason: "no_grant",
          message: "Only a person re-runs a test run of a Workflow's draft"
        };
      }
      return decide(access, WORKFLOW_ACTIONS.write, resource);
    };

  route.operation(apiOperations["workflows.rerun_steps"], {
    authorize: (input, { access }) => authorizeOnRun(input.runId, mayRead(access)),
    resource: runResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, { access }) => {
      await runOf(input.runId, mayRead(access));
      const items = await required().rerunSteps({ runId: input.runId });
      if (!items) throw new AppError("NOT_FOUND", "There is no such Workflow Run");
      return { items };
    }
  });

  route.operation(apiOperations["workflows.rerun"], {
    authorize: async (input, { access, actor, origin }) => {
      // A run from a conversation marked as holding personal data stays refused, as a start is.
      await requireUnmarkedConversation(subjects.stores, subjects.clientInstanceId, origin);
      return authorizeOnRun(input.runId, mayRerun(access, actor));
    },
    resource: runResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) => {
      const { access, actor, origin } = context;
      await requireUnmarkedConversation(subjects.stores, subjects.clientInstanceId, origin);
      if (isOutsideCall(actor, origin)) {
        throw new AppError(
          "FORBIDDEN",
          "A run is re-run from a step in the interface, not with an API key",
          { reason: "rerun_not_outside" },
          { exposeMessage: true }
        );
      }
      const original = await runOf(input.runId, mayRerun(access, actor));
      // The new run carries the original's step outputs: the caller reads them as the run's
      // page shows them, so a run another person cannot read is no run here.
      const resource = await resourceOf(original.workflow);
      if (!decide(access, WORKFLOW_ACTIONS.read, resource).allowed) {
        throw new AppError("NOT_FOUND", "There is no such Workflow Run");
      }
      if (
        original.hasAgentSteps === true &&
        !access.authorize(WORKFLOW_ACTIONS.readRunData, resource).allowed
      ) {
        throw new AppError(
          "FORBIDDEN",
          "Re-running this run needs the right to read its step outputs",
          { reason: "no_grant", action: WORKFLOW_ACTIONS.readRunData },
          { exposeMessage: true }
        );
      }
      return startedRun(
        await required().rerun({
          runId: original.id,
          fromStep: input.fromStep,
          startedBy: actor,
          operationRunId: context.runId,
          callOrigin: origin,
          correlationId: context.correlationId
        }),
        context
      );
    }
  });

  route.operation(apiOperations["workflows.list_runs"], {
    authorize: async (input, { access }) =>
      decide(access, WORKFLOW_ACTIONS.read, await resourceOf(input.workflow)),
    resource: workflowResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) => {
      if (input.key !== undefined && input.keyPrefix !== undefined) {
        throw new AppError(
          "VALIDATION_FAILED",
          "'key' answers one run key and 'keyPrefix' the keys under a prefix: give one of them"
        );
      }
      const key =
        input.key !== undefined
          ? { exact: input.key }
          : input.keyPrefix !== undefined
            ? { prefix: input.keyPrefix }
            : undefined;
      const includeData = context.access.authorize(
        WORKFLOW_ACTIONS.readRunData,
        await resourceOf(input.workflow)
      ).allowed;
      // A prefix would spell out other people's run keys one character at a time.
      if (
        input.keyPrefix !== undefined &&
        !includeData &&
        isOutsideCall(context.actor, context.origin)
      ) {
        throw new AppError(
          "FORBIDDEN",
          "Listing runs by a key prefix with an API key needs the right to read the Workflow's run data",
          { reason: "no_grant", action: WORKFLOW_ACTIONS.readRunData },
          { exposeMessage: true }
        );
      }
      // A run key can be a value a person would not show, such as a client's address: asked by
      // its key, an outside client without the right finds only a run it started itself. The
      // store pages those alone, so a page neither hides its own run nor hints at others'.
      const ownOnly =
        key !== undefined && !includeData && isOutsideCall(context.actor, context.origin);
      const listed = await required().listRuns({
        workflow: input.workflow,
        ...(key
          ? {
              key: ownOnly && "exact" in key ? { ...key, startedBy: starterOf(context.actor) } : key
            }
          : {}),
        ...(context.paging ? { page: context.paging } : {})
      });
      const runs = ownOnly
        ? listed.filter((run) => startedByThisCredential(run, context.actor))
        : listed;
      const roots = rootReads(context.access, context.actor);
      return withConnectionTitles(
        context.access,
        await Promise.all(
          (await namedNow(runs)).map(async (run) => {
            const readable = await runDataReadable(run, context, includeData, roots);
            return forCaller(
              toRunResource(run, (!run.hasAgentSteps || includeData) && readable),
              readable
            );
          })
        )
      );
    }
  });

  route.operation(apiOperations["workflows.download_dataset"], {
    authorize: (input, { access, actor, origin }) =>
      authorizeOnRun(input.runId, async (run, resource) => {
        if (!isOutsideCall(actor, origin)) {
          return run && startedBy(run, actor)
            ? { allowed: true }
            : decide(access, WORKFLOW_ACTIONS.readRunData, resource);
        }
        // An outside client reads the rows of a run that may answer outside, and no other.
        if (run && !(await answersOutside(run, { actor, access }))) return OUTSIDE_REFUSAL;
        return run && startedByThisCredential(run, actor)
          ? { allowed: true }
          : decide(access, WORKFLOW_ACTIONS.readRunData, resource);
      }),
    resource: runResource,
    module: WORKFLOWS_MODULE,
    recordsEveryCall: true,
    execute: async (input, context) => {
      await requireAnswersOutside(input.runId, context);
      const download = required().downloadDataset;
      if (!download) throw new AppError("NOT_FOUND", "Dataset downloads are not available");
      return download({
        ...input,
        actor: context.actor,
        access: context.access,
        correlationId: context.correlationId,
        ...(context.runtime.signal ? { signal: context.runtime.signal } : {})
      });
    }
  });

  // An agent step's transcript is the run's data: only a holder of `workflow.read_run_data`
  // reads it, one step at a time and bounded (CR-2, check 99).
  route.operation(apiOperations["workflows.get_step_transcript"], {
    authorize: (input, { access, actor, origin }) =>
      authorizeOnRun(input.runId, async (run, resource) =>
        run && isOutsideCall(actor, origin) && !(await answersOutside(run, { actor, access }))
          ? OUTSIDE_REFUSAL
          : decide(access, WORKFLOW_ACTIONS.readRunData, resource)
      ),
    resource: runResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) => {
      await requireAnswersOutside(input.runId, context);
      const transcript = await required().readStepTranscript(input);
      if (!transcript) throw new AppError("NOT_FOUND", "There is no such agent step run");
      return transcript;
    }
  });

  // A file an agent step saved, such as a browser's screenshot, is the run's data as its
  // transcript is: only a holder of `workflow.read_run_data` reads it, and every read is
  // recorded.
  route.operation(apiOperations["workflows.get_step_file"], {
    authorize: (input, { access, actor, origin }) =>
      authorizeOnRun(input.runId, async (run, resource) =>
        run && isOutsideCall(actor, origin) && !(await answersOutside(run, { actor, access }))
          ? OUTSIDE_REFUSAL
          : decide(access, WORKFLOW_ACTIONS.readRunData, resource)
      ),
    resource: runResource,
    module: WORKFLOWS_MODULE,
    recordsEveryCall: true,
    execute: async (input, context) => {
      await requireAnswersOutside(input.runId, context);
      const file = await required().readStepFile?.(input);
      if (!file) throw new AppError("NOT_FOUND", "There is no such file of this step");
      return {
        filename: file.path.split("/").at(-1) ?? file.path,
        contentType: file.mimeType ?? "application/octet-stream",
        body: file.body,
        inline: true
      };
    }
  });

  route.operation(apiOperations["workflows.get_run"], {
    authorize: (input, { access, actor, origin }) =>
      authorizeOnRun(input.runId, mayReadRun(access, actor, origin)),
    resource: runResource,
    touches: workflowOfRun,
    module: WORKFLOWS_MODULE,
    execute: async (input, { access, actor, origin }) => {
      const [run] = await namedNow([await runOf(input.runId, mayReadRun(access, actor, origin))]);
      if (!run) throw new AppError("NOT_FOUND", "There is no such Workflow Run");
      const readRunData = access.authorize(
        WORKFLOW_ACTIONS.readRunData,
        await resourceOf(run.workflow)
      ).allowed;
      const readable = await runDataReadable(run, { actor, origin, access }, readRunData);
      const resource = forCaller(
        toRunResource(
          run,
          (!run.hasAgentSteps || (origin.kind === "app" && startedBy(run, actor)) || readRunData) &&
            readable
        ),
        readable
      );
      const [titled = resource] = await withConnectionTitles(access, [resource]);
      return titled;
    }
  });

  route.operation(apiOperations["workflows.list_step_runs"], {
    authorize: (input, { access }) => authorizeOnRun(input.runId, mayRead(access)),
    resource: runResource,
    touches: workflowOfRun,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) => {
      const run = await runOf(input.runId, mayRead(context.access));
      const { containerStepRunId, status, iteration } = input;
      const topLevel = input.topLevel === "true";
      if (topLevel && containerStepRunId !== undefined) {
        // A step run of a block stands in that block and so not at the top.
        throw new AppError(
          "VALIDATION_FAILED",
          "'topLevel' answers the step runs outside every block: it is not given with 'containerStepRunId'"
        );
      }
      if (iteration !== undefined && containerStepRunId === undefined) {
        // Every loop counts its items from zero, so a number alone names an item of each.
        throw new AppError(
          "VALIDATION_FAILED",
          "'iteration' names an item of one loop: give the 'containerStepRunId' of that loop's step run with it"
        );
      }
      const mayReadData = context.access.authorize(
        WORKFLOW_ACTIONS.readRunData,
        await resourceOf(run.workflow)
      ).allowed;
      const stepRuns = await required().listStepRuns({
        runId: run.id,
        includeAgentData: mayReadData,
        filter: {
          ...(topLevel ? { topLevel } : {}),
          ...(containerStepRunId === undefined ? {} : { containerStepRunId }),
          ...(status === undefined ? {} : { status }),
          ...(iteration === undefined ? {} : { iteration })
        },
        ...(context.paging ? { page: context.paging } : {})
      });
      const outputsReadable = await runDataReadable(run, context, mayReadData);
      return withConnectionTitles(
        context.access,
        stepRuns.map((step) => {
          const { outputPreview, log, ...summary } = toStepRunResource(
            step,
            mayReadData && outputsReadable
          );
          if (!outputsReadable) {
            // What a step read or wrote is the run's data: its input, its datasets, its agent.
            // `source` names the Connection, Data Store or App the step called.
            // `approval` names a person of the instance or a right, which an earlier step gave.
            const {
              agent: _agent,
              datasets: _datasets,
              source: _source,
              approval: _approval,
              ...rest
            } = summary;
            return withoutConnection(withoutIterationLabel(rest));
          }
          if (run.hasAgentSteps && !mayReadData) return summary;
          // The mail a simulated or test send would send, subject and body, is the run's data.
          const mailPreview = step.sendsMail === true && step.target !== "live";
          return {
            ...summary,
            ...(outputPreview && (mayReadData || !mailPreview) ? { outputPreview } : {}),
            ...(log ? { log } : {})
          };
        })
      );
    }
  });

  route.operation(apiOperations["workflows.cancel_run"], {
    authorize: (input, { access, actor }) => authorizeOnRun(input.runId, mayCancel(access, actor)),
    resource: runResource,
    module: WORKFLOWS_MODULE,
    execute: async (input, context) => {
      await runOf(input.runId, mayCancel(context.access, context.actor));
      const run = await required().cancel({
        runId: input.runId,
        cancelledBy: context.actor,
        correlationId: context.correlationId
      });
      if (!run) throw new AppError("NOT_FOUND", "There is no such Workflow Run");
      const readRunData = context.access.authorize(
        WORKFLOW_ACTIONS.readRunData,
        await resourceOf(run.workflow)
      ).allowed;
      const readable = await runDataReadable(run, context, readRunData);
      return forCaller(
        toRunResource(
          run,
          (!run.hasAgentSteps ||
            (context.origin.kind === "app" && startedBy(run, context.actor)) ||
            readRunData) &&
            readable
        ),
        readable
      );
    }
  });
}

/** What a test run of a Workflow without a draft is answered. */
export function noWorkflowDraftError(workflow: string): AppError {
  return new AppError("NOT_FOUND", `There is no Workflow '${workflow}'`);
}

const OUTSIDE_REFUSAL_ACTION = "connection_exposure:outside";
const OUTSIDE_REFUSAL_MESSAGE = "This run's data is not exposed to outside clients";
const OUTSIDE_FAILURE_MESSAGE =
  "The run failed at a step whose data is not exposed to outside clients";

/** The refusal of a read of run data by an outside client of a run that answers none. */
const OUTSIDE_REFUSAL: OperationAuthorization = {
  allowed: false,
  action: OUTSIDE_REFUSAL_ACTION,
  reason: "no_grant",
  message: OUTSIDE_REFUSAL_MESSAGE
};

/** The caller as a run records who started it, and as its run key is held for. */
function starterOf(actor: AuthenticatedIdentity): OperationRunActor {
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

function startedBy(run: WorkflowRunView, actor: AuthenticatedIdentity): boolean {
  const kind = isAuthenticatedServicePrincipal(actor) ? "service_principal" : "user";
  return run.startedBy.kind === kind && run.startedBy.id === actor.id;
}

/**
 * Whether the very credential of the call started the run: the service principal, or the
 * person's same API key. A run the person started in the interface, or with another key, was
 * not started by this key, and its steps were never asked what this key may carry.
 */
function startedByThisCredential(run: WorkflowRunView, actor: AuthenticatedIdentity): boolean {
  if (!startedBy(run, actor)) return false;
  if (isAuthenticatedServicePrincipal(actor)) return true;
  const key = actor.delegatedActor;
  const recorded = run.startedBy.delegatedActor;
  return key?.kind === "api_key" && recorded?.kind === "api_key" && recorded.id === key.id;
}

/** A run as the API answers it: without the instance and the correlation id it carries. */
function toRunResource(run: WorkflowRunView, includeData = true) {
  const {
    clientInstanceId: _instance,
    correlationId: _correlation,
    principal,
    outputPreview,
    hasAgentSteps: _hasAgentSteps,
    // The reach check needs the starter. The caller may lack access to that run or App.
    starterRunId: _starter,
    starterApp: _starterApp,
    datasets,
    ...resource
  } = run;
  return {
    ...resource,
    ...(includeData && outputPreview ? { outputPreview } : {}),
    ...(includeData && datasets ? { datasets } : {}),
    principal: { id: principal.id, name: principal.name, displayLabel: principal.displayLabel },
    startedBy: { kind: run.startedBy.kind, id: run.startedBy.id, label: run.startedBy.label }
  };
}

/**
 * A run with its labels, its run key and the label of the loop item that started it only
 * where the run's data is for the caller: each is a value a step or the trigger read. Its
 * failure names no Connection then either.
 */
function forCaller<
  Resource extends {
    itemLabel?: string;
    labels?: unknown;
    runKey?: string;
    error?: WorkflowRunError;
  }
>(resource: Resource, readable: boolean): Omit<Resource, "itemLabel" | "labels" | "runKey"> {
  if (readable) return resource;
  const { itemLabel: _label, labels: _labels, runKey: _key, ...rest } = resource;
  return withoutConnection(rest);
}

/**
 * A run or step run whose failure names no Connection, as an outside client reads it of a run
 * that answers none: the Connections such a run read are not exposed to it. Its sentence goes
 * too, since a Connection's call failure names the Connection in it; the code stays.
 */
function withoutConnection<View extends { error?: WorkflowRunError }>(view: View): View {
  if (!view.error) return view;
  const { connection: _connection, operation, message: _message, ...error } = view.error;
  return {
    ...view,
    error: {
      ...error,
      message: OUTSIDE_FAILURE_MESSAGE,
      ...(operation === undefined || operation.startsWith(CONNECTION_OPERATION_PREFIX)
        ? {}
        : { operation })
    }
  };
}

/** A step run without the label of its loop item, a field of the items a step read. */
function withoutIterationLabel<Step extends { iteration?: { index: number; label?: string } }>(
  step: Step
): Step {
  return step.iteration ? { ...step, iteration: { index: step.iteration.index } } : step;
}

/**
 * A step run as the API answers it: without the instance it belongs to, and with its input
 * only for a caller who may read the run's data (`workflow.read_run_data`).
 */
function toStepRunResource(stepRun: WorkflowStepRunView, runData: boolean) {
  const {
    clientInstanceId: _instance,
    // Whoever decides finds the request in their Inbox; a run names whom it asked (`approval`).
    approvalRequestId: _request,
    inputPreview,
    sendsMail: _sendsMail,
    ...resource
  } = stepRun;
  return runData && inputPreview ? { ...resource, inputPreview } : resource;
}

/** What a call on a Workflow touches, as its run and its events name it. */
function workflowResource(input: { workflow: string }): OperationResource {
  return { kind: WORKFLOW_ASSET_KIND, id: input.workflow, name: input.workflow };
}

/** What a call on a run touches. The Workflow of the run is what its right is decided on. */
function runResource(input: { runId: string }): OperationResource {
  return { kind: "workflow_run", id: input.runId };
}
