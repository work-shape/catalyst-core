import { compiledActionsOf } from "@work-shape/catalyst-app-build";
import { randomUUID } from "node:crypto";
import { APP_ASSET_KIND, appInterfacePath, type AppMode } from "@work-shape/catalyst-api-contract";
import {
  AppError,
  asCollaborationWorkspaceId,
  asConversationId,
  asUserId,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  isPageId,
  liveRevisionId,
  type ActorAccess,
  type AuthenticatedUser,
  type ConfigAssetFromPage,
  type ConfigAssetRecord,
  type OperationAuthorization,
  type OperationBeforeEvent,
  type Page
} from "@work-shape/catalyst-core";
import { accessResource, decide, readsAssetDraft, type AssetCall } from "../assets/asset-access";
import {
  APP_CONTENT_TOKEN_TTL_SECONDS,
  appContentPath,
  mintAppContentToken
} from "../pages/app-content";
import type { WorkflowAssetKind } from "../asset-kinds/shared";
import { requireAssetKindModuleOn } from "../assets/asset-write-rules";
import { AssetWorkflow } from "../assets/asset-service";
import { requireActive, resolveAssetTarget } from "../assets/asset-target";
import { ConversationWorkflow } from "../conversations/conversation-service";
import type { ChatServerOptions } from "../types";
import { APP_ACTIONS } from "./app-kind";
import { appOutsideHosts } from "./app-outside-hosts";
import { draftHostsOffer, withViewerAllowances } from "./draft-hosts";
import { appAddress, PageApps } from "./page-apps";

/** What `apps.create_from_page` is called with. */
export interface CreateAppFromPageInput {
  conversationId: string;
  pageId: string;
  /** The Page revision to copy. The newest where absent. */
  fileSetId?: string | undefined;
  name: string;
  title: string;
  workspaceId: string;
}

/** What `apps.update_from_page` is called with. */
export interface UpdateAppFromPageInput {
  app: string;
  conversationId: string;
  pageId: string;
  /** The Page revision to copy. The newest where absent. */
  fileSetId?: string | undefined;
  workspaceId: string;
  expectedRevision: number;
  link?: boolean | undefined;
}

/** How many Apps of one Page one read answers. The interface makes one per Page. */
const APPS_FROM_PAGE_BATCH = 50;

/**
 * What an App has beside the operations of every asset: it is made from a Page, its draft is
 * written from that Page again, and its revisions are opened by people. Every write goes
 * through the asset workflow, so an App made here is the same revision shape as one written
 * with `assets.put`.
 */
export class AppWorkflow {
  private readonly options: ChatServerOptions;
  private readonly assets: AssetWorkflow;
  private readonly conversations: ConversationWorkflow;
  private readonly pageApps: PageApps;

  constructor(options: ChatServerOptions) {
    this.options = options;
    this.assets = new AssetWorkflow(options);
    this.conversations = new ConversationWorkflow(options);
    this.pageApps = new PageApps(options);
  }

  /**
   * The write right on the workspace the App is to belong to, and the Page read by the caller.
   * The Page is asked here, before the guardrails read it: they never read one the caller
   * cannot.
   */
  async authorizeCreate(
    actor: AssetCall["actor"],
    access: ActorAccess,
    input: CreateAppFromPageInput
  ): Promise<OperationAuthorization> {
    const decision = decide(access, APP_ACTIONS.write, {
      kind: APP_ASSET_KIND,
      name: input.name,
      workspaceId: input.workspaceId
    });
    if (decision.allowed) await this.requirePersonsPage(actor, input);
    return decision;
  }

  /**
   * The write right on the App, as a write of its draft with `assets.put` asks it, and the Page
   * read by the caller, as for a new App.
   */
  async authorizeUpdate(
    actor: AssetCall["actor"],
    access: ActorAccess,
    input: UpdateAppFromPageInput
  ): Promise<OperationAuthorization> {
    const decision = await this.assets.authorizeWrite(
      access,
      appAddress(input.app, input.workspaceId)
    );
    if (decision.allowed) await this.requirePersonsPage(actor, input);
    return decision;
  }

  /**
   * `asset.before_write` of the App a Page is saved as or written into. Asked after
   * `authorize`, so the caller reads the Page.
   */
  writeEventFromPage(input: {
    app: string;
    title?: string;
    conversationId: string;
    pageId: string;
    fileSetId?: string | undefined;
    workspaceId: string;
  }): OperationBeforeEvent {
    return this.pageApps.writeEvent({
      ...input,
      page: () =>
        isPageId(input.pageId)
          ? this.options.stores.pages.getPage({
              clientInstanceId: this.options.clientInstanceId,
              conversationId: asConversationId(input.conversationId),
              pageId: input.pageId
            })
          : Promise.resolve(undefined)
    });
  }

