import { describe, expect, it, vi } from "vitest";
import type { UpsertWorkspaceFileInput } from "@work-shape/catalyst-core";
import { WorkspaceCommandService } from "@work-shape/catalyst-tool-execution";
import { WEB_DOWNLOAD_TOOL_NAME } from "@work-shape/catalyst-web-access";
import { required } from "./support/assertions";
import { orderedStoreCalls } from "./support/postgres-concurrency-harness";
import { usePostgresSuite } from "./support/postgres-suite";
import { createWorkspaceHarness, encode } from "./support/workspace-tools-harness";

/** A store whose first free-name save finds that another worker committed its path just before. */
function withCompetingSave<
  Store extends {
    executionWorkspaces: { upsertWorkspaceFile(input: UpsertWorkspaceFileInput): Promise<unknown> };
  }
>(store: Store, compete: (input: UpsertWorkspaceFileInput) => Promise<void>): Store {
  let pending = true;
  const bound = (target: object, key: string | symbol) => {
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const workspaces = new Proxy(store.executionWorkspaces, {
    get(target, key) {
      if (key !== "upsertWorkspaceFile") return bound(target, key);
      return async (input: UpsertWorkspaceFileInput) => {
        if (pending && input.ifAbsent) {
          pending = false;
          await compete(input);
        }
        return target.upsertWorkspaceFile(input);
      };
    }
  });
  return new Proxy(store, {
    get: (target, key) => (key === "executionWorkspaces" ? workspaces : bound(target, key))
  });
}

describe("workspace saves across workers", () => {
  const db = usePostgresSuite("workspacesaves");

  it.each(["saveFile", WEB_DOWNLOAD_TOOL_NAME])(
    "keeps both files when %s chooses the same free name as another worker",
    async (operation) => {
      const url = "https://example.org/report.txt";
      const download = vi.fn(async () => ({
        finalUrl: url,
        mediaType: "text/plain",
        bytes: encode("second"),
        redirectCount: 0
      }));
      const { clientInstanceId, conversation, ownerUserId, objectStore, service, runTool } =
        await createWorkspaceHarness({
          serviceStore: () => db.secondStore,
          webDownload: { download }
        });
      const scope = { clientInstanceId, conversationId: conversation.id };
      await db.store.executionWorkspaces.ensureExecutionWorkspace({ ...scope, ownerUserId });
      const file = { ...scope, source: "download", name: "report.txt" };

      // Keep the first row uncommitted until the second worker has picked its path and
      // reached the write lock. Even a process-local queue cannot make that row visible.
      const [first, second] = await orderedStoreCalls(
        db.sql,
        { first: db.store, firstName: db.first, secondName: db.second },
        (store) =>
          new WorkspaceCommandService({ store, fileStore: objectStore }).saveFile({
            ...file,
            bytes: encode("first")
          }),
        async () => {
          if (operation === "saveFile")
            return service.saveFile({ ...file, bytes: encode("second") });
          const result = await runTool(WEB_DOWNLOAD_TOOL_NAME, { url });
          if (result.status !== "success") throw new Error(JSON.stringify(result));
          return result.output;
        }
      );
      expect(first).toMatchObject({ status: "fulfilled", value: { path: "inputs/report.txt" } });
      expect(second).toMatchObject({ status: "fulfilled", value: { path: "inputs/report-1.txt" } });
      const read = async (path: string) =>
        required(await service.openFile({ ...scope, path })).read();
      expect(await read("inputs/report.txt")).toEqual(encode("first"));
      expect(await read("inputs/report-1.txt")).toEqual(encode("second"));
      expect(objectStore.size).toBe(2);
      expect(download).toHaveBeenCalledTimes(operation === "saveFile" ? 0 : 1);
    }
  );

  it.each(["saveFile", WEB_DOWNLOAD_TOOL_NAME])(
    "takes the next free name when another worker commits the same path first in %s",
    async (operation) => {
      const url = "https://example.org/report.txt";
      const download = vi.fn(async () => ({
        finalUrl: url,
        mediaType: "text/plain",
        bytes: encode("mine"),
        redirectCount: 0
      }));
      const competitors: string[] = [];
      const { clientInstanceId, conversation, ownerUserId, objectStore, service, runTool } =
        await createWorkspaceHarness({
          serviceStore: () =>
            withCompetingSave(db.secondStore, async (input) => {
              competitors.push(input.path);
              await db.store.executionWorkspaces.upsertWorkspaceFile({
                ...input,
                ifAbsent: undefined,
                objectKey: "workspace/competitor"
              });
            }),
          webDownload: { download }
        });
      const scope = { clientInstanceId, conversationId: conversation.id };
      await db.store.executionWorkspaces.ensureExecutionWorkspace({ ...scope, ownerUserId });

      const saved =
        operation === "saveFile"
          ? await service.saveFile({
              ...scope,
              source: "download",
              name: "report.txt",
              bytes: encode("mine")
            })
          : await runTool(WEB_DOWNLOAD_TOOL_NAME, { url }).then((result) => {
              if (result.status !== "success") throw new Error(JSON.stringify(result));
              return result.output;
            });

      expect(competitors).toEqual(["inputs/report.txt"]);
      expect(saved).toMatchObject({ path: "inputs/report-1.txt" });
      const workspace = required(
        await db.store.executionWorkspaces.findExecutionWorkspaceOfActiveConversation(scope)
      );
      const files = await db.store.executionWorkspaces.listWorkspaceFiles({
        clientInstanceId,
        workspaceId: workspace.id
      });
      expect(files.find((file) => file.path === "inputs/report.txt")).toMatchObject({
        objectKey: "workspace/competitor"
      });
      expect(
        await required(await service.openFile({ ...scope, path: "inputs/report-1.txt" })).read()
      ).toEqual(encode("mine"));
      // The upload of the lost attempt is removed; only the saved file's bytes remain.
      expect(objectStore.size).toBe(1);
      expect(download).toHaveBeenCalledTimes(operation === "saveFile" ? 0 : 1);
    }
  );
});
