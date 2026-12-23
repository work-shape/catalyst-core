import { apiOperations, type ApprovalRequestListScope } from "@work-shape/catalyst-api-contract";
import type { LocaleCode, StorePage } from "@work-shape/catalyst-core";
import {
  AppError,
  GRANT_SCOPE_KINDS,
  asPersonWithoutKey,
  callerPresence,
  confirmsAsPerson,
  createPersonLabelLookup,
  dataHandoverSubjectConfirmation,
  getSubjectUserId,
  hasAuthScope,
  isJsonObject,
  operationDenialError,
  type AccessResource,
  type ActorAccess,
  type ApprovalPreviewViewer,
  type ApprovalRequest,
  type BeforeActionCheck,
  type ApprovalRequestContext,
  type ApprovalRequestCreator,
  type ApprovalRequestDecision,
  type ApprovalRequestHandler,
  type ApprovalRequestHandlerRegistry,
  type ApprovalRequestListFilter,
  type ApprovalRequestPendingLimits,
  type ApprovalRequestStatus,
  type ApprovalRequestStore,
  type ApprovalSubjectKind,
  type AuditEventName,
  type AuditRecorder,
  type AuthenticatedUser,
  type Authorizer,
  type ClientInstanceId,
  type JsonObject,
  type OperationBeforeEvent,
  type PersonLabelLookup,
  type UserStore,
  type ApprovalFurtherRight,
  type ApprovalTransactionStores,
  type RuntimeCallContext
} from "@work-shape/catalyst-core";
import { guardrailDenial } from "@work-shape/catalyst-tool-execution";
import { HELD_ASSET_OPERATION } from "./held-asset-preview";
import { readablePage } from "../http/paging";
import { approvalRequestChecks } from "./approval-request-checks";
import { furtherRightDecision } from "./further-right";

/** Scopes the approval routes require; the view flags use the same ones. */
const APPROVAL_DECIDE_AUTH_SCOPE = "governance:write";
const APPROVAL_WITHDRAW_AUTH_SCOPE = "conversation:write";

// Bound optional help cached for opened request revisions; older items can be computed again.
const APPROVER_CACHE_ENTRIES_MAX = 500;

/** How far back the list of decided requests reaches. Older decisions stay in the audit trail. */
const DECIDED_LIST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The decided list and its count: everything no longer pending that changed inside the window. */
function decidedListFilter(): { excludeStatus: "pending"; updatedSince: Date } {
  return { excludeStatus: "pending", updatedSince: new Date(Date.now() - DECIDED_LIST_WINDOW_MS) };
}

type CallContext = Pick<RuntimeCallContext, "correlationId"> &
  Partial<Omit<RuntimeCallContext, "user" | "clientInstanceId" | "correlationId">>;

export interface ApprovalRequestWorkflowOptions {
  clientInstanceId: ClientInstanceId;
  store: ApprovalRequestStore;
  handlers: ApprovalRequestHandlerRegistry;
  auditRecorder: AuditRecorder;
  /**
   * Answers at `approval_request.before_create` before a request is filed, and at the before-
   * events of a change when it is approved or reverted. Without it nothing is checked.
   */
  checks?: BeforeActionCheck;
  /**
   * The language of the person who opens a request: their account's, else the one their
   * request names, else the instance's. A kind words its review in it. Absent: the request's.
   */
  readerLocale?(userId: string, requested: LocaleCode | undefined): Promise<LocaleCode>;
  onDecided?(request: ApprovalRequest): void | Promise<void>;
  /**
   * The accounts whose names a request shows as they are now: its requester, who decided and
   * who reverted it. Without it a request shows the names stored with it.
   */
  users?: Pick<UserStore, "getUser">;
  /**
   * Reads the requester's own rights when a request is filed. A request whose requester holds
   * its deciding right then is listed in To decide for them alone (`requesterDecides`).
   * Without it every request is listed to all who may decide it.
   */
  authorizer?: Pick<Authorizer, "forActor">;
  /** A few people this reader can see who currently hold this request's approval right. */
  approverNames?(
    user: AuthenticatedUser,
    handler: ApprovalRequestHandler,
    request: ApprovalRequest
  ): Promise<string[]>;
}

export interface ApprovalRequestView extends ApprovalRequest {
  preview: JsonObject;
  canDecide: boolean;
  canWithdraw: boolean;
  canRevert: boolean;
}

export class ApprovalRequestWorkflow implements ApprovalRequestCreator {
  private readonly approverNames = new Map<
    string,
    { updatedAt: string; names: Promise<string[]> }
  >();

  constructor(private readonly options: ApprovalRequestWorkflowOptions) {}