  /**
   * Saves a revision of a Page as an App with a draft: the one its guardrails read, the one the
   * call names, or the newest. The files are copied: the conversation of the Page may expire
   * while the App stays. The App remembers the Page.
   */
  async createFromPage(
    call: AssetCall,
    input: CreateAppFromPageInput,
    checked?: readonly OperationBeforeEvent[]
  ) {
    const page = await this.requirePersonsPage(call.actor, input);
    return this.pageApps.create(call, page, input, checked);
  }

  /** The write right on the App, as a write of its draft asks it: renaming is editing. */
  authorizeRename(
    access: ActorAccess,
    input: { app: string; workspaceId: string }
  ): Promise<OperationAuthorization> {
    return this.assets.authorizeWrite(access, appAddress(input.app, input.workspaceId));
  }

  /**
   * A person gives an App the name people read. It stands over the title of every revision,
   * draft and published alike, at once and without a publish, and no later write of a revision
   * changes it, an agent's included. The id stays. The event names the App, not the name.
   */
  async rename(call: AssetCall, input: { app: string; workspaceId: string; title: string }) {
    const target = await resolveAssetTarget(
      this.options,
      this.kind(),
      appAddress(input.app, input.workspaceId)
    );
    const asset = requireActive(target);
    call.access.require(APP_ACTIONS.write, target.resource);
    const title = input.title.trim();
    await this.options.configAssets.store.setConfigAssetPersonTitle({
      clientInstanceId: this.options.clientInstanceId,
      kind: APP_ASSET_KIND,
      name: asset.name,
      assetId: asset.id,
      title,
      updatedAt: new Date().toISOString()
    });
    await call.audit.record("app.renamed", {
      payload: {
        kind: APP_ASSET_KIND,
        name: asset.name,
        assetId: asset.id,
        workspaceId: input.workspaceId
      }
    });
    return { name: asset.name, title };
  }

  /**
   * Writes a revision of a Page, chosen as for a new App, as a new draft revision of the App
   * that is updated from it, and with `link` of an App that was not. Nothing is published: the
   * App's users are served what they were served before. The App keeps the name people read.
   */
  async updateFromPage(
    call: AssetCall,
    input: UpdateAppFromPageInput,
    checked?: readonly OperationBeforeEvent[]
  ) {
    const page = await this.requirePersonsPage(call.actor, input);
    // A folder `app.edit` loaded from this App is its working copy: saving it needs no link.
    const checkedOut = (await this.checkedOutApp(page))?.asset.name === input.app;
    return this.pageApps.update(
      call,
      page,
      { ...input, link: input.link === true || checkedOut },
      checked
    );
  }

