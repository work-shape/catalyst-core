import { describe, expect, it } from "vitest";
import { z } from "zod";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { agentListableToolNames } from "@work-shape/catalyst-client-assembly";
import {
  asCollaborationWorkspaceId,
  asConversationId,
  asUserId,
  createPlatformId
} from "@work-shape/catalyst-core";
import {
  MISSING,
  addMember,
  as,
  auditRows,
  clientInstanceId,
  createChat,
  createFixture,
  createRun,
  errorSchema,
  operationName,
  readingRoutes,
  reasonOf,
  required,
  share,
  workspaceOf
} from "./support/chat-share-server";
import type { TestInstance, TestStore } from "./support/test-instance";
import { withTestSql } from "./support/test-sql";

// CHAT-SHARE-1: the creator of a private chat in a Shared Workspace names members of it, who
// then read and write in it while members. Nobody else gains anything, and only the creator in
// their own session changes who reads it.

describe("CHAT-SHARE-1: named people on a private chat", () => {
  it("lets a named member read on every reading route, and answers every other member as if the chat were missing", async () => {
    const { app, ids, conversationId, runId } = await createFixture();
    const routes = readingRoutes(runId);
    // Every reading route under a conversation is walked: a new one fails here until it is.
    const reading = Object.entries(apiOperations)
      .filter(([, operation]) => {
        const { path, effect } = operation as { path: string; effect: string };
        return path.includes(":conversationId") && effect === "reading";
      })
      .map(([name]) => name)
      .sort();
    expect(Object.keys(routes).sort()).toEqual(reading);

    const shared = await share(app, conversationId, ids.named);
    expect(shared.statusCode).toBe(200);
    const send = (name: string, actor: string, id = conversationId) => {
      const input = required(routes[name]);
      return app.call(
        operationName(name),
        { ...input, params: { ...input.params, conversationId: id } },
        as(actor)
      );
    };
    const answerOf = async (response: Awaited<ReturnType<typeof send>>) => ({
      status: response.statusCode,
      error: errorSchema.safeParse(response.json()).data?.error
    });
    for (const name of reading) {
      // The answer for a chat that is not there, which an unnamed member must not tell apart.
      const missing = await answerOf(await send(name, "named", "conv_missing"));
      expect(missing.status, name).toBe(404);
      for (const actor of ["colleague", "owner", "outsider"]) {
        expect(await answerOf(await send(name, actor)), `${actor} ${name}`).toEqual(missing);
      }
      const allowed = await send(name, "named");
      const body = allowed.statusCode >= 400 ? errorSchema.safeParse(allowed.json()) : undefined;
      // Allowed: whatever it answers, it is not the answer for a chat that is not there.
      expect(
        { name, missing: body?.success === true && body.data.error.message === MISSING.message },
        name
      ).toEqual({ name, missing: false });
    }

    // The named person reads it in the list and its read carries its people; the unnamed one
    // does not see it.
    const listed = async (actor: string) =>
      (
        await app.call(
          "conversations.list",
          { query: { collaborationWorkspaceId: (await workspaceOf(app, conversationId)) ?? "" } },
          as(actor)
        )
      )
        .json<{ items: { id: string }[] }>()
        .items.map((item) => item.id);
    await expect(listed("named")).resolves.toContain(conversationId);
    await expect(listed("colleague")).resolves.not.toContain(conversationId);
    const thread = await app.call(
      "conversations.thread.get",
      { params: { conversationId } },
      as("named")
    );
    expect(thread.json<{ conversation: { people: unknown[] } }>().conversation.people).toEqual([
      { userId: ids.named, displayLabel: "named", addedAt: expect.any(String) }
    ]);
    await app.close();
  });

  it("serializes the share with the personal-data mark: whichever comes first wins", async () => {
    const { app, ids, workspaceId, conversationId } = await createFixture();
    const conversations = app.stores.conversations;
    // Mark first: the share is refused.
    await conversations.markPersonalData({
      clientInstanceId,
      conversationId: asConversationId(conversationId),
      userId: ids.creator,
      at: new Date().toISOString()
    });
    const refused = await share(app, conversationId, ids.named);
    expect(refused.statusCode).toBe(422);
    expect(reasonOf(refused)).toBe("personal_conversation_private");
    // Share first: the personal call is refused.
    const second = await createChat(app, workspaceId, "Second");
    expect((await share(app, second, ids.named)).statusCode).toBe(200);
    await expect(
      conversations.markPersonalData({
        clientInstanceId,
        conversationId: asConversationId(second),
        userId: ids.creator,
        at: new Date().toISOString()
      })
    ).rejects.toMatchObject({ details: { reason: "personal_connection_context" } });
    // At once, under the store's row lock: exactly one wins, and never both.
    for (let round = 0; round < 5; round += 1) {
      const chat = asConversationId(await createChat(app, workspaceId, `Race ${round}`));
      const [marked, added] = await Promise.allSettled([
        conversations.markPersonalData({
          clientInstanceId,
          conversationId: chat,
          userId: ids.creator,
          at: new Date().toISOString()
        }),
        conversations.addConversationPerson({
          clientInstanceId,
          conversationId: chat,
          userId: ids.named,
          addedByUserId: ids.creator,
          addedAt: new Date().toISOString(),
          checked: { dataStoreAssetIds: [] }
        })
      ]);
      expect([marked.status, added.status].sort()).toEqual(["fulfilled", "rejected"]);
      const after = required(await conversations.getConversation(clientInstanceId, chat));
      expect(after.personalDataAt !== undefined).toBe(marked.status === "fulfilled");
      expect(after.people.length).toBe(added.status === "fulfilled" ? 1 : 0);
    }
    await app.close();
  });

  it("is the person's own step in their own session: a key, an embedding host and a service are refused, and no agent tool shares", async () => {
    const { app, ids, conversationId } = await createFixture();
    const refused = await share(app, conversationId, ids.named, "creator", "embed");
    expect(refused.statusCode).toBe(403);
    expect(reasonOf(refused)).toBe("share_first_party_only");
    const candidates = await app.call(
      "conversations.share_candidates",
      { params: { conversationId } },
      as("creator", "embed")
    );
    expect(reasonOf(candidates)).toBe("share_first_party_only");
    // A key reaches no chat it did not start itself (RUN-OUT): the chat reads as missing.
    expect((await share(app, conversationId, ids.named, "creator", "key")).statusCode).toBe(404);
    const service = await share(app, conversationId, ids.named, "creator", "service");
    expect(service.statusCode).toBe(403);
    expect(
      (
        await app.stores.conversations.getConversation(
          clientInstanceId,
          asConversationId(conversationId)
        )
      )?.people
    ).toEqual([]);
    // Not an Operation Run an agent's call could make, and no tool of the platform's.
    for (const name of [
      "conversations.add_person",
      "conversations.remove_person",
      "conversations.share_candidates"
    ] as const) {
      expect(apiOperations[name]).not.toHaveProperty("headers");
    }
    expect(agentListableToolNames([]).filter((tool) => /person|people|share/u.test(tool))).toEqual(
      []
    );
    // After a share, removing and leaving are first-party too.
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    for (const [actor, userId] of [
      ["creator", ids.named],
      ["named", ids.named]
    ] as const) {
      const refused = await app.call(
        "conversations.remove_person",
        { params: { conversationId, userId } },
        as(actor, "embed")
      );
      expect(reasonOf(refused), actor).toBe("share_first_party_only");
    }
    await app.close();
  });

  it("refuses by the share guard, and only the creator names, moves or deletes", async () => {
    const { app, ids, workspaceId, conversationId } = await createFixture();
    const reasons: Record<string, unknown> = {};
    const tryShare = async (label: string, id: string, userId = ids.named, actor = "creator") => {
      const response = await share(app, id, userId, actor);
      reasons[label] = response.statusCode === 200 ? "shared" : reasonOf(response);
    };
    await tryShare("self", conversationId, ids.creator);
    await app.stores.users.updateUser({
      clientInstanceId,
      userId: asUserId(ids.outsider),
      status: "disabled"
    });
    await tryShare("deactivated", conversationId, ids.outsider);
    await tryShare("unknown user", conversationId, "usr_missing");
    await tryShare("by a member who is not the creator", conversationId, ids.named, "colleague");

    // A chat that reads a Data Store a person added.
    const withStore = await createChat(app, workspaceId, "Reads a store");
    const storeAssetId = "asset_store_share";
    await withTestSql(
      (sql) => sql`
        insert into config_assets (id, client_instance_id, kind, name, scope_kind, scope_id, status, active_revision_id, created_at, updated_at)
        values (${storeAssetId}, ${clientInstanceId}, 'data_store', 'ledger', 'workspace', ${workspaceId}, 'active', 'rev_store_share', now(), now())`
    );
    await withTestSql(
      (sql) => sql`
        insert into conversation_data_stores (conversation_id, store_asset_id, client_instance_id, added_by_user_id, added_at)
        values (${withStore}, ${storeAssetId}, ${clientInstanceId}, ${ids.creator}, now())`
    );
    await tryShare("data store", withStore);
    // A chat about an asset the person may not write.
    const about = await createChat(app, workspaceId, "About an asset");
    await app.stores.conversations.setConversationSubject({
      clientInstanceId,
      conversationId: asConversationId(about),
      subject: { kind: "agent", name: "assistant" }
    });
    await tryShare("subject", about);
    // A chat in a project.
    const inProject = await createChat(app, workspaceId, "In a project");
    const project = await app.call(
      "projects.create",
      { payload: { collaborationWorkspaceId: workspaceId, title: "Plan" } },
      as("creator")
    );
    expect(project.statusCode, project.body).toBe(200);
    const projectId = project.json<{ id: string }>().id;
    const placed = await app.call(
      "conversations.set_project",
      { params: { conversationId: inProject }, payload: { projectId } },
      as("creator")
    );
    expect(placed.statusCode, placed.body).toBe(200);
    await tryShare("project", inProject);
    // A chat of a Personal Workspace.
    const ensured = await app.call("workspaces.ensure_personal", {}, as("creator"));
    expect(ensured.statusCode, ensured.body).toBe(200);
    const personal = ensured.json<{ id: string }>();
    const home = await createChat(app, personal.id, "At home");
    await tryShare("personal workspace", home);
    // A chat others read already.
    const team = await app.call(
      "conversations.create",
      { payload: { title: "Team chat", collaborationWorkspaceId: workspaceId } },
      as("creator")
    );
    await withTestSql(
      (sql) =>
        sql`update conversations set visibility = 'workspace' where id = ${team.json<{ id: string }>().id}`
    );
    await tryShare("team chat", team.json<{ id: string }>().id);

    expect(reasons).toEqual({
      self: "share_person_unavailable",
      deactivated: "share_person_unavailable",
      "unknown user": "share_person_unavailable",
      "by a member who is not the creator": undefined,
      "data store": "data_store_conversation_private",
      subject: "subject_conversation_private",
      project: "conversation_in_project",
      "personal workspace": "personal_workspace_conversation",
      "team chat": "conversation_not_shareable"
    });

    // At most 20 people.
    const crowded = await createChat(app, workspaceId, "Crowded");
    for (let index = 0; index < 20; index += 1) {
      const user = await app.stores.users.createUser({
        clientInstanceId,
        displayLabel: `Member ${index}`,
        email: `member-${index}@example.test`
      });
      await app.stores.workspaces.addMembership({
        clientInstanceId,
        collaborationWorkspaceId: asCollaborationWorkspaceId(workspaceId),
        userId: user.id,
        role: "member"
      });
      await app.stores.conversations.addConversationPerson({
        clientInstanceId,
        conversationId: asConversationId(crowded),
        userId: user.id,
        addedByUserId: ids.creator,
        addedAt: new Date().toISOString(),
        checked: { dataStoreAssetIds: [] }
      });
    }
    const limit = await share(app, crowded, ids.named);
    expect(reasonOf(limit)).toBe("share_people_limit");

    // Shared: the named person writes, names nobody, moves nothing and deletes nothing.
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const renamed = await app.call(
      "conversations.rename",
      { params: { conversationId }, payload: { title: "Renamed by the named" } },
      as("named")
    );
    expect(renamed.statusCode).toBe(200);
    const chained = await share(app, conversationId, ids.colleague, "named");
    expect(reasonOf(chained)).toBe("share_creator_only");
    const removeOther = await app.call(
      "conversations.remove_person",
      { params: { conversationId, userId: ids.creator } },
      as("named")
    );
    expect(reasonOf(removeOther)).toBe("share_creator_only");
    const moved = await app.call(
      "conversations.move",
      { params: { conversationId }, payload: { collaborationWorkspaceId: personal.id } },
      as("named")
    );
    expect(reasonOf(moved)).toBe("share_creator_only");
    const deleted = await app.call(
      "conversations.delete",
      { params: { conversationId } },
      as("named")
    );
    expect(reasonOf(deleted)).toBe("share_creator_only");
    const intoProject = await app.call(
      "conversations.set_project",
      { params: { conversationId }, payload: { projectId } },
      as("creator")
    );
    expect(reasonOf(intoProject)).toBe("conversation_has_people");
    // Adding a Data Store to a shared chat is refused at the store's lock, as in a team chat.
    await expect(
      app.stores.conversations.addConversationDataStore({
        clientInstanceId,
        conversationId: asConversationId(conversationId),
        assetId: storeAssetId,
        addedByUserId: ids.creator,
        addedAt: new Date().toISOString()
      })
    ).resolves.toBe(false);

    // Denials are audited with their reason, ids only.
    const denied = await auditRows("conversation.person_added");
    for (const row of denied) {
      const metadata = z
        .object({
          workspaceId: z.string(),
          personId: z.string(),
          reason: z.string().optional(),
          operationRunId: z.string().optional()
        })
        .strict()
        .parse(row.metadata);
      expect(JSON.stringify(row)).not.toMatch(/Quarter figures|example\.test|named"/u);
      expect(row.status === "denied").toBe(metadata.reason !== undefined);
    }
    expect(denied.map((row) => row.status)).toContain("denied");
    await app.close();
  });

  it("ends by removal, leave, membership end and move, and drops the person's queued turns", async () => {
    const { app, ids, workspaceId, conversationId } = await createFixture();
    const people = async (id: string) =>
      (
        await app.stores.conversations.getConversation(clientInstanceId, asConversationId(id))
      )?.people.map((person) => person.userId);

    // Removal waits for the person's own running turn, then drops their queued follow-up.
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const running = await createRun(app, conversationId, ids.named, "running");
    const waiting = await app.call(
      "conversations.remove_person",
      { params: { conversationId, userId: ids.named } },
      as("creator")
    );
    expect(waiting.statusCode).toBe(409);
    expect(reasonOf(waiting)).toBe("person_run_active");
    const endedAt = new Date().toISOString();
    await app.stores.agentRuns.updateAgentRunStatus({
      clientInstanceId,
      runId: running,
      status: "completed",
      updatedAt: endedAt,
      completedAt: endedAt,
      lastSequence: 0
    });
    await withTestSql(
      (sql) => sql`
        insert into conversation_follow_ups (id, client_instance_id, conversation_id, author_user_id, text, mode, status, position, agent_name, created_at, updated_at)
        values ('fu_share', ${clientInstanceId}, ${conversationId}, ${ids.named}, 'later', 'queue', 'pending', 1, 'default', now(), now())`
    );
    const removed = await app.call(
      "conversations.remove_person",
      { params: { conversationId, userId: ids.named } },
      as("creator")
    );
    expect(removed.json()).toEqual({ conversationId, userId: ids.named, removed: true });
    await expect(people(conversationId)).resolves.toEqual([]);
    const [followUp] = await withTestSql(
      (sql) => sql`select status from conversation_follow_ups where id = 'fu_share'`
    );
    expect(followUp?.status).not.toBe("pending");
    const after = await app.call(
      "conversations.thread.get",
      { params: { conversationId } },
      as("named")
    );
    expect(after.statusCode).toBe(404);
    // A turn whose access check passed just before the removal starts nothing: the store asks
    // again under the conversation's lock, which the removal took too.
    const inputMessageId = createPlatformId<"MessageId">("msg");
    const runOf = (ownerUserId: string) =>
      app.stores.agentRuns.prepareConversationRunStart({
        clientInstanceId,
        conversationId: asConversationId(conversationId),
        ownerUserId,
        userMessage: { id: inputMessageId, text: "late" },
        run: {
          id: createPlatformId<"AgentRunId">("run"),
          clientInstanceId,
          conversationId: asConversationId(conversationId),
          ownerUserId,
          inputMessageId,
          agentName: "default",
          status: "queued",
          correlationId: "corr_late"
        }
      });
    await expect(runOf(ids.named)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(runOf(ids.colleague)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Leave.
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const left = await app.call(
      "conversations.remove_person",
      { params: { conversationId, userId: ids.named } },
      as("named")
    );
    expect(left.json()).toMatchObject({ removed: true });
    await expect(people(conversationId)).resolves.toEqual([]);

    // The membership ends: the rows of that workspace go in its transaction.
    const other = await createChat(app, workspaceId, "Other");
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    expect((await share(app, other, ids.named)).statusCode).toBe(200);
    const removedMember = await app.call(
      "workspaces.members.remove",
      { params: { collaborationWorkspaceId: workspaceId, userId: ids.named } },
      as("owner")
    );
    expect(removedMember.statusCode).toBe(200);
    await expect(people(conversationId)).resolves.toEqual([]);
    await expect(people(other)).resolves.toEqual([]);
    // Back as a member, they read nothing until named again.
    await addMember(app, workspaceId, "named");
    expect(
      (await app.call("conversations.thread.get", { params: { conversationId } }, as("named")))
        .statusCode
    ).toBe(404);

    // The move to another workspace takes the rows.
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const elsewhere = await app.call(
      "workspaces.create",
      { payload: { name: "Elsewhere" } },
      as("owner")
    );
    const elsewhereId = elsewhere.json<{ id: string }>().id;
    await addMember(app, elsewhereId, "creator");
    const moved = await app.call(
      "conversations.move",
      {
        params: { conversationId },
        payload: { collaborationWorkspaceId: elsewhereId, visibility: "private" }
      },
      as("creator")
    );
    expect(moved.statusCode).toBe(200);
    expect(moved.json<{ people: unknown[] }>().people).toEqual([]);
    await expect(people(conversationId)).resolves.toEqual([]);

    const events = (await auditRows("conversation.person_removed")).map((row) => {
      const { operationRunId: _run, ...metadata } = z
        .record(z.string(), z.unknown())
        .parse(row.metadata);
      return { subject: String(row.subject), metadata };
    });
    // The membership's end removes both chats' rows in one transaction, so the two events have
    // no order of their own: they are compared by subject.
    const ended = events.slice(2, 4).sort((a, b) => (a.subject < b.subject ? -1 : 1));
    expect([...events.slice(0, 2), ...ended, ...events.slice(4)]).toEqual([
      { subject: conversationId, metadata: { personId: ids.named, reason: "removed" } },
      { subject: conversationId, metadata: { personId: ids.named, reason: "left" } },
      ...[conversationId, other].sort().map((subject) => ({
        subject,
        metadata: { personId: ids.named, reason: "membership_ended" }
      })),
      { subject: conversationId, metadata: { personId: ids.named, reason: "moved" } }
    ]);
    await app.close();
  });

  it("names who sent each turn on a shared chat, also once that person was removed", async () => {
    const { app, ids, workspaceId, conversationId } = await createFixture();
    type Thread = {
      messages: Array<{ text: string; author?: { userId: string; displayLabel: string } }>;
    };
    const sendersFor = async (actor: string, id = conversationId) => {
      const thread = await app.call(
        "conversations.thread.get",
        { params: { conversationId: id } },
        as(actor)
      );
      expect(thread.statusCode).toBe(200);
      return thread
        .json<Thread>()
        .messages.filter((message) => message.text === "a turn")
        .map(({ author }) => ({
          ownerUserId: author?.userId,
          ownerDisplayLabel: author?.displayLabel
        }));
    };

    // A chat that names nobody says nothing about who sent its turns.
    await expect(sendersFor("creator")).resolves.toEqual([
      { ownerUserId: undefined, ownerDisplayLabel: undefined }
    ]);

    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    expect((await share(app, conversationId, ids.colleague)).statusCode).toBe(200);
    await createRun(app, conversationId, ids.named, "completed");
    const removed = await app.call(
      "conversations.remove_person",
      { params: { conversationId, userId: ids.named } },
      as("creator")
    );
    expect(removed.statusCode).toBe(200);

    // The removed person's turn stays attributed by name for the one who still reads.
    await expect(sendersFor("colleague")).resolves.toEqual([
      { ownerUserId: ids.creator, ownerDisplayLabel: "creator" },
      { ownerUserId: ids.named, ownerDisplayLabel: "named" }
    ]);

    // With its only named person removed, the chat still holds turns of two people: neither
    // reads as the other's, for the creator and, once the chat goes to the team, for the team.
    const alone = await createChat(app, workspaceId, "Just us");
    await createRun(app, alone, ids.creator, "completed");
    expect((await share(app, alone, ids.named)).statusCode).toBe(200);
    await createRun(app, alone, ids.named, "completed");
    const removedAlone = await app.call(
      "conversations.remove_person",
      { params: { conversationId: alone, userId: ids.named } },
      as("creator")
    );
    expect(removedAlone.statusCode).toBe(200);
    const both = [
      { ownerUserId: ids.creator, ownerDisplayLabel: "creator" },
      { ownerUserId: ids.named, ownerDisplayLabel: "named" }
    ];
    await expect(sendersFor("creator", alone)).resolves.toEqual(both);
    // The removed person reads it no more, names or not.
    expect(
      (
        await app.call(
          "conversations.thread.get",
          { params: { conversationId: alone } },
          as("named")
        )
      ).statusCode
    ).toBe(404);
    const team = await app.call("workspaces.create", { payload: { name: "Other" } }, as("owner"));
    const teamId = team.json<{ id: string }>().id;
    for (const actor of ["creator", "colleague"]) await addMember(app, teamId, actor);
    const toTeam = await app.call(
      "conversations.move",
      {
        params: { conversationId: alone },
        payload: { collaborationWorkspaceId: teamId, visibility: "workspace" }
      },
      as("creator")
    );
    expect(toTeam.statusCode, toTeam.body).toBe(200);
    await expect(sendersFor("colleague", alone)).resolves.toEqual(both);
    await app.close();
  });

  it("offers only people the creator knows from the workspace, the ones named before first, and files the notice with a conversation link", async () => {
    const { app, ids, workspaceId, conversationId } = await createFixture();
    type Offered = { userId: string; email?: string; hasAccess: boolean };
    const offer = async (actor: string, id: string, query?: string) => {
      const response = await app.call(
        "conversations.share_candidates",
        { params: { conversationId: id }, ...(query ? { query: { query } } : {}) },
        as(actor)
      );
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ candidates: Offered[] }>().candidates;
    };
    // The letters of every name and address here, so no one is offered by a single letter.
    const letters = [..."acdeilmnorstuw@."];

    // A member who knows nobody here yet is offered nobody, bare or a letter at a time: a
    // member cannot list the workspace's members, and the search does not either.
    const strangersChat = await createChat(app, workspaceId, "Alone", "colleague");
    await expect(offer("colleague", strangersChat)).resolves.toEqual([]);
    for (const letter of letters) {
      await expect(offer("colleague", strangersChat, letter), letter).resolves.toEqual([]);
    }

    // The creator knows the colleague from a chat they named them on, and the other member
    // from a team chat both read in which that member wrote.
    const before = await createChat(app, workspaceId, "Earlier");
    expect((await share(app, before, ids.colleague)).statusCode).toBe(200);
    const team = await createChat(app, workspaceId, "Team", "owner");
    await withTestSql(
      (sql) => sql`update conversations set visibility = 'workspace' where id = ${team}`
    );
    await createRun(app, team, ids.named, "completed");

    const offered = await offer("creator", conversationId);
    expect(offered).toEqual([
      { userId: ids.colleague, displayLabel: "colleague", hasAccess: false, member: true },
      { userId: ids.named, displayLabel: "named", hasAccess: false, member: true }
    ]);
    // The Workspace Owner, who wrote nowhere the creator reads, and the outsider are not: one
    // letter filters the preselection only (CHAT-SHARE-6).
    for (const letter of letters) {
      for (const candidate of await offer("creator", conversationId, letter)) {
        expect([ids.colleague, ids.named], letter).toContain(candidate.userId);
        if (candidate.email !== undefined) {
          expect(candidate.email.startsWith(letter), letter).toBe(true);
        }
      }
    }
    // The bare list answers names alone; a search that typed the start of an email shows it.
    await expect(offer("creator", conversationId, "named@")).resolves.toEqual([
      {
        userId: ids.named,
        displayLabel: "named",
        email: "named@example.test",
        hasAccess: false,
        member: true
      }
    ]);

    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    // Naming again changes nothing and files no second notice.
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const notices = await withTestSql(
      (sql) => sql`
        select kind, summary, payload, addressee_user_id from approval_requests
        where client_instance_id = ${clientInstanceId} and addressee_user_id = ${ids.named}`
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: "notice",
      payload: {
        link: { kind: "conversation", workspaceId, conversationId }
      }
    });
    const marked = await app.call(
      "conversations.share_candidates",
      { params: { conversationId } },
      as("creator")
    );
    expect(
      marked
        .json<{ candidates: { userId: string; hasAccess: boolean }[] }>()
        .candidates.find((candidate) => candidate.userId === ids.named)
    ).toMatchObject({ hasAccess: true });
    await app.close();
  });
});

// CHAT-SHARE-6b (chat-sharing.md 3.9): "Shared with you" lists the chats that name a person
// from workspaces they are no member of, each with its workspace's name, latest activity first.
// It never holds anything else of those workspaces, and members keep finding a shared chat in
// Recent. The fixture's `outsider` is in no workspace with the creator.

const listedSchema = z.object({
  items: z.array(
    z
      .object({
        id: z.string(),
        title: z.string(),
        collaborationWorkspaceId: z.string(),
        workspaceName: z.string()
      })
      .passthrough()
  ),
  nextCursor: z.string().nullable().optional()
});

async function sharedWithMe(app: TestInstance<TestStore>, actor: string, query?: string) {
  const response = await app.call(
    "conversations.shared_from_outside.list",
    { query: query === undefined ? {} : { query } },
    as(actor)
  );
  expect(response.statusCode, response.body).toBe(200);
  return listedSchema.parse(response.json()).items;
}

const peopleSchema = z.object({
  conversation: z.object({
    people: z.array(z.object({ userId: z.string(), deactivated: z.literal(true).optional() }))
  })
});

describe("CHAT-SHARE-6b: the chats shared with a person from outside their workspaces", () => {
  it("lists only chats that name them from a workspace they are no member of, with its name alone", async () => {
    const { app, ids, workspaceId, conversationId } = await createFixture();
    // Nothing before a share.
    expect(await sharedWithMe(app, "outsider")).toEqual([]);

    // Beside the chat shared with them: a team chat, another private chat of the creator, and
    // a chat shared with a member only. None of them names the outsider.
    // The team chat is one the whole workspace reads.
    const teamChat = await createChat(app, workspaceId, "Team notes");
    await withTestSql(
      (sql) => sql`update conversations set visibility = 'workspace' where id = ${teamChat}`
    );
    await createChat(app, workspaceId, "Private draft");
    const withMember = await createChat(app, workspaceId, "Member only");
    expect((await share(app, withMember, ids.named)).statusCode).toBe(200);
    expect((await share(app, conversationId, ids.outsider)).statusCode).toBe(200);

    const listed = await sharedWithMe(app, "outsider");
    expect(listed.map(({ id, title, workspaceName }) => ({ id, title, workspaceName }))).toEqual([
      { id: conversationId, title: "Quarter figures", workspaceName: "Team" }
    ]);
    // The workspace's name is all of it the item carries: no other chat, no workspace field.
    const body = JSON.stringify(listed);
    for (const other of [teamChat, withMember]) {
      expect(body).not.toContain(other);
    }
    expect(Object.keys(required(listed[0])).filter((key) => key.startsWith("workspace"))).toEqual([
      "workspaceName"
    ]);

    // A member named on a chat finds it in Recent, never here; nobody else gets anything.
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    for (const actor of ["named", "colleague", "owner", "creator"]) {
      expect(await sharedWithMe(app, actor), actor).toEqual([]);
    }

    // The palette's search: by title, without regard to case.
    expect((await sharedWithMe(app, "outsider", "quarter")).map(({ id }) => id)).toEqual([
      conversationId
    ]);
    expect(await sharedWithMe(app, "outsider", "Team notes")).toEqual([]);

    // Latest activity first.
    const later = await createChat(app, workspaceId, "Later figures");
    expect((await share(app, later, ids.outsider)).statusCode).toBe(200);
    await withTestSql(
      (sql) =>
        sql`update conversations set updated_at = now() + interval '1 minute' where id = ${later}`
    );
    expect((await sharedWithMe(app, "outsider")).map(({ id }) => id)).toEqual([
      later,
      conversationId
    ]);
    const firstPage = await app.call(
      "conversations.shared_from_outside.list",
      { query: { limit: "1" } },
      as("outsider")
    );
    expect(listedSchema.parse(firstPage.json()).items.map(({ id }) => id)).toEqual([later]);

    // A removal takes the chat off at once.
    const removed = await app.call(
      "conversations.remove_person",
      { params: { conversationId: later, userId: ids.outsider } },
      as("creator")
    );
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await sharedWithMe(app, "outsider")).map(({ id }) => id)).toEqual([conversationId]);

    // One who joins the team finds the chat in Recent instead.
    const joined = await app.call(
      "workspaces.members.add",
      {
        params: { collaborationWorkspaceId: workspaceId },
        payload: { email: "outsider@example.test" }
      },
      as("owner")
    );
    expect(joined.statusCode, joined.body).toBe(200);
    expect(await sharedWithMe(app, "outsider")).toEqual([]);
    const left = await app.call(
      "workspaces.members.leave",
      { params: { collaborationWorkspaceId: workspaceId } },
      as("outsider")
    );
    expect(left.statusCode, left.body).toBe(200);
    expect(await sharedWithMe(app, "outsider")).toEqual([]);

    // A workspace whose deletion was requested is closed: it lists nothing.
    expect((await share(app, conversationId, ids.outsider)).statusCode).toBe(200);
    expect(await sharedWithMe(app, "outsider")).toHaveLength(1);
    await withTestSql(
      (sql) =>
        sql`update collaboration_workspaces set deletion_requested_at = now() where id = ${workspaceId}`
    );
    expect(await sharedWithMe(app, "outsider")).toEqual([]);
    await app.close();
  });

  it("shows a deactivated named person as deactivated to the chat's readers, until they are active again", async () => {
    const { app, ids, conversationId } = await createFixture();
    expect((await share(app, conversationId, ids.outsider)).statusCode).toBe(200);
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const people = async (actor: string) =>
      peopleSchema.parse(
        (
          await app.call("conversations.thread.get", { params: { conversationId } }, as(actor))
        ).json()
      ).conversation.people;

    expect((await people("creator")).filter((person) => person.deactivated)).toEqual([]);
    await app.stores.users.updateUser({
      clientInstanceId,
      userId: asUserId(ids.outsider),
      status: "disabled"
    });
    for (const actor of ["creator", "named"]) {
      expect(await people(actor), actor).toEqual([
        expect.objectContaining({ userId: ids.outsider, deactivated: true }),
        expect.not.objectContaining({ deactivated: true })
      ]);
    }
    await app.stores.users.updateUser({
      clientInstanceId,
      userId: asUserId(ids.outsider),
      status: "active"
    });
    expect((await people("creator")).filter((person) => person.deactivated)).toEqual([]);

    // A requested deletion shows the same until the deletion takes the row; the creator can
    // remove them meanwhile.
    await withTestSql(
      (sql) => sql`update product_users set deletion_requested_at = now() where id = ${ids.named}`
    );
    expect(await people("creator")).toEqual([
      expect.not.objectContaining({ deactivated: true }),
      expect.objectContaining({ userId: ids.named, deactivated: true })
    ]);
    const removed = await app.call(
      "conversations.remove_person",
      { params: { conversationId, userId: ids.named } },
      as("creator")
    );
    expect(removed.statusCode, removed.body).toBe(200);
    await app.close();
  });
});