  async createRequest(
    user: AuthenticatedUser,
    context: CallContext,
    command: Pick<
      ApprovalRequest,
      "kind" | "summary" | "payload" | "origin" | "addresseeUserId"
    > & {
      pendingLimits?: ApprovalRequestPendingLimits;
    }
  ): Promise<ApprovalRequest> {
    this.assertClientInstance(user);
    const handler = this.handler(command.kind);
    const validated = handler.validate(command.payload);
    const payload = handler.filedPayload ? await handler.filedPayload(validated) : validated;
    if (!command.summary.trim()) {
      throw new AppError("VALIDATION_FAILED", "Approval request summary is required");
    }
    const checks = this.options.checks
      ? await approvalRequestChecks(
          this.options.checks,
          {
            event: "approval_request.before_create",
            subjectKind: command.kind,
            fields: () => {
              const newContent = handler.checkContent?.(payload);
              return newContent === undefined
                ? undefined
                : { summary: command.summary, newContent };
            },
            ...(command.origin ? { origin: command.origin } : {})
          },
          {
            ...context,
            user,
            clientInstanceId: this.options.clientInstanceId
          }
        )
      : [];
    const blocked = checks.filter((check) => check.status === "blocked");
    if (blocked.length > 0) {
      throw new AppError(
        "VALIDATION_FAILED",
        `Approval request blocked: ${blocked.map((check) => check.message).join("; ")}`
      );
    }
    const requesterDecides = await this.requesterDecides(user, handler, {
      ...command,
      payload
    });
    const request = await this.options.store.createApprovalRequest({
      ...command,
      payload,
      ...(requesterDecides ? { requesterDecides: true } : {}),
      checks,
      clientInstanceId: this.options.clientInstanceId,
      requestedBy: { id: user.id, displayLabel: user.displayLabel },
      // A request that an Agent Run proposes is created only while the run holds its lease.
      runFence: context.runFence
    });
    await this.record(user, context, "approval_request.created", request);
    return request;
  }

  /**
   * Whether the requester may decide the request they file, with their own rights as they are
   * now and never a key's: they hold its deciding right and every further right it asks. A
   * request addressed to a person, or hidden from its requester, is never theirs this way.
   */
  private async requesterDecides(
    user: AuthenticatedUser,
    handler: ApprovalRequestHandler,
    command: Pick<ApprovalRequest, "kind" | "summary" | "payload" | "addresseeUserId">
  ): Promise<boolean> {
    const { authorizer } = this.options;
    if (!authorizer || command.addresseeUserId !== undefined || handler.hiddenFromRequester)
      return false;
    const access = await authorizer.forActor(asPersonWithoutKey(user));
    const filed: ApprovalRequest = {
      id: "",
      clientInstanceId: this.options.clientInstanceId,
      kind: command.kind,
      summary: command.summary,
      payload: command.payload,
      requestedBy: { id: user.id, displayLabel: user.displayLabel },
      status: "pending",
      checks: [],
      createdAt: "",
      updatedAt: ""
    };
    try {
      return decidesRequest(handler, filed, user, access);
    } catch {
      // A payload the kind cannot read names no right: the request goes to its deciders.
      return false;
    }
  }

  async getRequest(
    user: AuthenticatedUser,
    access: ActorAccess,
    context: CallContext,
    requestId: string
  ): Promise<ApprovalRequestView> {
    const request = await this.visibleRequest(user, access, requestId);
    return this.detailView(user, access, context, request);
  }

  private async detailView(
    user: AuthenticatedUser,
    access: ActorAccess,
    context: CallContext,
    request: ApprovalRequest
  ): Promise<ApprovalRequestView> {
    const locale = this.options.readerLocale
      ? await this.options.readerLocale(user.id, context.locale)
      : context.locale;
    return this.view(
      user,
      { access, inList: false, ...(locale ? { locale } : {}) },
      context,
      request
    );
  }

  async listRequests(
    user: AuthenticatedUser,
    access: ActorAccess,
    context: CallContext,
    filter: {
      status?: ApprovalRequestStatus;
      /**
       * `decided`: no longer pending, changed in the last 30 days. `others_own`: the pending
       * requests other people filed who may decide them themselves.
       */
      scope?: ApprovalRequestListScope;
      page?: StorePage;
    } = {}
  ): Promise<ApprovalRequestView[]> {
    const { kinds, subjectKinds } = await this.reviewable(user, access);
    // A person without any kind's right reads the confirmations addressed to them, and
    // nothing else; one who has none is refused the queue as before (OP-4b).
    if (
      kinds.length === 0 &&
      subjectKinds.length === 0 &&
      !(await this.hasAddressedRequests(user))
    ) {
      throw new AppError("FORBIDDEN", "Approval review requires a registered kind's permission");
    }
    const { scope, ...storeFilter } = filter;
    const requests = await this.seenRequests(user, {
      kinds,
      subjectKinds,
      ...storeFilter,
      ...(scope === "decided" ? decidedListFilter() : {}),
      ...(scope === "others_own" ? { status: "pending", othersSelfDecided: "only" } : {})
    });
    // One viewer for the page: what a kind reads for one row it does not read for the next.
    const viewer: ApprovalPreviewViewer = { access, inList: true };
    const labelOf = this.personLabels();
    return Promise.all(
      requests.map((request) => this.view(user, viewer, context, request, labelOf))
    );
  }

