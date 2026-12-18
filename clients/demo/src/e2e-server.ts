import { e2eSampleMcpPorts } from "./env";
import { sampleResultShapers } from "./result-shapers";
import {
  defineClientInstance,
  loadCatalogueEntries,
  syntheticYouTubeConnectorType,
  youtubeConnectorType,
  type CatalogueEntry,
  type ClientInstanceApp,
  type ClientInstanceCapability,
  type ConnectorTypeDefinition
} from "@work-shape/catalyst-client-assembly";
import { defineTool, toolSuccess } from "@work-shape/catalyst-tool-sdk";
import { z } from "zod";
import { demoTools } from "../tools";
import { folderSourceConnector } from "./e2e-folder-source";
import { heldSkillSaves } from "./policy";

// The API the browser suite runs against: the demo, with one changing tool and the central
// policy setting that sends its calls to another person for approval, and one whose calls the
// person the run acts for confirms. Further settings hold a skill saved into a Shared Workspace
// named `E2E held skills`, which one test creates and deletes; they hold nothing while no
// workspace has that name. The suite's server names these settings in code, beside those an
// admin stores on Settings > Instance > Policies (OP-2).
// It also names the suite's Connector types, which reach nothing, and ships the four
// general skills as a capability of a deployment does, without the commands they name.
// `pnpm dev:demo` and the demo's own server do not load this file.

const HELD_TOOL = "e2e.record_note";
const HELD_WORKSPACE = "E2E held skills";

const recordNote = defineTool({
  name: HELD_TOOL,
  effect: "changing",
  // Runs on the agent's own call. Without a mode the instance default for changes would apply.
  permission: { mode: "allow" },
  description: "Records a note. A fixture of the browser suite: it stores nothing.",
  inputSchema: z.object({ text: z.string().min(1) }),
  outputSchema: z.object({ recorded: z.string() }),
  execute: (input) => toolSuccess({ recorded: input.text })
});

// Held for the confirmation of the person the run acts for (EW-2): the run pauses on it, and
// the conversation shows the host's card with Allow and Deny.
const CONFIRMED_TOOL = "e2e.confirm_note";

const confirmNote = defineTool({
  name: CONFIRMED_TOOL,
  effect: "changing",
  // Runs on the agent's own call. The central setting below asks the person first.
  permission: { mode: "allow" },
  description: "Records a note once the person allows it. A fixture of the browser suite.",
  inputSchema: z.object({ text: z.string().min(1) }),
  outputSchema: z.object({ recorded: z.string() }),
  execute: (input) => toolSuccess({ recorded: input.text })
});

// The same, and reversible (OP-6): its confirmation offers "Always allow".
const ALWAYS_ALLOWABLE_TOOL = "e2e.confirm_reversible";

const confirmReversible = defineTool({
  name: ALWAYS_ALLOWABLE_TOOL,
  effect: "changing",
  changeClass: "reversible",
  permission: { mode: "allow" },
  description:
    "Records a note once the person allows it, or always allows it. A fixture of the browser suite.",
  inputSchema: z.object({ text: z.string().min(1) }),
  outputSchema: z.object({ recorded: z.string() }),
  execute: (input) => toolSuccess({ recorded: input.text })
});

// Two reversible changes the Policies screen sets (OP-2): the first takes the admin's settings
// and locks, the release config locks "Always allow" for the second.
const POLICY_TOOLS = ["e2e.policy_reversible", "e2e.policy_locked"] as const;

const policyTools = POLICY_TOOLS.map((name) =>
  defineTool({
    name,
    effect: "changing",
    changeClass: "reversible",
    permission: { mode: "allow" },
    description: "Records a note. A fixture of the browser suite: it stores nothing.",
    inputSchema: z.object({ text: z.string().min(1) }),
    outputSchema: z.object({ recorded: z.string() }),
    execute: (input) => toolSuccess({ recorded: input.text })
  })
);

const connectorSettings = z.object({ url: z.string().url().startsWith("https://") }).strict();

