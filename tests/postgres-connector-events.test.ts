import { required, deferred } from "./support/assertions";
import { beforeAllWithPostgres as beforeAll } from "./support/postgres-hooks";
import { fileTestDatabaseUrl } from "./support/test-database";
import { createTestInstance } from "./support/test-instance";
import { describe, expect, it } from "vitest";
import postgres from "postgres";
import { asClientInstanceId, connectorEventWatchKey } from "@work-shape/catalyst-core";
let databaseUrl: string;
beforeAll(async () => {
  databaseUrl = await fileTestDatabaseUrl();
});
const clientInstanceId = asClientInstanceId("connector-events");
const now = "2026-12-01T00:00:00.000Z";
const definition = {
  connectionId: "source",
  event: "changed",
  filter: { folder: "inbox" },
  settle: { quietSeconds: 30, maxWaitHours: 24 },
  pollSeconds: 60
};
describe("connector event persistence", () => {
  it("shares canonical watches and preserves baselines across membership replacement, scopes reads and prunes only terminal payloads", async () => {
    const instance = await createTestInstance({ postgres: {} });
    const sql = postgres(databaseUrl, { max: 1 });
    const stores = instance.stores;
    try {
      for (const [id, kind] of [
        ["source", "connection"],
        ["first", "workflow"],
        ["second", "workflow"]
      ] as const) {
        await sql`insert into config_assets (id,client_instance_id,kind,name,status,active_revision_id,created_at,updated_at) values (${id},${clientInstanceId},${kind},${id},'active','revision',${now},${now})`;
      }
      const replace = (workflowId: string, watches = [definition]) =>
        stores.transaction((s) =>
          s.connectorEvents.replaceWorkflowWatches({ clientInstanceId, workflowId, watches, now })
        );
      const [watch] = await replace("first");
      expect(watch).toBeDefined();
      const id = required(watch).id;
      expect(required(watch).rowVersion).toBe(0);
      await expect(
        sql`update connector_event_watches set poll_seconds = 29 where id = ${id}`
      ).rejects.toMatchObject({ code: "23514" });
      await stores.transaction(async (s) => {
        await s.connectorEvents.updateWatch({
          clientInstanceId,
          id,
          patch: { cursor: "resume", lastPolledAt: "2026-12-01T02:00:00+02:00" }
        });
        await s.connectorEvents.putSubject({
          clientInstanceId,
          subject: {
            watchId: id,
            subjectId: "baseline",
            firstSeenAt: now,
            state: "baseline",
            payload: { keep: true }
          }
        });
        await s.connectorEvents.putSubject({
          clientInstanceId,
          subject: {
            watchId: id,
            subjectId: "done",
            firstSeenAt: now,
            state: "emitted",
            payload: { forget: true },
            terminalAt: now
          }
        });
      });
      await expect(
        stores.transaction(async (s) => {
          expect(
            await s.connectorEvents.markRefused({
              clientInstanceId,
              watchId: id,
              subjectId: "baseline",
              workflowId: "first"
            })
          ).toBe(true);
          throw new Error("notice failed");
        })
      ).rejects.toThrow("notice failed");
      await stores.transaction(async (s) => {
        expect(
          await s.connectorEvents.markRefused({
            clientInstanceId,
            watchId: id,
            subjectId: "baseline",
            workflowId: "first"
          })
        ).toBe(true);
        expect(
          await s.connectorEvents.markRefused({
            clientInstanceId,
            watchId: id,
            subjectId: "baseline",
            workflowId: "first"
          })
        ).toBe(false);
        expect(
          await s.connectorEvents.markRefused({
            clientInstanceId: asClientInstanceId("foreign"),
            watchId: id,
            subjectId: "baseline",
            workflowId: "second"
          })
        ).toBe(false);
      });
      expect(required((await replace("second"))[0]).rowVersion).toBe(1);
      await stores.transaction(async (s) => {
        const baseline = required(
          (
            await s.connectorEvents.listSubjects({
              clientInstanceId,
              watchId: id,
              subjectIds: ["baseline"]
            })
          )[0]
        );
        await s.connectorEvents.putSubject({
          clientInstanceId,
          subject: { ...baseline, refusedWorkflowIds: [] }
        });
      });
      expect(
        required(
          (
            await stores.connectorEvents.listSubjects({
              clientInstanceId,
              watchId: id,
              subjectIds: ["baseline"]
            })
          )[0]
        ).refusedWorkflowIds
      ).toEqual(["first"]);
      expect(required((await replace("second"))[0]).id).toBe(id);
      expect(
        required((await stores.connectorEvents.listWatches({ clientInstanceId }))[0]).lastPolledAt
      ).toBe(now);
      await expect(
        sql`update connector_event_subjects set state = 'invalid' where watch_id = ${id}`
      ).rejects.toMatchObject({ code: "23514" });
      expect(
        required((await replace("second", [{ ...definition, pollSeconds: 120 }]))[0]).pollSeconds
      ).toBe(120);
      expect(
        required((await stores.connectorEvents.listWatches({ clientInstanceId }))[0]).rowVersion
      ).toBe(2);
      await stores.transaction((s) =>
        s.connectorEvents.updateWatch({ clientInstanceId, id, patch: {} })
      );
      expect(
        required((await stores.connectorEvents.listWatches({ clientInstanceId }))[0]).rowVersion
      ).toBe(2);
      await replace("first", []);
      expect(await stores.connectorEvents.workflowIds({ clientInstanceId, watchId: id })).toEqual([
        "second"
      ]);
      expect(
        required((await stores.connectorEvents.listWatches({ clientInstanceId }))[0]).cursor
      ).toBe("resume");
      expect(
        await stores.connectorEvents.listSubjects({
          clientInstanceId: asClientInstanceId("foreign"),
          watchId: id
        })
      ).toEqual([]);
      await expect(
        stores.connectorEvents.updateWatch({ clientInstanceId, id, patch: { cursor: "bad" } })
      ).rejects.toThrow("transaction");
      await expect(
        stores.transaction(async (s) => {
          await s.connectorEvents.updateWatch({
            clientInstanceId,
            id,
            patch: { cursor: "rollback" }
          });
          throw new Error("rollback");
        })
      ).rejects.toThrow("rollback");
      expect(
        required((await stores.connectorEvents.listWatches({ clientInstanceId }))[0]).cursor
      ).toBe("resume");
      await stores.transaction((s) =>
        s.connectorEvents.prunePayloads({ clientInstanceId, before: "2026-12-02T00:00:00.000Z" })
      );
      expect(
        (
          await stores.connectorEvents.listSubjects({
            clientInstanceId,
            watchId: id,
            subjectIds: ["baseline"]
          })
        ).map((s) => s.subjectId)
      ).toEqual(["baseline"]);
      expect(
        (
          await stores.connectorEvents.listSubjects({
            clientInstanceId,
            watchId: id,
            states: ["emitted"]
          })
        ).map((s) => s.subjectId)
      ).toEqual(["done"]);
      expect(
        await stores.connectorEvents.listSubjects({
          clientInstanceId,
          watchId: id,
          subjectIds: ["baseline"],
          states: ["emitted"]
        })
      ).toEqual([]);
      expect(
        await stores.connectorEvents.listSubjects({ clientInstanceId, watchId: id, subjectIds: [] })
      ).toEqual([]);
      expect(
        await stores.connectorEvents.listSubjects({ clientInstanceId, watchId: id, states: [] })
      ).toEqual([]);
      expect(
        await stores.connectorEvents.listSubjects({
          clientInstanceId: asClientInstanceId("foreign"),
          watchId: id,
          states: ["emitted"]
        })
      ).toEqual([]);
      const subjects = await stores.connectorEvents.listSubjects({ clientInstanceId, watchId: id });
      expect(required(subjects.find((s) => s.subjectId === "baseline")).payload).toEqual({
        keep: true
      });
      expect(subjects.find((s) => s.subjectId === "done")).toMatchObject({
        state: "emitted",
        terminalAt: now
      });
      expect(required(subjects.find((s) => s.subjectId === "done")).payload).toBeUndefined();
      const holding = deferred<void>();
      const acquired = deferred<void>();
      const order: string[] = [];
      const firstPoll = stores.transaction(async (s) => {
        expect(await s.connectorEvents.lockWatch({ clientInstanceId, id })).toBeDefined();
        acquired.resolve();
        await holding.promise;
        order.push("first completed");
      });
      await acquired.promise;
      const secondPoll = stores.transaction(async (s) => {
        expect(await s.connectorEvents.lockWatch({ clientInstanceId, id })).toBeDefined();
        order.push("second acquired");
      });
      holding.resolve();
      await Promise.all([firstPoll, secondPoll]);
      expect(order).toEqual(["first completed", "second acquired"]);
      await replace("second", []);
      expect(await stores.connectorEvents.listWatches({ clientInstanceId })).toEqual([]);
      expect(await sql`select * from connector_event_subjects`).toHaveLength(0);
    } finally {
      await sql.end();
      await instance.close();
    }
  });
  it("canonicalizes nested filter keys without including poll cadence", () => {
    expect(
      connectorEventWatchKey(
        "source",
        "changed",
        { z: 1, a: { b: 2, a: 3 } },
        { quietSeconds: 30, maxWaitHours: 24 }
      )
    ).toBe(
      connectorEventWatchKey(
        "source",
        "changed",
        { a: { a: 3, b: 2 }, z: 1 },
        { quietSeconds: 30, maxWaitHours: 24 }
      )
    );
  });
});