  /**
   * The requests the caller made, in any status. It needs no review permission: a request is
   * visible to the person who made it, unless it is addressed to somebody else. A request
   * addressed to a person is theirs alone, its requester included (OP-4b): a notice is read by
   * its addressee, never by its sender.
   */
  async listOwnRequests(
    user: AuthenticatedUser,
    access: ActorAccess,
    context: CallContext,
    filter: { page?: StorePage } = {}
  ): Promise<ApprovalRequestView[]> {
    this.assertClientInstance(user);
    const requests = await this.seenRequests(user, {
      kinds: this.requesterKinds(),
      requestedById: user.id,
      ...filter
    });
    // One viewer for the page: what a kind reads for one row it does not read for the next.
    const viewer: ApprovalPreviewViewer = { access, inList: true };
    const labelOf = this.personLabels();
    return Promise.all(
      requests.map((request) => this.view(user, viewer, context, request, labelOf))
    );
  }

  async pendingCount(
    user: AuthenticatedUser,
    access: ActorAccess
  ): Promise<{
    count: number;
    canReview: boolean;
    decided: number;
    othersOwn: number;
    mine: { pending: number; total: number };
  }> {
    const { kinds, subjectKinds } = await this.reviewable(user, access);
    const reader = this.reader(user);
    const [listed, unseen, othersOwn, decided, mine] = await Promise.all([
      this.options.store.countPendingApprovalRequests({
        clientInstanceId: this.options.clientInstanceId,
        kinds,
        subjectKinds,
        reader
      }),
      this.unseenPending(user),
      // Not in the count, and no badge: their requesters decide them themselves.
      this.options.store.countPendingApprovalRequests({
        clientInstanceId: this.options.clientInstanceId,
        kinds,
        subjectKinds,
        reader,
        othersSelfDecided: "only"
      }),
      // What the decided list holds for this person: the same kinds and the same filter.
      this.options.store.countApprovalRequests({
        clientInstanceId: this.options.clientInstanceId,
        kinds,
        subjectKinds,
        reader,
        ...decidedListFilter()
      }),
      this.options.store.countOwnApprovalRequests({
        clientInstanceId: this.options.clientInstanceId,
        kinds: this.requesterKinds(),
        requestedById: user.id
      })
    ]);
    const count = listed - unseen;
    // A confirmation addressed to the person is theirs to review whatever rights they hold.
    return {
      count,
      canReview: kinds.length > 0 || subjectKinds.length > 0 || count + decided > 0,
      decided,
      othersOwn,
      mine
    };
  }

  async decideRequest(
    user: AuthenticatedUser,
    access: ActorAccess,
    context: CallContext,
    command: {
      requestId: string;
      decision: "approve" | "reject" | "request_changes";
      comment?: string;
    }
  ): Promise<ApprovalRequestView> {
    const request = await this.visibleRequest(user, access, command.requestId);
    const handler = this.handler(request.kind);
    // A request addressed to a person is theirs to decide, whatever rights they hold; only
    // they reach it here.
    if (request.addresseeUserId === undefined) {
      requireDecidingRight(handler, request, user, access);
      for (const right of furtherPermissionsOf(handler, request))
        requireFurtherRight(handler.requiredPermission, right, access);
      // Approving a hand-over of a source's data confirms it (DS-13c): only a person signed in
      // to the interface does, never a key.
      if (
        command.decision === "approve" &&
        dataHandoverSubjectConfirmation(request.payload.subject) !== undefined &&
        !confirmsAsPerson(user, { kind: "user" })
      )
        throw new AppError(
          "FORBIDDEN",
          "Approving a hand-over of a source's data confirms it, which only a person signed in to the interface does. Approve it in the Inbox.",
          { reason: "data_handover_person_only" },
          { exposeMessage: true }
        );
    } else if (command.decision === "request_changes") {
      throw new AppError("VALIDATION_FAILED", "A confirmation is allowed or denied");
    }
    if (command.decision === "request_changes" && handler.approveOrRejectOnly)
      throw new AppError("VALIDATION_FAILED", "This request is approved or rejected");
    const comment = command.comment?.trim();
    if (command.decision === "request_changes" && !comment) {
      throw new AppError("VALIDATION_FAILED", "Requesting changes requires a comment");
    }
    const updated = await this.options.store.transitionPendingApprovalRequest({
      clientInstanceId: this.options.clientInstanceId,
      requestId: request.id,
      resolve: async (pending, stores) => {
        const decision = {
          approved: command.decision === "approve",
          decidedBy: user.id,
          decidedByLabel: user.displayLabel,
          decidedAt: new Date().toISOString(),
          ...(comment ? { comment } : {})
        };
        const handlerContext = this.handlerContext(pending, context, stores);
        if (command.decision !== "approve") {
          await this.assertNotApplied(pending, handlerContext);
          await this.endWithoutApproval(pending, decision, handlerContext);
          return {
            status: command.decision === "reject" ? "rejected" : "changes_requested",
            decision,
            ...this.endedPayload(pending)
          };
        }
        const payload = handler.validate(pending.payload);
        const stale = await handler.isStale(payload, handlerContext);
        if (stale) {
          // A kind that says why keeps the reason, and a decision that came too late to
          // count is not recorded as one.
          return {
            status: "superseded",
            ...(typeof stale === "object" ? { applyResult: stale.result } : {}),
            ...(typeof stale === "object" && stale.undecided ? {} : { decision }),
            ...this.endedPayload(pending)
          };
        }
        const refusal = await this.guardrailRefusal(
          (await handler.applyEvents?.(payload, handlerContext)) ?? [],
          pending,
          user,
          context,
          "approval"
        );
        if (refusal) {
          // Approved, and not applied: the item keeps why, as a held call's refusal does.
          return {
            status: "superseded",
            decision,
            applyResult: {
              execution: "refused",
              error: { code: refusal.code, message: refusal.message }
            },
            ...this.endedPayload(pending)
          };
        }
        const applyResult = await handler.apply(payload, user, { ...handlerContext, decision });
        return { status: "approved", decision, applyResult };
      }
    });
    await this.record(user, context, "approval_request.decided", updated);
    await this.options.onDecided?.(updated);
    return this.detailView(user, access, context, updated);
  }

