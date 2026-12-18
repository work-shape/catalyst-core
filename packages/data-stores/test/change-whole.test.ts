import { expect, it, vi } from "vitest";
import {
  PostgresExecutorError,
  type PostgresChangeInput,
  type PostgresExecutor
} from "@work-shape/catalyst-postgres-connector";
import { changeWhole, CommitOutcomeUnknown } from "../src/verbs";

const target: PostgresChangeInput = {
  location: {
    host: "db.invalid",
    port: 5432,
    database: "db",
    user: "writer",
    tls: "off",
    schemas: []
  },
  credentialHandle: "writer",
  timeoutMs: 1000
};

function failAfterWork(error: PostgresExecutorError) {
  const executor: Pick<PostgresExecutor, "change"> = {
    async change(_, work) {
      await work({ run: vi.fn(), script: vi.fn(), batches: vi.fn() });
      throw error;
    }
  };
  return changeWhole({ runtime: { server: { executor } } }, target, async () => ({}));
}

it("changeWhole reports a caught statement failure as rolled back", async () => {
  const failure = new PostgresExecutorError("unavailable", undefined, undefined, {
    changeRolledBack: true
  });
  await expect(failAfterWork(failure)).rejects.toBe(failure);
});

it("changeWhole keeps the outcome unknown when commit fails", async () => {
  const failure = new PostgresExecutorError("unavailable");
  await expect(failAfterWork(failure)).rejects.toBeInstanceOf(CommitOutcomeUnknown);
});

it("changeWhole keeps a cursor close failure as the cause of an unknown outcome", async () => {
  const failure = new PostgresExecutorError("failed", "34000");
  const result = failAfterWork(failure);
  await expect(result).rejects.toBeInstanceOf(CommitOutcomeUnknown);
  await expect(result).rejects.toHaveProperty("cause", failure);
});