// A Connector type for the suite's Connections. It contacts nothing: `test` answers ready and
// a call returns its input. Its target is still checked against the instance's egress list.
const testConnector: ConnectorTypeDefinition = {
  type: "test",
  description: "Returns what it is given. A fixture of the browser suite: it reaches nothing.",
  settingsSchema: connectorSettings,
  authSchemes: ["none", "bearer"],
  secretFields: ["token"],
  target(settings) {
    const url = new URL(connectorSettings.parse(settings).url);
    return {
      protocol: "https",
      host: url.hostname,
      port: url.port === "" ? 443 : Number(url.port)
    };
  },
  catalog: [
    {
      name: "echo",
      description: "Returns its input.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", maxLength: 200 } },
        required: ["text"],
        additionalProperties: false
      },
      outputSchema: { type: "object" },
      proposedEffect: "reading"
    },
    {
      name: "record",
      description: "Returns its input as if it had changed something outside.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", maxLength: 200 } },
        required: ["text"],
        additionalProperties: false
      },
      outputSchema: { type: "object" },
      proposedEffect: "changing"
    }
  ],
  test: () => Promise.resolve({ status: "ready" }),
  execute: (_operation, input) => Promise.resolve(input),
  limits: { callTimeoutMs: 5_000, resultMaxBytes: 16 * 1024, maxParallelCalls: 4 }
};

// The four general skills as a deployment ships them with the artifact helpers of the
// capabilities repo, which the demo does not hold: the names, titles, summaries and icons, and a
// line of text each.
const generalSkills: ClientInstanceCapability = {
  name: "e2e-general-skills",
  skills: [
    {
      name: "spreadsheets",
      title: "Spreadsheets",
      summary:
        "Knows how to build a spreadsheet that calculates, and to check it before handing it over.",
      icon: "spreadsheet"
    },
    {
      name: "documents",
      title: "Documents",
      summary: "Knows how to lay out a Word document and check it page by page.",
      icon: "document"
    },
    {
      name: "presentations",
      title: "Presentations",
      summary: "Knows how to build a slide deck and check every slide.",
      icon: "presentation"
    },
    {
      name: "pdf",
      title: "PDF",
      summary: "Knows how to read, fill and assemble PDFs, and to verify the result.",
      icon: "pdf"
    }
  ].map((skill) => ({
    ...skill,
    description: `Use for ${skill.title}. A fixture of the browser suite.`,
    content: `# ${skill.title}`
  })),
  create: () => ({})
};

/**
 * The suite's own sample MCP server for the demo's own-server entries (PMCP-CAT): the last of the
 * loopback ports the runner reserved, which a spec starts the sample on. `/dcr/mcp` signs in by
 * Dynamic Client Registration, `/mcp` takes a token. The suite's egress list names the port.
 */
const SUITE_SAMPLE_PORT = (e2eSampleMcpPorts() ?? "4219").split(",").at(-1) ?? "4219";

function atSuiteSampleServer(entry: CatalogueEntry): CatalogueEntry {
  if (entry.ownServer === undefined) return entry;
  const path = entry.ownServer.signIn === "oauth" ? "/dcr/mcp" : "/mcp";
  return {
    ...entry,
    ownServer: { ...entry.ownServer, url: `http://127.0.0.1:${SUITE_SAMPLE_PORT}${path}` }
  };
}

const client = defineClientInstance({
  rootDir: new URL("..", import.meta.url),
  resultShapers: sampleResultShapers,
  tools: [...demoTools, recordNote, confirmNote, confirmReversible, ...policyTools],
  connectorTypes: [
    testConnector,
    folderSourceConnector,
    youtubeConnectorType(),
    syntheticYouTubeConnectorType()
  ],
  // The demo's entry, and one of the suite's own that its config does not offer.
  catalogue: [
    ...loadCatalogueEntries(new URL("../catalogue", import.meta.url)).map(atSuiteSampleServer),
    ...loadCatalogueEntries(new URL("../e2e-catalogue", import.meta.url))
  ],
  capabilities: [generalSkills]
});

// The settings read the instance's workspaces, which they find here once `listen` answers.
const running: { app?: ClientInstanceApp } = {};
const app = await client.listen({
  operations: {
    centralPolicySettings: async () => [
      { operation: HELD_TOOL, value: "approval" },
      { operation: CONFIRMED_TOOL, value: "confirm" },
      { operation: ALWAYS_ALLOWABLE_TOOL, value: "confirm" },
      ...(await heldSkillSaves(running.app, HELD_WORKSPACE))
    ]
  },
  // A person's own MCP server is the sample on the loopback, which the suite's egress list
  // names: their own egress rule would refuse every private address (PMCP-5's browser spec).
  ownServersByOperatorListForTests: true
});
running.app = app;

// A second API of one spec shares the suite's database and is stopped when that spec ends. It
// says so here and takes nothing from the queues: a job or an Agent Run of another spec that it
// held would end with it. What it took before this line it finishes; it takes no more.
if (client.loadEnvironment().E2E_TAKES_NO_JOBS === "1") {
  const drainMs = 60_000;
  await Promise.all([app.jobs.stop({ drainMs }), app.agentRunJobs?.stop({ drainMs })]);
}
