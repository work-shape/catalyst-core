---
title: Client assembly
description: Keep customer-specific code thin and source-controlled.
---

A client assembly app imports platform packages and wires them to one organization's config, tools, and deployment settings.

It should not copy platform internals. To try a trusted React page before wiring an instance, [run the local frame starter](/extend/frame-starter/).

## Recommended Shape

```text
client-instance/
  package.json
  Dockerfile
  docker-compose.yml
  .env.example
  src/
    client.ts
    server.ts
  agents/
    support-agent.yaml
    instructions/
      support-agent.md
  tools/
    lookup-order.ts
    update-ticket.ts
  config/
    app.yaml
    ui.yaml
    model-providers.yaml
  deploy/
    compose.prod.yaml
    Caddyfile
```

## Assembly Code

The client object imports platform packages, points at release config, registers tool factories, validates the assembly, and starts the chat API.

```ts
import { defineClientInstance } from "@work-shape/catalyst-client-assembly";
import { createDocumentProcessingCapability } from "@work-shape/catalyst-document-processing";
import { lookupOrderToolFactory } from "../tools/lookup-order";
import { updateTicketToolFactory } from "../tools/update-ticket";

export default defineClientInstance({
  rootDir: new URL("..", import.meta.url),
  capabilities: [createDocumentProcessingCapability()],
  tools: [lookupOrderToolFactory, updateTicketToolFactory]
});
```

```ts
import client from "./client";

await client.listen();
```

Every process of the instance starts from the same client object, so each one is assembled
from the same tools, Connector types and capabilities. A worker entry point is one call:

```ts
import client from "./client";

await client.runWorkspaceCommandWorker();
```

`runAgentRunWorker()` and `runArtifactPreviewWorker()` start the other two workers. A process
that is assembled without a capability stops when the release config turns a module of that
capability on.

The frontend entry calls `renderStandaloneChatApp` from `@work-shape/catalyst-chat-ui/shell`. Its `toolActivityLabels` option names a tool in the activity line, and its `labelOverrides` option takes `resourcesCustomerData: { en, de }` to word the heading of the structured data in the resources, which reads "Data" without it.

Exact APIs may evolve while the platform is still early. The boundary should remain the same: platform packages provide reusable behavior, and the client assembly app provides source-controlled customer choices.

## Optional Connector Types

To offer [YouTube captions](/configure/build/#connecting-an-outside-system), import `youtubeConnectorType` from `@work-shape/catalyst-client-assembly` and add `youtubeConnectorType()` to the `connectorTypes` array in `defineClientInstance`. The API and workers share this registration.

With the Connections module enabled, startup fails with `connector_type_unknown` if release config declares a `youtube` Connection without that registration. Startup also fails if `catalogue.entries` names an entry whose only part requires `youtube`. For entries with several parts, the catalogue offers only the parts whose types the build registers.

## Startup Validation

The assembly should fail before listening when:

- an agent references a tool that is not registered
- a configured tool is enabled but has no implementation
- a disabled tool appears in an agent allowlist
- an enabled tool has the permission mode `approval_required`, which this release cannot run, see [Permission Policy](/extend/custom-tools/#permission-policy)
- required auth, model provider, retention, or database settings are missing

Validation is part of the product model. A broken instance should not start and surprise users at runtime.

## What Belongs In The Client Layer

Keep these in the client assembly app:

- customer-specific tools
- agent instructions and suggested prompts
- release config and UI copy
- customer system credentials and scoped secret references
- domain output mappings
- deployment env examples and compose overrides

Keep these in platform packages:

- chat server behavior
- API contracts
- UI primitives and shells
- config schema
- tool SDK and tool execution contracts
- auth adapter contracts
- usage governance
- audit and storage interfaces
- datasource registry, adapters, guardrails, and generic datasource query tools
- capability SDK, managed file, conversation attachment, and managed artifact extension surfaces

Reusable capabilities that are not part of the open platform live in capability packages. Document processing (`@work-shape/catalyst-document-processing`, part of the paid capabilities and not in the open repository), for example, owns its preprocessing config under `capabilities.documentProcessing`, its document tools, and its document-specific model-context hints while using platform-managed files and conversation attachments.