  async withdrawRequest(
    user: AuthenticatedUser,
    access: ActorAccess,
    context: CallContext,
    requestId: string
  ): Promise<ApprovalRequestView> {
    const request = await this.visibleRequest(user, access, requestId);
    if (request.requestedBy.id !== user.id) {
      throw new AppError("FORBIDDEN", "Only the requester can withdraw an approval request");
    }
    if (this.options.handlers.get(request.kind)?.hiddenFromRequester) {
      throw new AppError("CONFLICT", "This request is not withdrawn as a request");
    }
    if (request.addresseeUserId !== undefined) {
      throw new AppError("CONFLICT", "A confirmation in your Inbox is answered with Allow or Deny");
    }
    const updated = await this.options.store.transitionPendingApprovalRequest({
      clientInstanceId: this.options.clientInstanceId,
      requestId,
      resolve: async (pending, stores) => {
        const handlerContext = this.handlerContext(pending, context, stores);
        await this.assertNotApplied(pending, handlerContext);
        const decision = {
          approved: false,
          decidedBy: user.id,
          decidedByLabel: user.displayLabel,
          decidedAt: new Date().toISOString()
        };
        await this.endWithoutApproval(pending, decision, handlerContext);
        return { status: "withdrawn", decision, ...this.endedPayload(pending) };
      }
    });
    await this.record(user, context, "approval_request.withdrawn", updated);
    await this.options.onDecided?.(updated);
    return this.detailView(user, access, context, updated);
  }

  async revertRequest(
    user: AuthenticatedUser,
    access: ActorAccess,
    context: CallContext,
    requestId: string
  ): Promise<ApprovalRequestView> {
    const request = await this.visibleRequest(user, access, requestId);
    const handler = this.handler(request.kind);
    requireDecidingRight(handler, request, user, access);
    for (const right of furtherPermissionsOf(handler, request))
      requireFurtherRight(handler.requiredPermission, right, access);
    const revert = handler.revert?.bind(handler);
    if (!revert)
      throw new AppError("CONFLICT", "This approval request kind does not support revert");
    const updated = await this.options.store.transitionApprovedApprovalRequest({
      clientInstanceId: this.options.clientInstanceId,
      requestId,
      resolve: async (approved, stores) => {
        const handlerContext = this.handlerContext(approved, context, stores);
        // The revision a revert writes back may predate a guardrail: it is read like a write.
        const refusal = await this.guardrailRefusal(
          (await handler.revertEvents?.(approved, handlerContext)) ?? [],
          approved,
          user,
          context,
          "revert"
        );
        if (refusal) throw refusal;
        await revert(approved, user, handlerContext);
        return {
          status: "reverted",
          decision: approved.decision,
          applyResult: approved.applyResult,
          reversion: {
            revertedBy: user.id,
            revertedByLabel: user.displayLabel,
            revertedAt: new Date().toISOString()
          }
        };
      }
    });
    await this.record(user, context, "approval_request.reverted", updated);
    await this.options.onDecided?.(updated);
    return this.detailView(user, access, context, updated);
  }

