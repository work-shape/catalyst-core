import { Readable } from "node:stream";
import { displaysInline, downloadAnswerSchema } from "../http/download";
import {
  isRegisteredOperation,
  operationPathParamNames,
  type Operation
} from "@work-shape/catalyst-api-contract";
import {
  AppError,
  isAppError,
  isAppErrorCode,
  operationDenialError,
  requireAuthScope,
  type AuthenticatedIdentity,
  type LocaleCode,
  type ModuleRouteContext,
  type OperationAuthorization,
  type OperationAuthorizeContext,
  type OperationCall,
  type OperationChangeClass,
  type OperationDefinition,
  type OperationDraftContext,
  type OperationEffect,
  type OperationExecutionContext,
  type OperationOrigin,
  type OperationRegistry,
  type OperationResource,
  type OperationResult,
  type OperationUpload,
  type PolicyTarget,
  type PolicyValue,
  type StorePage
} from "@work-shape/catalyst-core";
import { hiddenModuleOperation, runOperation } from "@work-shape/catalyst-tool-execution";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { checkResponse } from "../http/check-response";
import { paginate, pageScope, storePage } from "../http/paging";
import type { ResolvedChatServerOptions } from "../types";
import { operationRunHref, toOperationRunResource } from "./operation-run-resource";

/**
 * How long a call may run where its operation names no time of its own. A run still running
 * after it counts as interrupted and is failed with the code `interrupted`.
 */
const DEFAULT_OPERATION_TIMEOUT_MS = 5 * 60 * 1000;

type OperationFaceOptions = Pick<ResolvedChatServerOptions, "operationCalls" | "config" | "logger">;

/** What an implementation knows about the call, with the page of a list operation. */
export type OperationBindingContext = OperationExecutionContext & {
  paging: StorePage | undefined;
};

/** What `respond` may set on an HTTP answer beside its body. */
export interface AnswerHeaders {
  header(name: string, value: string): unknown;
}

/** What a registration adds to the descriptor of the API contract, before types narrow it. */
export interface AssembledOperationBinding {
  changeClass?: OperationChangeClass;
  /** The release's own policy value. Without one the instance default of the effect applies. */
  defaultPolicy?: PolicyValue;
  events?: OperationDefinition["events"];
  module?: string;
  timeoutMs?: number;
  /**
   * How large the body of a call may be, where the server's own limit is too small for what
   * the operation takes. The HTTP route reads it; the registry knows nothing of bodies.
   */
  bodyLimitBytes?: number;
  /**
   * For a multipart descriptor: the most bytes its one file may have. A larger file reaches
   * the operation cut after one byte more, and the operation refuses it as too large.
   */
  uploadLimitBytes?: number;
  /** Records every call of a reading operation. See `recordsEveryCall` of the definition. */
  recordsEveryCall?: true;
  /**
   * Decides who may call an operation whose descriptor requires no right, from the parsed
   * input and the caller's rights. It is asked where a named right is: before the policy, the
   * guardrails and an approval. Such an operation must have one, and no other may.
   */
  authorize?(
    input: unknown,
    context: OperationAuthorizeContext
  ): OperationAuthorization | Promise<OperationAuthorization>;
  /** What the call touches: what the right is checked on and the subject of its events. */
  resource?(input: unknown): OperationResource | undefined;
  /** See `inputWithoutSecrets` of the definition: the marked input of a call that holds a password. */
  inputWithoutSecrets?(input: unknown): unknown;
  /** What the policy is asked about, where the resource does not say it all. */
  policyTargets?(input: unknown): readonly PolicyTarget[] | Promise<readonly PolicyTarget[]>;
  /** See `touches` of the definition: what the call touches that its resource does not name. */
  touches?: OperationDefinition["touches"];
  /** See `beforeEvents` of the definition: the before-event of each asset a call writes. */
  beforeEvents?: OperationDefinition["beforeEvents"];
  /** See `heldInputKeys` of the definition. */
  heldInputKeys?: readonly string[];
  /** See `approval` of the definition: who decides a call that waits for an approval. */
  approval?: OperationDefinition["approval"];
  /** See `policyFloorOf` of the definition: the value no call of this origin is looser than. */
  policyFloorOf?: OperationDefinition["policyFloorOf"];
  execute(input: unknown, context: OperationBindingContext): unknown;
  /**
   * What an HTTP call reads in place of the output: the output with what only this reader may
   * see now. It is resolved for every answer and is never part of the Operation Run.
   */
  respond?(
    output: unknown,
    context: { actor: AuthenticatedIdentity; reply: AnswerHeaders }
  ): unknown;
  /**
   * For an operation that answers a redirect: where a refused or failed call sends the
   * browser instead of an error body. Nothing answers the error as for any operation.
   */
  redirectOnError?(
    error: unknown,
    /** The request as it arrived, unchecked: also a call refused before its input was read. */
    request: { query: unknown; params: unknown }
  ): string | undefined;
}

