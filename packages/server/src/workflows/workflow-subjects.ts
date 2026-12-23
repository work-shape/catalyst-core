import {
  DATA_STORE_ACTIONS,
  DATA_STORE_ASSET_KIND,
  asCollaborationWorkspaceId,
  asUserId,
  authenticatedUserFromRecord,
  scopedTablesSchema,
  type AuthenticatedUser,
  type Authorizer,
  type PlatformStores,
  type WorkflowResolvedSubject,
  type WorkflowSubjectReader
} from "@work-shape/catalyst-core";
import { z } from "zod";
import { recordReader } from "../conversations/record-reader";
import type { ChatServerOptions } from "../types";

// Who may see what an `approval` or a `notify` step is about, where an earlier step names the
// person. Each person is asked with their own rights as they are now, through the reads they
// would make themselves: a record by its module's resolver, a Data Store by the right to read
// it and the scope values assigned to them. Whatever cannot be read answers nobody.

/** The `authSource` a person is read as here: no request carries it. */
const SUBJECT_AUTH_SOURCE = "workflow_subject";

export type WorkflowSubjectOptions = Pick<
  ChatServerOptions,
  "clientInstanceId" | "modules" | "recordResolvers" | "logger"
> & {
  authorizer: Authorizer;
  stores: Pick<PlatformStores, "users" | "access" | "workspaces" | "configAssets" | "dataStores">;
};

const scopedStoreSchema = z.object({ tables: scopedTablesSchema.optional() });

export function createWorkflowSubjects(options: WorkflowSubjectOptions): WorkflowSubjectReader {
  const { clientInstanceId, stores } = options;

  async function activePerson(id: string): Promise<AuthenticatedUser | undefined> {
    const user = await stores.users.getUser({ clientInstanceId, userId: asUserId(id) });
    return user?.status === "active" && user.clientInstanceId === clientInstanceId
      ? authenticatedUserFromRecord({
          user,
          identity: {
            authSource: SUBJECT_AUTH_SOURCE,
            externalUserId: user.identities[0]?.externalUserId ?? user.id
          }
        })
      : undefined;
  }

  /** The workspace a record lies in, as its module says; the Workflow's where it says none. */
  async function recordWorkspace(
    subject: Extract<WorkflowResolvedSubject, { module: string }>,
    own: string | undefined
  ) {
    const resolver = options.recordResolvers?.find(
      ({ module, type }) => module === subject.module && type === subject.type
    );
    if (!resolver) return undefined;
    if (!resolver.workspaceOf)
      return own === undefined ? undefined : asCollaborationWorkspaceId(own);
    try {
      return await resolver.workspaceOf(subject.id);
    } catch {
      // The module's own error may name the record; nobody sees it is all that is known here.
      options.logger.warn(
        { module: subject.module, recordType: subject.type },
        "A Workflow step could not read which workspace its record lies in"
      );
      return undefined;
    }
  }

  /** Whether a person may read the store, and every scoped table of it at the values named. */
  async function storeCheck(subject: Extract<WorkflowResolvedSubject, { dataStore: string }>) {
    const asset = await stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: DATA_STORE_ASSET_KIND,
      name: subject.dataStore
    });
    const definition = scopedStoreSchema.safeParse(asset?.publishedConfig);
    if (asset?.status !== "active" || !definition.success) return undefined;
    const store = await stores.dataStores.getDataStore({ clientInstanceId, id: asset.id });
    if (!store || store.status === "retired") return undefined;
    const workspaceId = asset.scope.kind === "workspace" ? asset.scope.workspaceId : undefined;
    const dimensions = new Set(
      Object.values(definition.data.tables ?? {}).flatMap(({ scope }) => Object.keys(scope))
    );
    return async (person: AuthenticatedUser): Promise<boolean> => {
      const access = await options.authorizer.forActor(person, {
        workspaceId: workspaceId ?? null
      });
      const { allowed } = access.authorize(DATA_STORE_ACTIONS.read, {
        kind: DATA_STORE_ASSET_KIND,
        name: asset.name,
        assetId: asset.id,
        ...(workspaceId === undefined ? {} : { workspaceId })
      });
      return (
        allowed &&
        [...dimensions].every((dimension) => {
          const held = access.scopeOf(dimension);
          const value = Object.hasOwn(subject.scope, dimension)
            ? subject.scope[dimension]
            : undefined;
          // A step that names no value is about all of them.
          return held === "all" || (value !== undefined && held.includes(value));
        })
      );
    };
  }

  return {
    async visibleTo({ subject, userIds, workspaceId }) {
      const mayRead =
        "module" in subject
          ? await recordWorkspace(subject, workspaceId).then(
              (place) =>
                place &&
                (async (person: AuthenticatedUser) =>
                  (await recordReader(
                    options,
                    person,
                    place
                  )({
                    module: subject.module,
                    type: subject.type,
                    id: subject.id
                  })) !== undefined)
            )
          : await storeCheck(subject);
      const seeing = new Set<string>();
      if (!mayRead) return seeing;
      for (const id of new Set(userIds)) {
        const person = await activePerson(id);
        if (person && (await mayRead(person))) seeing.add(id);
      }
      return seeing;
    }
  };
}
