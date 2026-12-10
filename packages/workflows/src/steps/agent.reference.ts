import { AGENT_OUTPUT_SCHEMA_KEYS } from "../agent-schema";
import type { StepReference } from "./module";

const keys = AGENT_OUTPUT_SCHEMA_KEYS.map((key) => `\`${key}\``).join(", ");

/** What the authoring skill says of a `agent` step. */
export const agentReference = {
  does: "Runs an AI step as the Workflow principal, with the Workflow tools, on the binding `model` names or the instance default model. It validates JSON output and allows one repair turn without tools. Confirmation fails with confirmation_unattended, except for a call of a `tools` entry `{ operation, within: { ref: { step: <trigger>, path: input.<subject>.id } } }` in a Workflow started only by its `connector_event` trigger: publishing that entry confirms the call, which then acts only inside the container that started the run. A run its event did not start (by hand, or run again) gets no grant: the call fails with outside_run_container. A loop's continueAsNew.position may not be the field the grant reads. Approval pauses the run.",
  fields: {
    instructions: "What the agent should do with its input and return as JSON.",
    input:
      "A mapping onto inputSchema. A dataset is refused unless `workspace: true`, where the agent reads it as a file.",
    model:
      "Optional. The id of a model binding agents may select on the instance, such as a small model for sorting or extraction; leave it out for the instance default. Any other id is refused at save and publish with model_not_available.",
    agent:
      "Optional. The name of a published agent of the instance or of the Workflow's workspace. The step then runs that agent's live revision: its instructions come first and this step's file is the task, its skills are listed and readable (and under /skills/<name> in the workspace), and its model is used unless `model` names one. Its own tools are not added: the step has the Workflow's `tools`. Publishing refuses an agent that does not exist or that the Workflow's account may not use.",
    workspace:
      "Optional, `true` or left out. The agent then works like a developer in a sandbox without network: its input is under /workspace/in/ (input.json, each dataset as JSON Lines, each long text and run file as a file), it has workspace.exec (Bash, Python), read_file, write_file, edit_file and list_files to inspect, parse, check and try again, and a dataset field of outputSchema (`type: dataset` with `row`) is answered with `{ path }` of a JSON Lines file it wrote. Use it where a fixed `code` step cannot know the shape of what comes in, such as odd tables in documents.",
    profile:
      "Optional, with `workspace: true` only. The execution profile its box runs in, by name: what the box may use and which hosts it reaches through its proxy (an instance admin sets profiles up). Left out, the box runs in `standard`, without network. Publishing a Workflow whose step names a profile with network shows those hosts in the publish question.",
    inputSchema: "The JSON Schema of its mapped input.",
    outputSchema: `An object, array, string, number or boolean schema with named properties, required fields and enums; no references or recursion. Use only the keys ${keys} at every level: \`minItems\`, \`maxItems\`, \`minLength\`, \`format\`, \`pattern\`, \`anyOf\`, \`oneOf\`, \`const\`, \`default\` and \`$ref\` are refused, so say a bound or a format in \`description\` and check it in a later step. When the Workflow's result is shown in an App, return each thing the App shows as its own field (priorities, decisions, changes, sources and the like, with lists as \`type: array\`), not one text: the App lays out fields, it cannot take prose apart.`
  }
} satisfies StepReference<"agent">;