  /**
   * The refusal of a change a guardrail blocks, asked about the change as the request would
   * write it: an approved change before `apply`, or a revert before `revert`. A hold is
   * answered by the person who decides, who holds the right to approve the kind.
   */
  private async guardrailRefusal(
    events: readonly OperationBeforeEvent[],
    request: ApprovalRequest,
    user: AuthenticatedUser,
    context: CallContext,
    asked: "approval" | "revert"
  ): Promise<AppError | undefined> {
    const { checks } = this.options;
    if (!checks) return undefined;
    const { origin } = request;
    for (const event of events) {
      const answers = await checks.answer(
        {
          event: event.name,
          subject: event.subject,
          match:
            event.name === "operation.before_call"
              ? { operation: event.subject.name }
              : {
                  kind: event.subject.kind,
                  // An approved change is the agent's that proposed it, as when it was
                  // proposed; a revert is the person's who makes it.
                  ...(asked === "revert"
                    ? { origin: "user" }
                    : origin
                      ? { origin: "agent", agent: origin.agentName }
                      : {})
                },
          fields: event.checkable
        },
        {
          correlationId: context.correlationId,
          userId: getSubjectUserId(user),
          ...(origin ? { conversationId: origin.conversationId } : {}),
          ...(context.deadline ? { deadline: context.deadline } : {}),
          ...(context.signal ? { signal: context.signal } : {}),
          // At the approval the change is asked again: its other answers were kept when the
          // request was filed. A revert is a new write, whose answers are all kept.
          ...(asked === "approval" ? { repeated: true } : {})
        }
      );
      if (answers.some((answer) => answer.outcome === "block")) {
        return operationDenialError(
          guardrailDenial(
            [{ outcome: "block", guardrails: answers, subject: event.subject }],
            event.name
          )
        );
      }
    }
    return undefined;
  }

  /**
   * Apply may have committed before recording the approval failed. Such a request must not end
   * as rejected or withdrawn while its change is live; approving it again records the outcome.
   */
  private async assertNotApplied(
    pending: ApprovalRequest,
    context: ApprovalRequestContext
  ): Promise<void> {
    const handler = this.options.handlers.get(pending.kind);
    if (await handler?.isApplied?.(pending.payload, context)) {
      throw new AppError(
        "CONFLICT",
        "This request's change is already applied; approve it to record the outcome"
      );
    }
  }

  /** Tells the kind that its request ends without an approval, inside the transition. */
  private async endWithoutApproval(
    pending: ApprovalRequest,
    decision: ApprovalRequestDecision,
    context: ApprovalRequestContext
  ): Promise<void> {
    await this.options.handlers.get(pending.kind)?.declined?.(pending.payload, decision, context);
  }

  /** What the kind keeps of the payload of a request that ends here, where it says so. */
  private endedPayload(pending: ApprovalRequest): { payload?: JsonObject } {
    const payload = this.options.handlers.get(pending.kind)?.endedPayload?.(pending.payload);
    return payload ? { payload } : {};
  }

  private async visibleRequest(
    user: AuthenticatedUser,
    access: ActorAccess,
    requestId: string
  ): Promise<ApprovalRequest> {
    this.assertClientInstance(user);
    const request = await this.options.store.getApprovalRequest({
      clientInstanceId: this.options.clientInstanceId,
      requestId
    });
    const handler = request ? this.options.handlers.get(request.kind) : undefined;
    if (
      !request ||
      // A request addressed to a person is theirs alone: to anyone else it does not exist,
      // an instance admin and a holder of the kind's right included (OP-4b).
      (request.addresseeUserId !== undefined
        ? request.addresseeUserId !== user.id
        : (request.requestedBy.id !== user.id || handler?.hiddenFromRequester === true) &&
          (!handler || !holdsDecidingRight(handler, request, user, access))) ||
      !(await this.addresseeSees(user, request))
    ) {
      throw new AppError("NOT_FOUND", "Approval request was not found");
    }
    return request;
  }

  /**
   * Whether the person a request is addressed to may still see what it is about, where its kind
   * says that it is about something. A request addressed to nobody is its deciders' by right.
   */
  private async addresseeSees(user: AuthenticatedUser, request: ApprovalRequest): Promise<boolean> {
    const handler = this.options.handlers.get(request.kind);
    if (request.addresseeUserId === undefined || !handler?.addresseeMaySee) return true;
    return handler.addresseeMaySee(handler.validate(request.payload), user);
  }

