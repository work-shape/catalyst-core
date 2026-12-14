import {
  AppError,
  asUserId,
  createPlatformId,
  createUserMessageMetadata,
  createUserPrincipal,
  defineJobHandler,
  defineJobKind,
  lastDueWithin,
  nextDueAfter,
  parseCron,
  SCHEDULED_PROMPT_JOB_KIND,
  scheduledPromptDedupeKey,
  type AuthenticatedUser,
  type MessageId,
  type PlatformStores,
  type UserRecord,
  type ScheduledStart,
  type ScheduledStartRun
} from "@work-shape/catalyst-core";
import { z } from "zod";
import type { ChatServerOptions } from "../types";
import {
  agentUseRefusalIn,
  callerAccess,
  getWorkspaceAssetSnapshot,
  ownAgents
} from "../workspaces/agent-availability";
import { checkChatInput } from "./chat-input-check";

/** One saved start's due time. The subject lock and run row make a retried tick idempotent. */
export const scheduledPromptJob = defineJobKind({
  kind: SCHEDULED_PROMPT_JOB_KIND,
  payloadSchema: z.strictObject({
    scheduledStartId: z.string().min(1),
    dueAt: z.iso.datetime({ offset: true }),
    manual: z.boolean(),
    ownerUserId: z.string().min(1)
  }),
  maxAttempts: 3,
  backoff: { baseMs: 1000, maxMs: 10_000 },
  leaseMs: 60_000,
  concurrency: { perKey: 1 },
  manualRetry: false
});

export function schedulePromptJob(
  tx: Pick<PlatformStores, "jobs">,
  start: ScheduledStart,
  dueAt: string,
  manual = false
) {
  return tx.jobs.enqueue(
    scheduledPromptJob,
    { scheduledStartId: start.id, dueAt, manual, ownerUserId: start.ownerUserId },
    {
      clientInstanceId: start.clientInstanceId,
      subject: start.id,
      runAfter: new Date(dueAt),
      dedupeKey: scheduledPromptDedupeKey(start.id, dueAt, manual),
      concurrencyKey: start.id
    }
  );
}

/** The owner of a scheduled prompt as the run that starts it acts. */
export function scheduledOwner(owner: UserRecord): AuthenticatedUser {
  const identity = owner.identities[0];
  return {
    id: owner.id,
    subjectUserId: owner.id,
    externalUserId: identity?.externalUserId ?? owner.id,
    displayLabel: owner.displayLabel,
    email: owner.email,
    roles: owner.roles,
    permissionRefs: owner.permissionRefs,
    permissions: owner.permissions,
    clientInstanceId: owner.clientInstanceId,
    authSource: identity?.authSource ?? "scheduled-start"
  };
}