export interface OperationFace {
  readonly registry: OperationRegistry;
  register(operation: Operation, binding: AssembledOperationBinding): void;
  callFromModule(
    call: Pick<
      OperationCall,
      "operation" | "input" | "actor" | "workspaceId" | "correlationId" | "idempotencyKey"
    >,
    routeEffect: OperationEffect,
    locale: LocaleCode
  ): ReturnType<ModuleRouteContext["runOperation"]>;
  /** Runs one call and answers as the outcome's class says. Returns the body to send. */
  answer(
    operation: Operation,
    call: {
      identity: AuthenticatedIdentity;
      origin: OperationOrigin;
      correlationId: string;
      input: unknown;
      idempotencyKey: string | undefined;
      /** The caller's language, as the request names it: what the operation writes for them. */
      locale?: LocaleCode;
      /**
       * The operation of the registry the call runs as, where the descriptor is the route of
       * a family of operations that exist per resource. Without it the descriptor's own.
       */
      runs?: string;
      moduleCall?: Pick<OperationCall, "moduleCallBinding" | "workspaceId">;
      /** The effect of that operation, where it is not the descriptor's own. */
      effect?: OperationEffect;
      /**
       * Set where `runs` names an operation no resource has. The call then runs as that name
       * all the same: a caller without `right` on the instance is refused and the refusal is
       * recorded, as for a resource that exists, and a caller who holds it reads `notFound`.
       */
      absent?: { right: string; notFound: string };
      /** The file the request carried, for the call alone. */
      upload?: OperationUpload;
      /**
       * Set where the route makes a draft's call, as a try does: the call path decides where it
       * goes (ADR-0031), and the answer names it as `{ target, output }`, a simulated change
       * included.
       */
      draft?: OperationDraftContext;
      /** See `respond` of the binding. */
      respond?: AssembledOperationBinding["respond"];
    },
    reply: FastifyReply
  ): Promise<unknown>;
}

const recordSchema = z.record(z.string(), z.unknown());
const runReferenceSchema = z.object({ operationRunId: z.string() });

/** The registration shared by HTTP routes and processes that serve no HTTP. */
export function createOperationRegistration(
  registry: OperationRegistry
): OperationFace["register"] {
  return (operation, binding) => {
    if (!isRegisteredOperation(operation)) {
      throw new Error(`Operation '${operation.id}' is not defined as a registered operation`);
    }
    if (operation.auth !== "user" && operation.auth !== "principal") {
      throw new Error(`Operation '${operation.id}' must authenticate its caller`);
    }
    const { response } = operation;
    if (
      response.kind !== "json" &&
      response.kind !== "page" &&
      response.kind !== "redirect" &&
      response.kind !== "blob"
    ) {
      throw new Error(`Operation '${operation.id}' must answer JSON`);
    }
    const [action, ...furtherActions] = operation.requires ?? [];
    if (furtherActions.length > 0) {
      throw new Error(`Operation '${operation.id}' may require one right`);
    }
    // Nothing is unchecked by omission: either the registry checks the right the descriptor
    // names, or the registration brings the check.
    const { authorize } = binding;
    if (action !== undefined && authorize !== undefined) {
      throw new Error(
        `Operation '${operation.id}' requires '${action}' and may not check rights itself too`
      );
    }
    const rights =
      action !== undefined
        ? { action }
        : authorize !== undefined
          ? { action: null, authorize }
          : undefined;
    if (!rights) {
      throw new Error(`Operation '${operation.id}' requires no right and has no check of its own`);
    }
    const page =
      response.kind === "page"
        ? { order: response.order, descending: response.descending }
        : undefined;
    registry.register({
      name: operation.id,
      effect: operation.effect,
      changeClass: binding.changeClass,
      defaultPolicy: binding.defaultPolicy,
      ...(binding.recordsEveryCall ? { recordsEveryCall: true } : {}),
      // The descriptor says it, so the contract and the run agree: no kept answer, no `202`.
      ...(operation.secret ? { secret: true } : {}),
      ...rights,
      scope: operation.scope ?? null,
      auth: operation.auth,
      inputSchema: operationInputSchema(operation),
      outputSchema: response.kind === "blob" ? downloadAnswerSchema : response.schema,
      resource: (input) => binding.resource?.(input),
      ...(binding.policyTargets ? { policyTargets: binding.policyTargets } : {}),
      ...(binding.touches ? { touches: binding.touches } : {}),
      ...(binding.beforeEvents ? { beforeEvents: binding.beforeEvents } : {}),
      ...(binding.heldInputKeys ? { heldInputKeys: binding.heldInputKeys } : {}),
      ...(binding.approval ? { approval: binding.approval } : {}),
      ...(binding.policyFloorOf ? { policyFloorOf: binding.policyFloorOf } : {}),
      ...(binding.inputWithoutSecrets ? { inputWithoutSecrets: binding.inputWithoutSecrets } : {}),
      events: binding.events,
      http: { method: operation.method, path: operation.path },
      timeoutMs: binding.timeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS,
      module: binding.module,
      async execute(input, context) {
        if (!page) {
          return binding.execute(input, { ...context, paging: undefined });
        }
        // A list operation returns its rows and the face cuts the page, as for every list.
        const query = recordSchema.parse(input);
        const scope = pageScope(operation.id, {}, query);
        const rows = await binding.execute(input, {
          ...context,
          paging: storePage(query, page.order, scope)
        });
        return paginate(
          z.array(z.unknown()).parse(rows),
          query,
          page.order,
          page.descending,
          scope
        );
      }
    });
  };
}