  /**
   * A list as its reader may see it: without the requests addressed to them whose subject they
   * lost sight of. Left out before the page is cut, so a page is full and its cursor holds.
   */
  private async seenRequests(
    user: AuthenticatedUser,
    {
      page,
      ...filter
    }: Omit<ApprovalRequestListFilter, "clientInstanceId" | "reader"> & {
      page?: StorePage;
    }
  ): Promise<ApprovalRequest[]> {
    const read = async (from?: StorePage) => {
      const requests = await this.options.store.listApprovalRequests({
        clientInstanceId: this.options.clientInstanceId,
        reader: this.reader(user),
        ...filter,
        ...(from ? { page: from } : {})
      });
      return Promise.all(
        requests.map(async (request) => ({
          request,
          seen: await this.addresseeSees(user, request)
        }))
      );
    };
    const rows = page
      ? await readablePage(
          page,
          read,
          ({ seen }) => seen,
          ({ request }) => [request.createdAt, request.id]
        )
      : (await read()).filter(({ seen }) => seen);
    return rows.map(({ request }) => request);
  }

  /** How many pending requests are addressed to the person about what they may no longer see. */
  private async unseenPending(user: AuthenticatedUser): Promise<number> {
    const addressedKinds = [...this.options.handlers.values()]
      .filter((handler) => handler.addresseeMaySee !== undefined)
      .map((handler) => handler.kind);
    const requests = await this.options.store.listApprovalRequests({
      clientInstanceId: this.options.clientInstanceId,
      kinds: [],
      reader: { userId: user.id, addressedKinds },
      status: "pending"
    });
    const seen = await Promise.all(requests.map((request) => this.addresseeSees(user, request)));
    return seen.filter((sees) => !sees).length;
  }

  /** Whether any request, in any status, is addressed to the caller. */
  private async hasAddressedRequests(user: AuthenticatedUser): Promise<boolean> {
    const count = await this.options.store.countApprovalRequests({
      clientInstanceId: this.options.clientInstanceId,
      kinds: [],
      reader: this.reader(user)
    });
    return count > 0;
  }

  /** Who reads a list: requests addressed to somebody are listed to that person alone. */
  /** One lookup of names for one read: a list looks each person up once. */
  private personLabels(): PersonLabelLookup | undefined {
    return this.options.users
      ? createPersonLabelLookup(this.options.users, this.options.clientInstanceId)
      : undefined;
  }

  private reader(user: AuthenticatedUser): { userId: string; addressedKinds: string[] } {
    return { userId: user.id, addressedKinds: this.registeredKinds() };
  }

  private async view(
    user: AuthenticatedUser,
    viewer: ApprovalPreviewViewer,
    context: CallContext,
    request: ApprovalRequest,
    labelOf = this.personLabels()
  ): Promise<ApprovalRequestView> {
    const { access } = viewer;
    const handler = this.handler(request.kind);
    const canDecideWithToken = hasAuthScope(user, APPROVAL_DECIDE_AUTH_SCOPE);
    const decides = decidesRequest(handler, request, user, access);
    const preview = await handler.preview(handler.validate(request.payload), {
      ...this.handlerContext(request, context),
      viewer,
      ...(request.decision ? { decidedAt: request.decision.decidedAt } : {})
    });
    if (
      request.status === "pending" &&
      request.requestedBy.id === user.id &&
      !viewer.inList &&
      request.addresseeUserId === undefined
    ) {
      let cached = this.approverNames.get(request.id);
      if (!cached || cached.updatedAt !== request.updatedAt) {
        if (this.approverNames.size >= APPROVER_CACHE_ENTRIES_MAX) {
          const oldest = this.approverNames.keys().next().value;
          if (oldest !== undefined) this.approverNames.delete(oldest);
        }
        cached = {
          updatedAt: request.updatedAt,
          names: this.options.approverNames?.(user, handler, request) ?? Promise.resolve([])
        };
        this.approverNames.set(request.id, cached);
      }
      try {
        preview.approverNames = await cached.names;
      } catch (error) {
        if (this.approverNames.get(request.id) === cached) this.approverNames.delete(request.id);
        throw error;
      }
    }
    // Lists need only the summary. An opened comparison withheld by the kind must not leak
    // its proposed content through the executable input or the technical field preview.
    const withholdInput =
      viewer.inList ||
      (request.payload.operation === HELD_ASSET_OPERATION &&
        (!isJsonObject(preview.asset) || preview.asset.beforeWithheld === true));
    if (withholdInput && "inputs" in preview) {
      preview.inputs = [];
      preview.inputFieldCount = 0;
    }
    const { asset: _asset, input, ...payload } = request.payload;
    return {
      ...(labelOf ? await namedNow(request, labelOf) : request),
      payload: {
        ...payload,
        ...(!withholdInput && input !== undefined ? { input } : {}),
        ...(preview.asset ? { asset: preview.asset } : {})
      },
      preview,
      // A flag is true only if the route would also accept the caller's token scopes.
      canRevert:
        request.status === "approved" && Boolean(handler.revert) && canDecideWithToken && decides,
      canDecide: request.status === "pending" && canDecideWithToken && decides,
      canWithdraw:
        request.status === "pending" &&
        request.addresseeUserId === undefined &&
        request.requestedBy.id === user.id &&
        !handler.hiddenFromRequester &&
        (hasAuthScope(user, APPROVAL_WITHDRAW_AUTH_SCOPE) ||
          (callerPresence(user) === "personal_key" &&
            hasAuthScope(user, apiOperations["approval_requests.withdraw"].personalKeyScope)))
    };
  }

