import { eq, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { approvalRequests, conversations, operationRuns } from "./schema";
import { workflowRuns } from "./schema/workflowRuns";

// A call or request that belongs to a Workflow run whose values are already pruned: through the
// run thread its agent made it in, or as a call of the run's own steps (origin `workflow`). What
// is written there after the prune (a call approved before it and executed after, a decision
// made after it) keeps what the prune keeps and no more. One that belongs to no run is as ever.

// A writer must lock even an unpruned run. If it waits for the prune, FOR SHARE returns the
// updated row under READ COMMITTED; if it wins, the prune scrubs its write after commit.
const prunedRun = (clientInstanceId: AnyColumn, runId: SQL, lock = sql``) =>
  sql<boolean>`(select ${workflowRuns.dataPrunedAt} from ${workflowRuns}
    where ${eq(workflowRuns.clientInstanceId, clientInstanceId)}
      and ${workflowRuns.id} = ${runId} ${lock}) is not null`;

/** The conversation of the row at hand is a thread of a pruned run. */
export const isPrunedRunThread = prunedRun(
  conversations.clientInstanceId,
  sql`${conversations.workflowRunId}`
);

const threadRunId = (clientInstanceId: AnyColumn, conversationId: SQL | AnyColumn) =>
  sql`(select ${conversations.workflowRunId} from ${conversations}
    where ${conversations.clientInstanceId} = ${clientInstanceId}
      and ${conversations.id} = ${conversationId})`;

const callRunId = sql`coalesce(
  ${threadRunId(operationRuns.clientInstanceId, operationRuns.conversationId)},
  case when ${operationRuns.originKind} = 'workflow' then ${operationRuns.origin}->>'workflowRunId' end)`;

/** Whether the call belongs to a pruned Workflow run. Takes the run's share lock. */
export const callOfPrunedRun = prunedRun(operationRuns.clientInstanceId, callRunId, sql`for share`);

const heldCall = sql`${operationRuns.clientInstanceId} = ${approvalRequests.clientInstanceId}
  and ${operationRuns.id} = ${approvalRequests.payload}->>'runId'`;

/** Lock the Workflow run of the request or its held call before the conversation and request rows. */
export const requestOfPrunedRun = prunedRun(
  approvalRequests.clientInstanceId,
  sql`coalesce(
    ${threadRunId(approvalRequests.clientInstanceId, sql`${approvalRequests.origin}->>'conversationId'`)},
    (select ${callRunId} from ${operationRuns} where ${heldCall}))`,
  sql`for share`
);

/** The request of the row at hand held a call: its payload names an Operation Run. */
export const heldCallRequest = sql`exists (select 1 from ${operationRuns} where ${heldCall})`;

/** A JSON value as `jsonb`, for a written value the statement may still drop. */
export const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

/**
 * The keys of a JSON object that stay, or null where it holds none. For the values of a pruned
 * run: whitelist rather than subtract, so a key added later does not escape the prune.
 */
export const onlyKeys = (column: SQL | AnyColumn, keys: readonly string[]) =>
  sql`case when ${column} is null then null else (select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    from jsonb_each(${column}) where key in (${sql.join(
      keys.map((key) => sql`${key}`),
      sql`, `
    )})) end`;

/**
 * What a held call's settled request keeps of what its call came to: which call and request,
 * how it was carried out, and the code of an error without its message.
 */
export const minimizedHeldCallResult = (applyResult: SQL | AnyColumn) =>
  sql`${onlyKeys(applyResult, ["runId", "requestId", "execution", "approvalRequestId"])}
    || case when jsonb_typeof(${applyResult}->'error') = 'object'
      then jsonb_build_object('error', ${onlyKeys(sql`${applyResult}->'error'`, ["code"])})
      else '{}'::jsonb end`;
