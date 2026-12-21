---
title: What the platform provides
description: What the platform brings, what each company adds, and what to decide before the first instance.
---

Workshape Catalyst is a company OS: one place where a company's people and its AI agents work, with its Apps, Workflows, knowledge and connected systems. Each company gets a dedicated instance and builds on the platform without forking it.

The platform provides the reusable pieces:

- chat API and streaming path
- standalone and embedded chat surfaces
- auth adapter boundary
- agent runtime boundary
- tool execution boundary
- release config validation
- conversation storage
- usage governance
- minimized audit events

The customer-specific layer provides the narrow pieces:

- enabled tools and modules
- custom code tools
- branding and chat copy
- retention and usage policy
- auth integration settings
- deployment wiring

What people build on a running instance is not part of that layer. Agents, skills, Apps, Workflows, Connections and guardrails live in the instance's database and change at runtime, in Studio, through an agent or with the [CLI](/configure/cli/), without a deployment.

## Who This Is For

This part of the docs is for instance operators and technical teams who set Catalyst up for a company and extend it.

Some teams will run the infrastructure themselves. Others will only provide the instance brief, config, tools, and integration details while someone else operates the dedicated instance. Both paths use the same product model.

## What You Should Not Do

Do not copy platform internals into your client instance.

Do not add runtime-only tools by mutating a live server.

Do not put customer-specific prompts, labels, examples, or tool behavior into platform packages.

Do not treat audit logs as full transcripts. Audit events should be minimized governance metadata.

## First Decisions

Before writing tools or deploying anything, decide:

- who operates the instance
- what the agent is allowed to help with
- which users may access it
- which customer systems and documents it may touch
- what should be retained, audited, deleted, and backed up
- which model provider and region are acceptable

Start with [Ways to run an instance](/getting-started/operating-models/) and then write the [instance brief](/operate/instance-brief/).

## How Work Flows

```text
instance brief
  -> release config
  -> custom tools and integrations
  -> client assembly validation
  -> build and deploy
  -> governed chat use
```

This keeps the instance explainable: what it runs can be traced back to source-controlled config, tool code and platform package versions, and every change to an agent, skill, App, Workflow, Connection or guardrail is a revision with its author.
