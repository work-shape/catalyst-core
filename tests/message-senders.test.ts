import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, inject, it } from "vitest";
import postgres, { type Sql } from "postgres";
import { z } from "zod";
import { asConversationId, chatReadByMany, createPlatformId } from "@work-shape/catalyst-core";
import {
  as,
  clientInstanceId,
  createChat,
  createFixture,
  share
} from "./support/chat-share-server";
import { PostgresFixtures } from "./support/postgres-fixtures";

// SPC-1: a person's message stores who sent it. In a chat more than one person reads, its
// readers see the sender's name and the agent reads one line naming the sender of each turn.

describe("SPC-1: who reads a chat", () => {
  const chat = { kind: "chat" as const, visibility: "private" as const, people: [] };
  const team = { kind: "shared" as const };
  const home = { kind: "personal" as const };

  it("counts a Shared Workspace's chat its members read and a chat that names people", () => {
    expect(chatReadByMany({ ...chat, visibility: "workspace" }, team)).toBe(true);
    expect(chatReadByMany({ ...chat, people: [{}] }, team)).toBe(true);
    expect(chatReadByMany(chat, team)).toBe(false);
    expect(chatReadByMany({ ...chat, visibility: "workspace" }, home)).toBe(false);
    expect(chatReadByMany({ ...chat, kind: "run_thread", visibility: "workspace" }, team)).toBe(
      false
    );
  });
});

describe("SPC-1: the sender of a person's message", () => {
  it("is stored when a person sends, and read only once more than one person reads the chat", async () => {
    const { app, ids, workspaceId } = await createFixture();
    const conversationId = await createChat(app, workspaceId, "Senders");
    const inputMessageId = createPlatformId<"MessageId">("msg");
    const runId = createPlatformId<"AgentRunId">("run");
    await app.stores.agentRuns.prepareConversationRunStart({
      clientInstanceId,
      conversationId: asConversationId(conversationId),
      ownerUserId: ids.creator,
      userMessage: { id: inputMessageId, text: "my turn" },
      run: {
        id: runId,
        clientInstanceId,
        conversationId: asConversationId(conversationId),
        ownerUserId: ids.creator,
        inputMessageId,
        agentName: "default",
        status: "queued",
        correlationId: "corr_senders"
      }
    });
    const completedAt = new Date().toISOString();
    await app.stores.agentRuns.updateAgentRunStatus({
      clientInstanceId,
      runId,
      status: "completed",
      updatedAt: completedAt,
      completedAt,
      lastSequence: 0
    });
    const sendersAs = async (actor: string) =>
      (await app.call("conversations.thread.get", { params: { conversationId } }, as(actor)))
        .json<{ messages: { text: string; author?: { userId: string; displayLabel: string } }[] }>()
        .messages.map((message) => [message.text, message.author ?? null]);

    // A private chat only its creator reads names nobody.
    await expect(sendersAs("creator")).resolves.toEqual([
      ["private content", null],
      ["my turn", null]
    ]);
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    // Once shared, the person's message names them; one no person sent stays without a name.
    const named = [
      ["private content", null],
      ["my turn", { userId: ids.creator, displayLabel: "creator" }]
    ];
    await expect(sendersAs("named")).resolves.toEqual(named);
    await expect(sendersAs("creator")).resolves.toEqual(named);
    await app.close();
  });
});

const fixtures = new PostgresFixtures(inject("postgresFixturePrefix"));
const migrationsDirectory = resolve("packages/postgres-store/migrations");
const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number(), tag: z.string() }))
});
// Found by its name, so its number may change when another migration lands first.
const AUTHOR_MIGRATION = "message_author";
const createdDatabases: string[] = [];