/** A queued Agent Run and the next tick exist at the same commit as this attempt's history. */
export function createScheduledPromptHandler(options: ChatServerOptions, now: () => Date) {
  return defineJobHandler({
    kind: scheduledPromptJob,
    slots: 4,
    async run(job, control) {
      const previous = await options.stores.scheduledStarts.get({
        clientInstanceId: options.clientInstanceId,
        id: job.payload.scheduledStartId
      });
      if (!previous) return;
      const workspaceBefore = await options.stores.workspaces.getWorkspace(
        options.clientInstanceId,
        previous.collaborationWorkspaceId
      );
      const ownerBefore = await options.stores.users.getUser({
        clientInstanceId: options.clientInstanceId,
        userId: asUserId(previous.ownerUserId)
      });
      // The agents its owner may use there now: available, and `agent.use` where the agent is
      // limited to it (AGENT-USE-1). A refusal is recorded and the tick is skipped below.
      const ownerAccess = ownerBefore && (await callerAccess(options, scheduledOwner(ownerBefore)));
      const assets =
        workspaceBefore && ownerBefore && ownerAccess
          ? await getWorkspaceAssetSnapshot(options, workspaceBefore, ownerAccess)
          : undefined;
      // One of the owner's own agents ("Only me") runs in the scheduled chat, which only they
      // read; the chat is marked personal as it is made, as a chat that chooses one is.
      const ownAgent =
        ownerBefore &&
        ownerAccess &&
        assets &&
        !assets.agents.some((agent) => agent.name === previous.agentName)
          ? (
              await ownAgents(
                options,
                { user: scheduledOwner(ownerBefore), access: ownerAccess },
                previous.agentName
              )
            ).length > 0
          : false;
      const offered =
        ownAgent || (assets?.agents.some((agent) => agent.name === previous.agentName) ?? false);
      if (
        workspaceBefore &&
        ownerAccess &&
        ownerBefore &&
        (job.payload.manual || previous.state === "active")
      )
        await agentUseRefusalIn(options, {
          actor: scheduledOwner(ownerBefore),
          access: ownerAccess,
          workspace: workspaceBefore,
          agentName: previous.agentName,
          entry: "schedule",
          correlationId: job.correlationId
        });
      // The guardrails on chat input read the prompt again before each run it starts (GR-4).
      // A block stops this run, and the owner reads why in its history; the next time is still
      // due. A warning lets it run and is kept, as nobody is there to send it anyway.
      const messageId = createPlatformId<"MessageId">("msg");
      const blocked =
        ownerBefore?.status === "active" &&
        workspaceBefore &&
        (job.payload.manual || previous.state === "active") &&
        offered
          ? await promptBlocked(options, {
              messageId,
              start: previous,
              owner: scheduledOwner(ownerBefore),
              correlationId: job.correlationId
            })
          : false;
      await control.transaction(async (tx) => {
        const start = await tx.scheduledStarts.get({
          clientInstanceId: options.clientInstanceId,
          id: job.payload.scheduledStartId,
          forUpdate: true
        });
        if (
          !start ||
          start.ownerUserId !== job.payload.ownerUserId ||
          (!job.payload.manual &&
            (start.state !== "active" || start.nextRunAt !== job.payload.dueAt))
        )
          return;
        const moment = new Date(Math.max(now().getTime(), Date.parse(job.payload.dueAt)));
        // A late tick catches up once, for the latest due time it missed.
        const cron = job.payload.manual ? undefined : parseCron(start.cron);
        const scheduledFor = (
          (cron && lastDueWithin([cron], new Date(job.payload.dueAt), moment, start.timeZone)) ??
          new Date(job.payload.dueAt)
        ).toISOString();
        const existing = await tx.scheduledStarts.getRun({
          clientInstanceId: options.clientInstanceId,
          scheduledStartId: start.id,
          scheduledFor
        });
        if (existing) return;
        // The prompt was read before this transaction: an edit since is read on a retry.
        if (start.prompt !== previous.prompt || start.agentName !== previous.agentName)
          throw new AppError("CONFLICT", "The scheduled prompt changed while it was checked");
        const history: ScheduledStartRun = {
          id: createPlatformId<"ScheduledStartRunId">("scheduled_run"),
          scheduledStartId: start.id,
          scheduledFor,
          conversationId: null,
          agentRunId: null,
          status: "skipped",
          reason: null,
          personalConnectionsAllowed: start.personalConnectionsAllowed,
          createdAt: moment.toISOString()
        };
        const open = await tx.scheduledStarts.hasOpenRun({
          clientInstanceId: options.clientInstanceId,
          scheduledStartId: start.id
        });
        if (open)
          history.reason =
            open === "waiting_for_decision" ? "waiting_for_decision" : "previous_run_active";
        else {
          const owner = await tx.users.getUser({
            clientInstanceId: options.clientInstanceId,
            userId: asUserId(start.ownerUserId)
          });
          const workspace = await tx.workspaces.getWorkspace(
            options.clientInstanceId,
            start.collaborationWorkspaceId
          );
          const member = await tx.workspaces.getMembership({
            clientInstanceId: options.clientInstanceId,
            collaborationWorkspaceId: start.collaborationWorkspaceId,
            userId: asUserId(start.ownerUserId)
          });
          if (!owner || owner.status !== "active") history.reason = "owner_unavailable";
          else if (!workspace || !member) history.reason = "workspace_unavailable";
          else {
            if (!offered) history.reason = "agent_unavailable";
            else if (blocked) history.reason = "guardrail_blocked";
            else {
              const user = scheduledOwner(owner);
              const conversation = await tx.conversations.createConversation({
                clientInstanceId: options.clientInstanceId,
                collaborationWorkspaceId: start.collaborationWorkspaceId,
                createdByUserId: owner.id,
                createdByExternalUserId: user.externalUserId,
                visibility: "private",
                title: start.prompt.slice(0, 120),
                retainedUntil: new Date(
                  moment.getTime() + options.config.retention.conversationDays * 86_400_000
                ).toISOString()
              });
              if (ownAgent)
                await tx.conversations.markPersonalData({
                  clientInstanceId: options.clientInstanceId,
                  conversationId: conversation.id,
                  userId: owner.id,
                  at: moment.toISOString()
                });
              const prepared = await tx.agentRuns.prepareConversationRunStart({
                clientInstanceId: options.clientInstanceId,
                conversationId: conversation.id,
                ownerUserId: owner.id,
                userMessage: {
                  id: messageId,
                  text: start.prompt,
                  metadata: createUserMessageMetadata({
                    attachmentManifest: { version: 1, attachments: [] }
                  })
                },
                run: {
                  id: createPlatformId<"AgentRunId">("run"),
                  clientInstanceId: options.clientInstanceId,
                  conversationId: conversation.id,
                  ownerUserId: owner.id,
                  inputMessageId: messageId,
                  agentName: start.agentName,
                  status: "queued",
                  startedAt: moment.toISOString(),
                  locale: owner.locale ?? options.config.localization.defaultLocale,
                  authorization: {
                    personalConnectionsAllowed: start.personalConnectionsAllowed,
                    principal: createUserPrincipal(user),
                    subjectUserId: owner.id,
                    scopes: ["*"]
                  },
                  correlationId: job.correlationId
                }
              });
              if (!("run" in prepared))
                throw new AppError(
                  "INTERNAL",
                  "First scheduled message cannot queue as a follow-up"
                );
              history.conversationId = conversation.id;
              history.agentRunId = prepared.run.id;
              history.status = "queued";
              await tx.audit
                .recorder({
                  clientInstanceId: options.clientInstanceId,
                  correlationId: job.correlationId
                })
                .record("scheduled_start.fired", {
                  subject: start.id,
                  payload: { conversationId: conversation.id, agentRunId: prepared.run.id }
                });
            }
          }
          if (history.reason) history.status = "failed";
        }
        await tx.scheduledStarts.addRun({
          clientInstanceId: options.clientInstanceId,
          run: history
        });
        await tx.scheduledStarts.pruneRunless({
          clientInstanceId: options.clientInstanceId,
          scheduledStartId: start.id,
          keepAfter: new Date(
            moment.getTime() - options.config.retention.auditDays * 86_400_000
          ).toISOString()
        });
        if (history.reason === "owner_unavailable" || history.reason === "workspace_unavailable") {
          await tx.scheduledStarts.update({
            clientInstanceId: start.clientInstanceId,
            id: start.id,
            ownerUserId: start.ownerUserId,
            patch: { state: "paused", nextRunAt: null },
            now: moment.toISOString()
          });
        } else if (!job.payload.manual) await advance(tx, start, moment);
      });
    },
    async onExhausted(job, tx) {
      const start = await tx.scheduledStarts.get({
        clientInstanceId: options.clientInstanceId,
        id: job.payload.scheduledStartId,
        forUpdate: true
      });
      if (start && start.ownerUserId === job.payload.ownerUserId) {
        const existing = await tx.scheduledStarts.getRun({
          clientInstanceId: start.clientInstanceId,
          scheduledStartId: start.id,
          scheduledFor: job.payload.dueAt
        });
        if (!existing)
          await tx.scheduledStarts.addRun({
            clientInstanceId: start.clientInstanceId,
            run: {
              id: createPlatformId<"ScheduledStartRunId">("scheduled_run"),
              scheduledStartId: start.id,
              scheduledFor: job.payload.dueAt,
              conversationId: null,
              agentRunId: null,
              status: "failed",
              reason: "dispatch_failed",
              personalConnectionsAllowed: start.personalConnectionsAllowed,
              createdAt: now().toISOString()
            }
          });
      }
      if (
        start &&
        start.ownerUserId === job.payload.ownerUserId &&
        !job.payload.manual &&
        start.state === "active" &&
        start.nextRunAt === job.payload.dueAt
      )
        await advance(
          tx,
          start,
          new Date(Math.max(now().getTime(), Date.parse(job.payload.dueAt)))
        );
    }
  });
}