  /**
   * What the caller reviews: the kinds whose right they hold on the instance, and of a kind
   * whose right is held on assets, the requests about the assets they hold it on.
   */
  private async reviewable(
    user: AuthenticatedUser,
    access: ActorAccess
  ): Promise<{ kinds: string[]; subjectKinds: ApprovalSubjectKind[] }> {
    this.assertClientInstance(user);
    const kinds: string[] = [];
    const subjectKinds: ApprovalSubjectKind[] = [];
    for (const handler of this.options.handlers.values()) {
      // A kind whose requests name their right themselves: no right on the instance covers them.
      if (handler.mayDecide) {
        const subjects = (await handler.reviewableSubjects?.(access)) ?? [];
        if (subjects.length > 0) subjectKinds.push({ kind: handler.kind, subjects });
        continue;
      }
      const permission = handler.requiredPermission;
      const onInstance = access.authorize(permission).allowed;
      if (!handler.resourceOf || !handler.reviewableSubjects) {
        if (onInstance) {
          kinds.push(handler.kind);
          continue;
        }
        // Without the right on the instance, the requests a narrower right decides: those
        // about a Connection the reader holds `connection.approve` on.
        const subjects = (await handler.alsoDecidedSubjects?.(access)) ?? [];
        if (subjects.length > 0) subjectKinds.push({ kind: handler.kind, subjects });
        continue;
      }
      // The right on the instance covers every asset only where no deny lies on one: a list
      // and its counts read what a read of each request would, denies included.
      if (onInstance && access.denials(permission).length === 0) {
        kinds.push(handler.kind);
        continue;
      }
      if (!onInstance && !access.holdsGrantAt(permission, NARROWER_SCOPES)) continue;
      const subjects = await handler.reviewableSubjects(access);
      if (subjects.length > 0) subjectKinds.push({ kind: handler.kind, subjects });
    }
    return { kinds, subjectKinds };
  }

  /** Every kind with a handler. A request of a kind without one cannot be shown or counted. */
  private registeredKinds(): string[] {
    return [...this.options.handlers.keys()];
  }

  /** The kinds a requester reads among their own requests. */
  private requesterKinds(): string[] {
    return [...this.options.handlers.values()]
      .filter((handler) => !handler.hiddenFromRequester)
      .map((handler) => handler.kind);
  }

  private handler(kind: string): ApprovalRequestHandler {
    const handler = this.options.handlers.get(kind);
    if (!handler) throw new AppError("NOT_FOUND", "Approval request kind was not found");
    return handler;
  }

  private handlerContext(
    request: ApprovalRequest,
    context: CallContext,
    /** The stores of the transaction that decides the request. */
    transaction?: ApprovalTransactionStores
  ): ApprovalRequestContext {
    return {
      ...(transaction ? { transaction } : {}),
      clientInstanceId: this.options.clientInstanceId,
      requestId: request.id,
      correlationId: context.correlationId,
      origin: request.origin,
      status: request.status,
      summary: request.summary
    };
  }

  private assertClientInstance(user: AuthenticatedUser): void {
    if (user.clientInstanceId !== this.options.clientInstanceId) {
      throw new AppError("FORBIDDEN", "User belongs to another client instance");
    }
  }

  private async record(
    user: AuthenticatedUser,
    context: CallContext,
    type: AuditEventName,
    request: ApprovalRequest
  ): Promise<void> {
    const audit = this.options.auditRecorder.bind({
      actor: user,
      correlationId: context.correlationId
    });
    await audit.record(type, {
      payload: {
        requestId: request.id,
        kind: request.kind,
        status: request.status,
        ...(type === "approval_request.created" && request.checks.length > 0
          ? { checks: request.checks.map((check) => ({ id: check.id, status: check.status })) }
          : {})
      }
    });
  }
}

/** The scopes of a grant narrower than the instance. */
const NARROWER_SCOPES = GRANT_SCOPE_KINDS.filter((scope) => scope !== "instance");

/**
 * Whether `decider` decides one request, whatever its status and their token's scopes: the
 * person it is addressed to, and by the right of nobody; else who holds its deciding right and
 * every further right it asks.
 */
export function decidesRequest(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest,
  decider: { id: string },
  access: ActorAccess
): boolean {
  return request.addresseeUserId !== undefined
    ? request.addresseeUserId === decider.id
    : holdsDecidingRight(handler, request, decider, access) &&
        decidesFurther(handler, request, access);
}

