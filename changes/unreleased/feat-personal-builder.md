---
section: Added
---

- **Everybody builds in their own Personal Workspace:** with `administration.agentConfiguration.allowPersonalBuilding: true` (off by default), every person reads, writes, publishes, uses and deletes the agents and skills of their own Personal Workspace, and nothing else; the editing limits bind them as everyone. A change that gives such an agent a tool, Knowledge Base or model binding its writer could not use themselves is refused (`tool_not_usable`, `knowledge_base_not_usable`, `model_not_usable`), and such an agent hands no shared Connection's tool on. An agent that builds assets is offered to them there. The demo turns it on.
- **Scheduled prompts for one's own agents:** a person schedules an agent of their own Personal Workspace ("Only me"); each scheduled chat that runs it is marked personal.