describe("SPC-1: the migration that stores the sender", () => {
  afterEach(async () => {
    while (createdDatabases.length > 0) {
      const url = createdDatabases.pop();
      if (url) await fixtures.drop(url);
    }
  });

  it("names the owner of the run that took each existing person message, and nobody else", async () => {
    const url = await fixtures.database(`history_${globalThis.crypto.randomUUID()}`, false);
    createdDatabases.push(url);
    const sql = postgres(url, { max: 1, onnotice() {} });
    try {
      const entries = journalSchema.parse(
        JSON.parse(await readFile(resolve(migrationsDirectory, "meta/_journal.json"), "utf8"))
      ).entries;
      const migration = entries.find((entry) => entry.tag.endsWith(`_${AUTHOR_MIGRATION}`));
      if (!migration) throw new Error(`No migration is named ${AUTHOR_MIGRATION}`);
      for (const entry of entries.filter((each) => each.idx < migration.idx))
        await applyMigration(sql, entry.tag);

      await seedConversation(sql, "conv_root");
      await seedConversation(sql, "conv_thread");
      const at = "2026-12-01T10:00:00.000Z";
      // A turn of two follow-ups: both written at the run's start, the last its input.
      await seedMessage(sql, "msg_follow", "conv_root", "user", at);
      await seedMessage(sql, "msg_input", "conv_root", "user", at);
      await seedMessage(sql, "msg_answer", "conv_root", "assistant", "2026-12-01T10:00:05.000Z");
      await seedMessage(sql, "msg_steer", "conv_root", "user", "2026-12-01T10:00:03.000Z", {
        steered: { runId: "run_root", followUpId: "fu_1", authorUserId: "user-jana" }
      });
      // Before any run: no run names its sender.
      await seedMessage(sql, "msg_lonely", "conv_root", "user", "2026-12-01T09:00:00.000Z");
      // A subagent's task in its thread.
      await seedMessage(sql, "msg_task", "conv_thread", "user", "2026-12-01T10:00:02.000Z");
      await seedRun(sql, { id: "run_root", conversation: "conv_root", input: "msg_input", at });
      await seedRun(sql, {
        id: "run_child",
        conversation: "conv_thread",
        input: "msg_task",
        at: "2026-12-01T10:00:02.000Z",
        parent: "run_root"
      });

      await applyMigration(sql, migration.tag);

      const rows = await sql<{ id: string; author_user_id: string | null }[]>`
        select id, author_user_id from messages order by id
      `;
      expect(Object.fromEntries(rows.map((row) => [row.id, row.author_user_id]))).toEqual({
        msg_answer: null,
        msg_follow: "user-jana",
        msg_input: "user-jana",
        msg_lonely: null,
        msg_steer: "user-jana",
        msg_task: null
      });
    } finally {
      await sql.end();
    }
  });
});

async function applyMigration(sql: Sql, tag: string): Promise<void> {
  const source = await readFile(resolve(migrationsDirectory, `${tag}.sql`), "utf8");
  // Statement by statement: an earlier migration builds an index outside a transaction.
  for (const statement of source.split("--> statement-breakpoint")) {
    if (statement.trim()) await sql.unsafe(statement);
  }
}

// A Workflow run's thread needs no workspace or person: what the migration reads is the same.
async function seedConversation(sql: Sql, id: string) {
  await sql`
    insert into conversations (
      id, client_instance_id, kind, workflow_run_id, visibility, title, status, created_at,
      updated_at, retained_until
    ) values (
      ${id}, 'one', 'run_thread', ${`wfr_${id}`}, 'private', ${id}, 'active', now(), now(),
      now() + interval '1 year'
    )
  `;
}

async function seedMessage(
  sql: Sql,
  id: string,
  conversationId: string,
  role: "user" | "assistant",
  createdAt: string,
  metadata: Record<string, unknown> = {}
) {
  await sql`
    insert into messages (id, client_instance_id, conversation_id, role, text, created_at, metadata)
    values (
      ${id}, 'one', ${conversationId}, ${role}, ${id}, ${createdAt}::timestamptz,
      ${sql.json(metadata as postgres.JSONValue)}
    )
  `;
}

async function seedRun(
  sql: Sql,
  run: { id: string; conversation: string; input: string; at: string; parent?: string }
) {
  await sql`
    insert into agent_runs (
      id, client_instance_id, conversation_id, owner_user_id, parent_run_id, root_run_id, depth,
      parent_operation_run_id, input_message_id, agent_name, status, started_at, updated_at,
      correlation_id
    ) values (
      ${run.id}, 'one', ${run.conversation}, 'user-jana', ${run.parent ?? null},
      ${run.parent ?? null}, ${run.parent ? 1 : 0}, ${run.parent ? "op_1" : null}, ${run.input},
      'default', 'completed', ${run.at}::timestamptz, ${run.at}::timestamptz, 'corr'
    )
  `;
}
