import { renderRuntimeRules } from "@work-shape/catalyst-app-build";
import { workflowsConfigSchema } from "@work-shape/catalyst-config-schema";
import {
  describeWorkflowCapabilities,
  renderWorkflowCapabilitiesPage,
  renderWorkflowFilePage
} from "@work-shape/catalyst-workflows";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Writes the generated parts of three docs pages, which Git keeps: the App runtime rules of
// `apps/sandbox.md`, the release's capability list of `automate/workflow-capabilities.md` and the
// file format of `automate/workflow-file.md`, which the skill `workflow-authoring` ships too.
// With `--check` it fails where a page differs from what it would write, which a test runs.

const DOCS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../docs/src/content/docs");

/** Puts the text between the markers of a page. */
async function writeSection(page: string, marker: string, text: string): Promise<void> {
  const file = join(DOCS_ROOT, page);
  const before = await readFile(file, "utf8");
  const start = `<!-- ${marker}:start -->`;
  const end = `<!-- ${marker}:end -->`;
  const from = before.indexOf(start);
  const to = before.indexOf(end);
  if (from < 0 || to < from) throw new Error(`${page} is missing its ${marker} section markers.`);
  const after = `${before.slice(0, from)}${start}\n${text}\n${before.slice(to)}`;
  if (before === after) return;
  if (process.argv.includes("--check")) {
    throw new Error(`The ${marker} section of ${page} differs. Run pnpm generate:platform-docs.`);
  }
  await writeFile(file, after);
}

await writeSection("apps/sandbox.md", "runtime-rules", renderRuntimeRules());
// The page "What a Workflow can do" with the release's defaults (WF-FIT). An instance ships
// the same page with its own values in place of this part.
await writeSection(
  "automate/workflow-capabilities.md",
  "workflow-capabilities",
  renderWorkflowCapabilitiesPage(
    describeWorkflowCapabilities({
      config: workflowsConfigSchema.parse({}),
      codeSteps: "available",
      packages: { packages: [] },
      connections: [],
      connectorTypes: []
    }),
    "release"
  )
);
await writeSection("automate/workflow-file.md", "workflow-file", renderWorkflowFilePage());