/**
 * The HTTP face of the operation registry. An operation registered here is reached through
 * `runOperation`. Every recorded call is an Operation Run and names it in `Operation-Run-Id`;
 * an allowed read of an operation that does not record every call leaves none and names none.
 * The status of the answer says how the call went: `200` with the output, `202` with the run while it waits for an approval or, sent unattended, for its person's confirmation in the Inbox,
 * `403` for a refusal, the operation's own error for a failure.
 */
export function createOperationFace(options: OperationFaceOptions): OperationFace {
  const { registry, deps } = options.operationCalls;

  return {
    registry,
    register: createOperationRegistration(registry),
    async callFromModule({ workspaceId, ...call }, routeEffect, locale) {
      const definition = await registry.resolve(call.operation);
      if (!definition) throw new AppError("NOT_FOUND", "Operation is not available");
      if (routeEffect !== "changing" && definition.effect === "changing") {
        throw new AppError("FORBIDDEN", "A reading module route cannot call a changing Operation");
      }
      if (definition.scope) requireAuthScope(call.actor, definition.scope);
      const { result } = await runOperation(
        {
          ...call,
          ...(definition.moduleRule?.scope === "workspace" ? { workspaceId } : {}),
          effect: definition.effect,
          origin: { kind: "user" }
        },
        deps,
        { locale, fallbackWorkspaceId: workspaceId }
      );
      return directResult(result);
    },
    async answer(operation, call, reply) {
      const name = call.runs ?? operation.id;
      const absent = call.absent && absentOperation(operation, name, call.absent);
      const outcome = await runOperation(
        {
          operation: name,
          ...call.moduleCall,
          effect: call.effect ?? operation.effect,
          input: call.input,
          actor: call.identity,
          origin: call.origin,
          idempotencyKey: call.idempotencyKey,
          correlationId: call.correlationId,
          ...(call.draft ? { draft: call.draft } : {})
        },
        absent
          ? { ...deps, registry: { ...registry, resolve: () => Promise.resolve(absent) } }
          : deps,
        {
          ...(call.locale === undefined ? {} : { locale: call.locale }),
          ...(call.upload ? { upload: call.upload } : {})
        }
      ).catch((error: unknown) => {
        if (
          call.moduleCall &&
          isAppError(error) &&
          (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")
        )
          throw hiddenModuleOperation();
        // A repeated call that cannot be answered still names the run that holds its key.
        const run = isAppError(error) ? runReferenceSchema.safeParse(error.details) : undefined;
        if (run?.success) void reply.header("operation-run-id", run.data.operationRunId);
        throw error;
      });
      const { result, run } = outcome;
      // Hide record denials before exposing any run or replay headers. Policy and
      // guardrail decisions after admission retain the ordinary response.
      if (
        call.moduleCall &&
        ((result.status === "denied" && result.reason.kind === "forbidden") ||
          (result.status === "failed" &&
            (result.error.code === "NOT_FOUND" || result.error.code === "FORBIDDEN")))
      )
        throw hiddenModuleOperation();
      if (!outcome.unrecorded) void reply.header("operation-run-id", run.id);
      if (outcome.replayed) void reply.header("idempotent-replayed", "true");
      // A draft's call answers where it went beside what it answered.
      if (call.draft && (result.status === "done" || result.status === "dry_run")) {
        const answer = {
          target: result.status === "dry_run" ? "dry_run" : run.target,
          output: result.output ?? null
        };
        if (operation.response.kind === "json") {
          checkResponse(options, operation, operation.response.schema, answer);
        }
        return answer;
      }
      switch (result.status) {
        case "done": {
          if (operation.response.kind === "blob") {
            const download = downloadAnswerSchema.parse(result.output);
            return reply
              .header("content-type", download.contentType)
              .header(
                "content-disposition",
                `${download.inline === true && displaysInline(download.contentType) ? "inline" : "attachment"}; filename="${encodeURIComponent(download.filename)}"`
              )
              .header("cache-control", "private, no-store")
              .header("x-content-type-options", "nosniff")
              .send(Readable.from(download.body));
          }
          const body = call.respond
            ? await call.respond(result.output, { actor: call.identity, reply })
            : result.output;
          if (
            operation.response.kind === "json" ||
            operation.response.kind === "page" ||
            operation.response.kind === "redirect"
          ) {
            checkResponse(options, operation, operation.response.schema, body);
          }
          // A string sent directly by Fastify is plain text. The module contract is JSON
          // for every output, including strings and null.
          if (call.moduleCall) return reply.type("application/json").send(JSON.stringify(body));
          return body;
        }
        case "pending_approval":
        // The operation's work goes on after the call: the run says when it ended.
        case "running":
        // A confirmation of a call sent unattended waits in its person's Inbox (OP-4b).
        case "pending_confirmation":
          void reply.status(202).header("location", operationRunHref(run));
          return toOperationRunResource(run);
        default:
          return directResult(result);
      }
    }
  };
}

/** Direct calls share the same refusal and failure mapping, including calls from a module. */
function directResult(result: OperationResult) {
  switch (result.status) {
    case "denied":
      throw operationDenialError(result.reason);
    case "failed":
      // The run recorded what the error envelope lets out, so this tells nothing more:
      // the message it kept is one that may be said, whatever the status of its code.
      throw isAppErrorCode(result.error.code)
        ? new AppError(result.error.code, result.error.message, result.error.details, {
            exposeMessage: true
          })
        : new AppError("INTERNAL", "The operation failed");
    case "expired":
      throw new AppError(
        "OPERATION_EXPIRED",
        "The call expired before it was approved. Call again with a new Idempotency-Key.",
        { operationRunId: result.runId }
      );
    case "dry_run":
      throw new AppError("INTERNAL", "A direct call is no call of a draft");
    default:
      return result;
  }
}

/**
 * The operation of a resource that is not there, for the one call that named it. It asks the
 * right of the kind on the instance, as the registry would ask the resource's operation of a
 * caller who holds nothing on that resource, and records the refusal the same way. A caller
 * who holds the right may know that the resource does not exist and reads so.
 */
function absentOperation(
  route: Operation,
  name: string,
  absent: { right: string; notFound: string }
): OperationDefinition {
  return {
    name,
    effect: route.effect,
    action: null,
    authorize(_input, context) {
      const decision = context.access.authorize(absent.right);
      if (decision.allowed) throw new AppError("NOT_FOUND", absent.notFound);
      return { allowed: false, action: absent.right, reason: decision.reason };
    },
    scope: null,
    auth: route.auth === "user" ? "user" : "principal",
    inputSchema: z.unknown(),
    outputSchema: z.unknown(),
    resource: () => undefined,
    http: { method: route.method, path: route.path },
    timeoutMs: DEFAULT_OPERATION_TIMEOUT_MS,
    execute: () => Promise.reject(new AppError("NOT_FOUND", absent.notFound))
  };
}

/** What a path names: an id or a name. No store holds a NUL byte, so none is accepted. */
const pathParamSchema = z
  .string()
  .refine((value) => !value.includes("\u0000"), "A name must not contain a NUL byte");

/**
 * One flat input for every surface: the fields of the body, the query and the path. Two parts
 * that name the same field would hide one of them, so that is refused at registration.
 */
function operationInputSchema(operation: Operation): z.ZodType {
  if (operation.body && !(operation.body instanceof z.ZodObject)) {
    throw new Error(`The body of operation '${operation.id}' must be an object`);
  }
  const parts: Record<string, z.ZodType>[] = [
    operation.body?.shape ?? {},
    operation.query?.shape ?? {},
    Object.fromEntries(
      operationPathParamNames(operation.path).map((name) => [name, pathParamSchema])
    )
  ];
  const shape: Record<string, z.ZodType> = {};
  for (const [name, schema] of parts.flatMap((part) => Object.entries(part))) {
    if (name in shape) {
      throw new Error(`Operation '${operation.id}' names the input field '${name}' twice`);
    }
    shape[name] = schema;
  }
  return z.object(shape);
}
