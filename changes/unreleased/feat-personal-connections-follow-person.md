---
section: Added
---

- **Connections:** A person's connected personal Connections follow the person (PCONN-FOLLOW). A run the person starts themself in a chat only they read is offered the agent tools of every personal Connection they connected at its current address and may use (`connection.use`), also where the agent does not list them. A shared chat, another person's chat, a subagent and a Workflow step get none beyond the tools an agent lists; a changing operation still asks.
- **Agents:** The new agent field `personalConnections` (`all` by default, `none`, or a list of Connection names) sets which of them an agent lets in. A tool the agent lists is offered as before. The chat's agent list (`personalConnections` on each agent, missing means all) and the person's Connections list ("Genutzt von") follow it.
- **Chats:** A message may carry `personalConnectionsOff`, the Connections switched off for that chat. Only the creator of a chat nobody else reads writes it; it applies from that message to the chat's runs and their subagents, also where an agent lists the Connection. `conversations.thread.get` returns the list to the creator.
- **Chat:** The composer of a chat only its person reads shows their connected personal Connections and own MCP servers ("Your connections") beside the model picker, each with a switch for this chat. It lists those the chat's agent lets in and is absent where there are none, in a shared chat and in a project.
