import type { APIRoute } from "astro";
import { getCollection } from "astro:content";

// Keep the short task map first. All other pages, including generated HTTP reference
// pages, follow automatically from the same collection that Starlight renders.
const tasks = new Map([
  ["extend/own-repository", "Build a module in your own repository"],
  ["extend/frame-starter", "Bring a module's own React pages into the shell"],
  ["extend/workflow-run", "Show a Workflow run on a React page"],
  ["apps/build", "Build a sandboxed App in a conversation"],
  ["reference/app-bridge", "Check which calls a sandboxed App can make"],
  ["configure/client-assembly", "Wire an instance to the platform packages"],
  ["extend/custom-tools", "Give an agent a tool written in code"],
  ["getting-started/local-demo", "Run the reference instance locally"],
  ["operate/how-rights-work", "Check who can access a resource"],
  ["reference/api", "Look up the HTTP API for this release"]
]);

export const GET: APIRoute = async ({ url: endpoint }) => {
  const base = new URL("./", endpoint);
  const docs = await getCollection("docs", ({ data }) => !data.draft);
  const links = new Map<string, string>();
  for (const { id, data } of docs.sort((a, b) => a.id.localeCompare(b.id))) {
    const url = new URL(id === "index" ? "" : id + "/", base);
    const description = tasks.get(id) ?? data.description;
    links.set(
      id,
      `- [${data.title}](${url})${description ? " — " + description.replace(/\s+/gu, " ") : ""}`
    );
  }
  const lines = ["# Workshape Catalyst", "", "## Choose a task", ""];
  for (const id of tasks.keys()) {
    const link = links.get(id);
    if (!link) throw new Error(`Missing documentation for task: ${id}`);
    lines.push(link);
    links.delete(id);
  }
  for (const [heading, isApi] of [
    ["Guides", false],
    ["HTTP API", true]
  ] as const) {
    lines.push("", "## " + heading, "");
    for (const [id, link] of links) {
      if (id.startsWith("reference/api/") === isApi) lines.push(link);
    }
  }
  return new Response(lines.join("\n") + "\n", {
    headers: { "Content-Type": "text/plain; charset=utf-8" }
  });
};
