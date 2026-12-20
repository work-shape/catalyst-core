import { describe, expect, it, vi } from "vitest";
import { WorkspaceCommandService } from "@work-shape/catalyst-tool-execution";
import { WEB_DOWNLOAD_TOOL_NAME } from "@work-shape/catalyst-web-access";
import { required } from "./support/assertions";
import { orderedStoreCalls } from "./support/postgres-concurrency-harness";
import { usePostgresSuite } from "./support/postgres-suite";
import { createWorkspaceHarness, encode } from "./support/workspace-tools-harness";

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
});