  /**
   * The App of a Page, for one caller who reads the Page: among the Apps that are updated from
   * it and that the caller may write, the one the caller wrote from it last, and without one
   * the earliest. The preview separately names a readable App, without offering its draft.
   * With `app`, also what putting the Page into that App would meet.
   */
  async fromPage(
    caller: { user: AuthenticatedUser; access: ActorAccess },
    input: { conversationId: string; pageId: string; app?: string }
  ) {
    const page = await this.requirePage(caller.user, input);
    const kind = this.kind();
    const viewerId = getSubjectUserId(caller.user);
    // Scan every batch: a readable or writable App may follow Apps hidden from this caller.
    const readable: ConfigAssetFromPage[] = [];
    const writable: ConfigAssetFromPage[] = [];
    let linked = false;
    for (let offset = 0; ; offset += APPS_FROM_PAGE_BATCH) {
      const part = await this.options.configAssets.store.listConfigAssetsFromPage({
        clientInstanceId: this.options.clientInstanceId,
        kind: kind.kind,
        pageId: page.id,
        limit: APPS_FROM_PAGE_BATCH,
        offset
      });
      linked ||= part.length > 0;
      const visible = part.filter(
        ({ asset }) => this.previewTitle(caller.access, asset) !== undefined
      );
      readable.push(...visible);
      writable.push(...visible.filter(({ asset }) => this.mayWrite(caller.access, asset)));
      if (part.length < APPS_FROM_PAGE_BATCH) {
        break;
      }
    }
    // A folder `app.edit` loaded is its App's from the load on, before any save names the Page.
    const checkedOut = await this.checkedOutApp(page);
    const checkout =
      checkedOut && this.previewTitle(caller.access, checkedOut.asset) !== undefined
        ? { asset: checkedOut.asset, savedBy: undefined }
        : undefined;
    const found =
      (checkout && this.mayWrite(caller.access, checkout.asset) ? checkout : undefined) ??
      writable.find(({ savedBy }) => savedBy?.subjectUserId === viewerId) ??
      writable.at(0);
    const asset = found?.asset;
    const origin = asset?.revisionOrigin;
    // The draft is what the preview was loaded from, or was last saved from it.
    const draftFromPage =
      (origin?.kind === "page" && origin.pageId === page.id) ||
      (asset !== undefined &&
        checkedOut?.asset.id === asset.id &&
        checkedOut.checkout.baseRevision === asset.revision &&
        checkedOut.checkout.baseCommit === asset.commit);
    const previewApp =
      found ??
      checkout ??
      readable.find(({ savedBy }) => savedBy?.subjectUserId === viewerId) ??
      readable.at(0);
    const previewTitle = previewApp && this.previewTitle(caller.access, previewApp.asset);
    return {
      preview:
        previewTitle !== undefined
          ? { kind: "app" as const, title: previewTitle }
          : { kind: linked ? ("neutral" as const) : ("unsaved" as const) },
      app:
        asset && asset.scope.kind === "workspace"
          ? {
              name: asset.name,
              title: titleOf(asset),
              workspaceId: asset.scope.workspaceId,
              draftRevision: asset.revision,
              draftFromPage,
              draftIsPreview:
                origin?.kind === "page" &&
                origin.pageId === page.id &&
                origin.fileSetNumber === (await this.newestPageRevision(page))
            }
          : null,
      ...(input.app === undefined
        ? {}
        : { candidate: await this.candidate(caller.access, page, input.app) })
    };
  }

  /**
   * The App a Page is the working copy of: the folder `apps/<name>` that `app.edit` loaded into
   * the Page's conversation, while its checkout still names that App.
   */
  private async checkedOutApp(page: Page) {
    const name = /^apps\/([^/]+)$/u.exec(page.name)?.[1];
    if (name === undefined) return undefined;
    const store = this.options.configAssets.store;
    const checkout = await store.getAssetCheckout({
      clientInstanceId: this.options.clientInstanceId,
      conversationId: page.conversationId,
      folder: page.name
    });
    if (!checkout) return undefined;
    const asset = await store.getConfigAsset({
      clientInstanceId: this.options.clientInstanceId,
      kind: APP_ASSET_KIND,
      name
    });
    return asset && asset.id === checkout.assetId && asset.status === "active"
      ? { asset, checkout }
      : undefined;
  }

  /** The number of the Page's newest revision: the one its preview shows. */
  private async newestPageRevision(page: Page): Promise<number | undefined> {
    const [newest] = await this.options.stores.pages.listPageFileSets({
      clientInstanceId: this.options.clientInstanceId,
      pageId: page.id
    });
    return newest?.number;
  }

  /** A preview names the same revision the App's record lets this caller read. */
  private previewTitle(access: ActorAccess, asset: ConfigAssetRecord): string | undefined {
    const kind = this.kind();
    const resource = accessResource(
      kind.kind,
      asset.name,
      asset.scope,
      asset.id,
      asset.appAvailability
    );
    if (readsAssetDraft(kind, access, resource)) return titleOf(asset);
    if (
      asset.publishedConfig !== undefined &&
      liveRevisionId(asset, kind) !== undefined &&
      access.authorize(kind.actions.read, resource).allowed
    ) {
      return titleOf({ ...asset, config: asset.publishedConfig });
    }
    return undefined;
  }

  /** An App by its id, for a caller who may write it, with the Page it is updated from. */
  private async candidate(access: ActorAccess, page: Page, name: string) {
    const asset = await this.options.configAssets.store.getConfigAsset({
      clientInstanceId: this.options.clientInstanceId,
      kind: APP_ASSET_KIND,
      name
    });
    if (
      !asset ||
      asset.status !== "active" ||
      asset.scope.kind !== "workspace" ||
      !this.mayWrite(access, asset)
    ) {
      return null;
    }
    const current = await this.options.configAssets.store.getConfigAssetPageOrigin({
      clientInstanceId: this.options.clientInstanceId,
      assetId: asset.id
    });
    return {
      name: asset.name,
      title: titleOf(asset),
      workspaceId: asset.scope.workspaceId,
      draftRevision: asset.revision,
      page: !current
        ? ("none" as const)
        : current.pageId === page.id
          ? ("this" as const)
          : current.conversationId === page.conversationId
            ? ("other_page" as const)
            : ("other_conversation" as const)
    };
  }