/** Whether a guardrail on chat input blocks the prompt. Nothing of it is kept for the check. */
async function promptBlocked(
  options: ChatServerOptions,
  input: {
    messageId: MessageId;
    start: ScheduledStart;
    owner: AuthenticatedUser;
    correlationId: string;
  }
): Promise<boolean> {
  try {
    await checkChatInput(options, {
      messageId: input.messageId,
      text: input.start.prompt,
      attachments: [],
      agentName: input.start.agentName,
      workspaceId: input.start.collaborationWorkspaceId,
      user: input.owner,
      correlationId: input.correlationId,
      acceptWarnings: true,
      repeated: false
    });
    return false;
  } catch (error) {
    if (error instanceof AppError && error.code === "GUARDRAIL_BLOCKED") return true;
    throw error;
  }
}

async function advance(tx: PlatformStores, start: ScheduledStart, moment: Date) {
  const cron = parseCron(start.cron);
  const nextRunAt = cron
    ? (nextDueAfter([cron], moment, start.timeZone)?.toISOString() ?? null)
    : null;
  const updated = await tx.scheduledStarts.update({
    clientInstanceId: start.clientInstanceId,
    id: start.id,
    ownerUserId: start.ownerUserId,
    patch: { nextRunAt, ...(nextRunAt ? {} : { state: "paused" as const }) },
    now: moment.toISOString()
  });
  if (nextRunAt) await schedulePromptJob(tx, updated, nextRunAt);
}