/**
 * The further rights one request asks of who decides it (a joint publish: each member kind's
 * `approve` right). A payload the kind cannot read throws, as its preview does: it is never
 * decided on its own right alone.
 */
function furtherPermissionsOf(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest
): readonly ApprovalFurtherRight[] {
  return handler.furtherPermissions?.(handler.validate(request.payload)) ?? [];
}

/**
 * Whether `access` holds the right that decides one request: the kind's right where the
 * request names it, or the narrower right the kind names for this request. A payload the kind
 * cannot read names no narrower right.
 */
function holdsDecidingRight(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest,
  decider: { id: string },
  access: ActorAccess
): boolean {
  if (handler.mayDecide) return mayDecideRequest(handler, request, access);
  if (access.authorize(handler.requiredPermission, resourceOfRequest(handler, request)).allowed)
    return true;
  const also = alsoDecidedByOf(handler, request);
  if (also !== undefined && access.authorize(also.permission, also.resource).allowed) return true;
  const own =
    request.requestedBy.id === decider.id ? requesterDecidesWithOf(handler, request) : undefined;
  return own !== undefined && access.authorize(own.permission, own.resource).allowed;
}

/** The right with which the request's requester decides it, where the kind names one. */
function requesterDecidesWithOf(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest
): ApprovalFurtherRight | undefined {
  if (!handler.requesterDecidesWith) return undefined;
  try {
    return handler.requesterDecidesWith(handler.validate(request.payload));
  } catch {
    return undefined;
  }
}

/** Refuses as the kind's right refuses, unless `holdsDecidingRight`. */
function requireDecidingRight(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest,
  decider: { id: string },
  access: ActorAccess
): void {
  if (holdsDecidingRight(handler, request, decider, access)) return;
  if (handler.mayDecide)
    throw new AppError("FORBIDDEN", "This request is decided by whoever holds the right it names");
  access.require(handler.requiredPermission, resourceOfRequest(handler, request));
}

/** Whether a kind that names a request's right itself lets this holder decide it. */
export function mayDecideRequest(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest,
  access: ActorAccess
): boolean {
  try {
    return handler.mayDecide?.(handler.validate(request.payload), access) ?? false;
  } catch {
    // A payload the kind cannot read names no right, so nobody decides it.
    return false;
  }
}

/** The narrower right that decides one request in place of the kind's, where it names one. */
export function alsoDecidedByOf(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest
): ApprovalFurtherRight | undefined {
  if (!handler.alsoDecidedBy) return undefined;
  try {
    return handler.alsoDecidedBy(handler.validate(request.payload));
  } catch {
    return undefined;
  }
}

/** Whether `access` holds every further right; a request whose rights cannot be told, never. */
function decidesFurther(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest,
  access: ActorAccess
): boolean {
  try {
    return furtherPermissionsOf(handler, request).every(
      (right) => furtherRightDecision(handler.requiredPermission, right, access).allowed
    );
  } catch {
    return false;
  }
}

/** Throws FORBIDDEN where `furtherRightDecision` refuses, as `ActorAccess.require` does. */
function requireFurtherRight(
  decidingPermission: string,
  right: ApprovalFurtherRight,
  access: ActorAccess
): void {
  const decision = furtherRightDecision(decidingPermission, right, access);
  if (!decision.allowed)
    throw operationDenialError({
      kind: "forbidden",
      action: right.permission,
      reason: decision.reason
    });
}

/**
 * The asset a request's right is asked on, where its kind names one. A payload the kind cannot
 * read names none, and the right is asked of the instance.
 */
export function resourceOfRequest(
  handler: ApprovalRequestHandler,
  request: ApprovalRequest
): AccessResource | undefined {
  if (!handler.resourceOf) return undefined;
  try {
    return handler.resourceOf(handler.validate(request.payload));
  } catch {
    return undefined;
  }
}

/**
 * The request with the names of its people as they are now: a deleted account's is empty,
 * which the interface shows as "Deleted account".
 */
async function namedNow(
  request: ApprovalRequest,
  labelOf: PersonLabelLookup
): Promise<ApprovalRequest> {
  const { requestedBy, decision, reversion } = request;
  return {
    ...request,
    requestedBy: {
      ...requestedBy,
      displayLabel: await labelOf(requestedBy.id, requestedBy.displayLabel)
    },
    ...(decision
      ? {
          decision: {
            ...decision,
            decidedByLabel: await labelOf(decision.decidedBy, decision.decidedByLabel)
          }
        }
      : {}),
    ...(reversion
      ? {
          reversion: {
            ...reversion,
            revertedByLabel: await labelOf(reversion.revertedBy, reversion.revertedByLabel)
          }
        }
      : {})
  };
}