  private mayWrite(access: ActorAccess, asset: ConfigAssetRecord): boolean {
    const kind = this.kind();
    return access.authorize(
      kind.actions.write,
      accessResource(kind.kind, asset.name, asset.scope, asset.id)
    ).allowed;
  }

  /** A Page the caller reads, for a write by a person. */
  private requirePersonsPage(
    actor: AssetCall["actor"],
    input: { conversationId: string; pageId: string }
  ): Promise<Page> {
    if (isAuthenticatedServicePrincipal(actor)) {
      throw new AppError("FORBIDDEN", "A Page is read by a person");
    }
    return this.requirePage(actor, input);
  }

  /** The Page of a conversation the caller may read. */
  private async requirePage(
    user: AuthenticatedUser,
    input: { conversationId: string; pageId: string }
  ): Promise<Page> {
    const conversation = await this.conversations.requireConversationAccess(
      asConversationId(input.conversationId),
      user
    );
    const page = isPageId(input.pageId)
      ? await this.options.stores.pages.getPage({
          clientInstanceId: this.options.clientInstanceId,
          conversationId: conversation.id,
          pageId: input.pageId
        })
      : undefined;
    if (!page) {
      throw pageNotFound();
    }
    return page;
  }

  /**
   * Where a frame loads the published or the draft revision of an App, for one caller. The
   * published revision is for the App's users, the draft for its writers alone. A caller
   * without the right is refused before anything says whether the App exists.
   */
  async preview(
    caller: { user: AuthenticatedUser; access: ActorAccess },
    input: { app: string; mode: AppMode }
  ) {
    const { token: _token, ...preview } = await this.mint(caller, input);
    return preview;
  }

  /**
   * The proof a call of the draft's frame carries, minted as `apps.preview` mints it for the
   * caller, for a try of the draft that opens no frame (DP-2). It asks `app.write`.
   */
  async draftProof(
    caller: { user: AuthenticatedUser; access: ActorAccess },
    app: string
  ): Promise<{ pageSessionId: string; fileSetId: string; token: string }> {
    const { pageSessionId, fileSetId, token } = await this.mint(caller, { app, mode: "draft" });
    return { pageSessionId, fileSetId, token };
  }

