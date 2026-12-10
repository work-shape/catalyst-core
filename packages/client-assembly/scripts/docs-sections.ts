import { renderRuntimeRules } from "@work-shape/catalyst-app-build";
import { workflowsConfigSchema } from "@work-shape/catalyst-config-schema";
import {
  describeWorkflowCapabilities,
  renderWorkflowCapabilitiesPage
} from "@work-shape/catalyst-workflows";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Writes the generated parts of two docs pages, which Git keeps: the App runtime rules of
// `apps/sandbox.md` and the release's capability list of `automate/workflow-capabilities.md`.
// With `--check` it fails where a page differs from what it would write, which a test runs.

const DOCS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../docs/src/content/docs");

const sandboxFile = join(DOCS_ROOT, "apps/sandbox.md");
const sandbox = await readFile(sandboxFile, "utf8");
const start = "<!-- runtime-rules:start -->";
const end = "<!-- runtime-rules:end -->";
const startOffset = sandbox.indexOf(start);
const endOffset = sandbox.indexOf(end);
if (startOffset < 0 || endOffset < startOffset) {
  throw new Error("apps/sandbox.md is missing its runtime-rules section markers.");
}
const section = `${start}\n${renderRuntimeRules()}\n${end}`;
const updated = sandbox.slice(0, startOffset) + section + sandbox.slice(endOffset + end.length);
if (sandbox !== updated) {
  if (process.argv.includes("--check")) {
    throw new Error("apps/sandbox.md runtime rules differ. Run pnpm generate:platform-docs.");
  }
  await writeFile(sandboxFile, updated);
}
// The page "What a Workflow can do" with the release's defaults (WF-FIT). An instance ships
// the same page with its own values in place of this part.
const capabilitiesFile = join(DOCS_ROOT, "automate/workflow-capabilities.md");
const capabilities = await readFile(capabilitiesFile, "utf8");
const capabilitiesStart = "<!-- workflow-capabilities:start -->";
const capabilitiesEnd = "<!-- workflow-capabilities:end -->";
const capabilitiesFrom = capabilities.indexOf(capabilitiesStart);
const capabilitiesTo = capabilities.indexOf(capabilitiesEnd);
if (capabilitiesFrom < 0 || capabilitiesTo < capabilitiesFrom) {
  throw new Error("automate/workflow-capabilities.md is missing its section markers.");
}
const capabilitiesPage = renderWorkflowCapabilitiesPage(
  describeWorkflowCapabilities({
    config: workflowsConfigSchema.parse({}),
    codeSteps: "available",
    packages: { packages: [] },
    connections: [],
    connectorTypes: []
  }),
  "release"
);
const capabilitiesUpdated = `${capabilities.slice(0, capabilitiesFrom)}${capabilitiesStart}\n${capabilitiesPage}\n${capabilities.slice(capabilitiesTo)}`;
if (capabilities !== capabilitiesUpdated) {
  if (process.argv.includes("--check")) {
    throw new Error(
      "automate/workflow-capabilities.md differs from the release's capability list. Run pnpm generate:platform-docs."
    );
  }
  await writeFile(capabilitiesFile, capabilitiesUpdated);
}
