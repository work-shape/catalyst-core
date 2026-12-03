---
section: Changed
---

- **Connections:** an agent's call of a shared Connection's tool that the agent's own definition
  carries now runs for a person who may use the agent without that person holding
  `connection.use` on the Connection (CONN-WHO-2). A deny of `connection.use` still refuses.
  Personal Connections, own servers, API keys, service principals, Workflows and their agent
  steps, agent previews, code tool handlers and direct calls still need `connection.use`.