  private async mint(
    caller: { user: AuthenticatedUser; access: ActorAccess },
    input: { app: string; mode: AppMode }
  ) {
    const kind = this.kind();
    const asset = await this.options.configAssets.store.getConfigAsset({
      clientInstanceId: this.options.clientInstanceId,
      kind: kind.kind,
      name: input.app
    });
    const resource = accessResource(
      kind.kind,
      input.app,
      asset?.scope ?? { kind: "instance" },
      asset?.id,
      asset?.appAvailability
    );
    const writes = caller.access.authorize(APP_ACTIONS.write, resource).allowed;
    if (input.mode === "draft") {
      caller.access.require(APP_ACTIONS.write, resource);
    } else if (!writes || asset?.appAvailability?.audience === "self") {
      // Whoever writes an App sees what its users are served. Everyone else needs the use.
      caller.access.require(APP_ACTIONS.use, resource);
    }
    const shown = asset ? shownRevision(kind, asset, input.mode) : undefined;
    if (!asset || asset.status !== "active" || asset.scope.kind !== "workspace" || !shown) {
      throw new AppError(
        "NOT_FOUND",
        input.mode === "published" && asset?.status === "active"
          ? "The App is not published"
          : "App is not available",
        input.mode === "published" && asset?.status === "active"
          ? { reason: "not_published" }
          : undefined
      );
    }
    const fileSet = await this.options.stores.pages.getAssetFileSet({
      clientInstanceId: this.options.clientInstanceId,
      assetId: asset.id,
      fileSetId: shown.fileSetId
    });
    const contentKey = this.options.pages?.contentKey;
    if (!fileSet || !contentKey) {
      throw new AppError("NOT_FOUND", "App is not available");
    }
    // The viewer's own allowances of hosts for this draft count for the viewer alone, where
    // the admin's policy switched draft hosts on for this App.
    const policyTargets = [{ assetKind: asset.kind, workspaceId: asset.scope.workspaceId }];
    const outsideHosts = await withViewerAllowances(this.options, {
      owner: { kind: "app", id: asset.id },
      shownNumber: fileSet.number,
      viewerId: getSubjectUserId(caller.user),
      targets: policyTargets,
      base: await appOutsideHosts(this.options.stores.pages, {
        clientInstanceId: this.options.clientInstanceId,
        assetId: asset.id,
        view: input.mode,
        shown: fileSet,
        publishedFileSetId: asset.publishedFileSetId
      })
    });
    const draftHosts =
      input.mode === "draft"
        ? await draftHostsOffer(this.options, {
            caller: caller.user,
            mayWrite: writes,
            heldBack: outsideHosts.heldBack,
            manifest: fileSet.manifest,
            targets: policyTargets
          })
        : undefined;
    const expiresAt = Math.floor(Date.now() / 1000) + APP_CONTENT_TOKEN_TTL_SECONDS;
    const pageSessionId = randomUUID();
    const token = mintAppContentToken(contentKey, this.options.clientInstanceId, {
      fileSetId: fileSet.id,
      viewerId: getSubjectUserId(caller.user),
      pageSessionId,
      expiresAt,
      // Signed into the address: a call the frame makes is decided by the view that was asked
      // for, whichever revisions share this file set.
      mode: input.mode
    });
    // Consumption stays in a workspace the viewer can open. An instance audience does not
    // make the builder's personal workspace visible to its other members.
    let workspaceId = asCollaborationWorkspaceId(asset.scope.workspaceId);
    if (input.mode === "published" && asset.appAvailability?.audience === "instance") {
      const userId = asUserId(getSubjectUserId(caller.user));
      const member = await this.options.stores.workspaces.getMembership({
        clientInstanceId: this.options.clientInstanceId,
        collaborationWorkspaceId: workspaceId,
        userId
      });
      if (!member) {
        workspaceId = (
          await this.options.stores.workspaces.ensurePersonalWorkspace({
            clientInstanceId: this.options.clientInstanceId,
            userId
          })
        ).id;
      }
    }
    // Labels explain an empty scoped read without exposing assignments to the App bridge. Any
    // read of a store may meet a scoped table, which filters it without a binding of its own.
    const reads = compiledActionsOf(fileSet.manifest).some(
      (action) => action.kind === "sql" && action.effect === "reading"
    );
    const unassignedScopes = Object.entries(reads ? (this.options.config.scopes ?? {}) : {})
      .filter(([dimension]) => {
        const values = caller.access.scopeOf(dimension);
        return values !== "all" && values.length === 0;
      })
      .map(([, definition]) => definition.label);
    return {
      ...(unassignedScopes.length ? { unassignedScopes } : {}),
      token,
      url: appContentPath(fileSet.id, token),
      expiresAt: new Date(expiresAt * 1000).toISOString(),
      fileSetId: fileSet.id,
      number: fileSet.number,
      pageSessionId,
      revision: shown.revision,
      interfacePath: appInterfacePath({
        workspaceId,
        app: asset.name,
        mode: input.mode
      }),
      heldBackHosts: outsideHosts.heldBack,
      ...(draftHosts ? { draftHosts } : {})
    };
  }

  /** The kind `app`, where its module is on. */
  private kind(): WorkflowAssetKind {
    requireAssetKindModuleOn(this.options.modules, APP_ASSET_KIND);
    return this.options.configAssets.kinds.require(APP_ASSET_KIND);
  }
}

/** What people read as an App's name. */
function titleOf(asset: ConfigAssetRecord): string {
  const title = asset.config?.title;
  return typeof title === "string" ? title : asset.name;
}

const pageNotFound = () => new AppError("NOT_FOUND", "Page is not available");

/**
 * The revision a mode shows: the one `liveRevisionId` names for the App's users, the draft for
 * its writers. Nothing for `published` before the first publish.
 */
function shownRevision(
  kind: WorkflowAssetKind,
  asset: ConfigAssetRecord,
  mode: AppMode
): { revision: number; fileSetId: NonNullable<ConfigAssetRecord["fileSetId"]> } | undefined {
  if (mode === "draft") {
    return asset.fileSetId ? { revision: asset.revision, fileSetId: asset.fileSetId } : undefined;
  }
  const live = liveRevisionId(asset, kind);
  if (live === undefined || live !== asset.publishedRevisionId) {
    return undefined;
  }
  return asset.publishedRevision !== undefined && asset.publishedFileSetId
    ? { revision: asset.publishedRevision, fileSetId: asset.publishedFileSetId }
    : undefined;
}
