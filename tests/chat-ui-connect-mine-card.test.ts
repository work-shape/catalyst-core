import { describe, expect, it } from "vitest";
import { connectedSince, readConnectMineCard } from "@work-shape/catalyst-chat-ui/build-area";
import { createCompletedAssistantWorkIndices } from "./support/chat-ui/chat-assistant";

// "Verknüpf mein Postfach" (CHAT-CONN-3): the card a call of platform.connections.connect_mine
// answers, read into the card the conversation draws for it.

const answer = (card: unknown, privateChat = true) => ({
  output: { connectable: [], card, privateChat }
});

describe("the card of what a person asked to connect", () => {
  it("is the Connect card of a personal Connection, with the sign-in's state", () => {
    const card = { kind: "connection", name: "files-mine", title: "My files", service: "files" };
    expect(readConnectMineCard(answer({ ...card, state: "not_connected" }))).toEqual({
      kind: "connection",
      card: {
        name: "files-mine",
        title: "My files",
        service: "files",
        personal: true,
        state: "connect"
      }
    });
    const state = (given: string) => {
      const read = readConnectMineCard(answer({ ...card, state: given }));
      return read?.kind === "connection" ? read.card.state : undefined;
    };
    expect(state("needs_reconnect")).toBe("reconnect");
    expect(state("connected")).toBe("connected");
  });

  it("names the password or token a Connection takes in place of a sign-in", () => {
    const card = { kind: "connection", name: "mail-a1", title: "Mail", state: "needs_reconnect" };
    expect(readConnectMineCard(answer({ ...card, signIn: "password" }))).toMatchObject({
      card: { state: "reconnect" },
      signIn: "password"
    });
    expect(readConnectMineCard(answer(card))).not.toHaveProperty("signIn");
  });

  it("is the own-server card of an entry, which says where others read the chat", () => {
    const card = {
      kind: "own_server_entry",
      entry: "notes-a",
      title: "Notes A",
      url: "https://mcp.notes-a.example/mcp"
    };
    expect(readConnectMineCard(answer(card))).toEqual({
      kind: "own_server",
      proposal: { title: "Notes A", url: "https://mcp.notes-a.example/mcp", entry: "notes-a" }
    });
    expect(readConnectMineCard(answer(card, false))).toMatchObject({
      proposal: { privateChat: false }
    });
  });

  it("is the mailbox card of an own mailbox", () => {
    expect(readConnectMineCard(answer({ kind: "own_mailbox", title: "Own mailbox" }))).toEqual({
      kind: "own_mailbox",
      privateChat: true
    });
  });

  it("is the mailbox card of a named mail server, under its label", () => {
    expect(
      readConnectMineCard(answer({ kind: "own_mailbox", title: "Firmenpostfach", server: "co" }))
    ).toEqual({
      kind: "own_mailbox",
      privateChat: true,
      server: { id: "co", label: "Firmenpostfach" }
    });
  });

  it("is nothing for a call that only read the list, or a card it does not know", () => {
    expect(readConnectMineCard({ output: { connectable: [], privateChat: true } })).toBeUndefined();
    expect(readConnectMineCard(answer({ kind: "other", title: "Other" }))).toBeUndefined();
    expect(readConnectMineCard(answer({ kind: "connection", title: "No id" }))).toBeUndefined();
  });

  it("stands in the thread, while a call that only read the list folds into the work", () => {
    const toolName = "platform.connections.connect_mine";
    const parts = [
      { type: "tool-call", toolName, result: { output: { connectable: [], privateChat: true } } },
      {
        type: "tool-call",
        toolName,
        result: answer({ kind: "own_mailbox", title: "Own mailbox" })
      },
      { type: "text", text: "Here is the card." }
    ];
    expect(createCompletedAssistantWorkIndices(parts, 2)).toEqual([0]);
  });

  it("sends the person's word once a replaced password or token is connected, not on a card drawn anew", () => {
    expect(connectedSince("needs_reconnect", "connected")).toBe(true);
    expect(connectedSince("not_connected", "connected")).toBe(true);
    expect(connectedSince("connected", "connected")).toBe(false);
    expect(connectedSince("needs_reconnect", "needs_reconnect")).toBe(false);
    expect(connectedSince(undefined, "connected")).toBe(false);
  });
});
