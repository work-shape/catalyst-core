import type {
  ClientInstanceId,
  ConfigAssetStore,
  ConnectorTypeRegistry,
  LocaleCode
} from "@work-shape/catalyst-core";
import type { AddresseeNames } from "@work-shape/catalyst-server";
import { indexWorkflowSteps } from "@work-shape/catalyst-workflows";
import { createWorkflowAssetDefinitions } from "./workflow-assets";
import { withinLine } from "./workflow-publish-question";
import { workflowWithinTexts } from "./workflow-within";

// The publish review of an agent (AW-3): the published Workflows whose agent steps name it run
// its next live revision without anybody watching, some with changing calls their publish
// confirmed inside the container that started the run. The reader is told them before the
// agent changes under them.

const PAGE = 200;

const COPY: Record<LocaleCode, { runs(workflow: string): string; hidden(count: number): string }> =
  {
    en: {
      runs: (workflow) => `The Workflow “${workflow}” runs this agent unattended.`,
      hidden: (count) =>
        count === 1
          ? "One Workflow you may not read runs this agent unattended."
          : `${count} Workflows you may not read run this agent unattended.`
    },
    de: {
      runs: (workflow) => `Der Workflow „${workflow}“ führt diesen Agenten unbeaufsichtigt aus.`,
      hidden: (count) =>
        count === 1
          ? "Ein Workflow, den du nicht lesen darfst, führt diesen Agenten unbeaufsichtigt aus."
          : `${count} Workflows, die du nicht lesen darfst, führen diesen Agenten unbeaufsichtigt aus.`
    }
  };

/**
 * The lines of an agent's publish question: each published Workflow that names `agent` in an
 * agent step, by the title its reader may be told, with what its `within` grants let it do.
 * One that the reader may neither read nor use is counted, not named. It reads every published
 * Workflow of the instance a page at a time, as no stored index says which Workflows name an
 * agent: bounded by their number, asked once per agent publish. Should an instance publish
 * thousands, an index of named agents kept at Workflow publish replaces this scan.
 */
export async function agentPublishQuestion(input: {
  clientInstanceId: ClientInstanceId;
  configAssets: Pick<ConfigAssetStore, "getConfigAsset" | "listPublishedConfigAssets">;
  connectorTypes: ConnectorTypeRegistry | undefined;
  agent: string;
  locale: LocaleCode;
  names: AddresseeNames;
}): Promise<string[]> {
  const { clientInstanceId, configAssets, locale } = input;
  const definitions = createWorkflowAssetDefinitions({ clientInstanceId, configAssets });
  const lines: string[] = [];
  let hidden = 0;
  let after: string | undefined;
  for (;;) {
    const page = await definitions.published({
      limit: PAGE,
      ...(after === undefined ? {} : { after: [after] })
    });
    for (const workflow of page) {
      if (!workflow.definition.ok) continue;
      const { manifest } = workflow.definition;
      const names = [...indexWorkflowSteps(manifest).values()].some(
        ({ step }) => step.type === "agent" && step.agent === input.agent
      );
      if (!names) continue;
      const title = await input.names.asset?.("workflow", workflow.id);
      if (title === undefined) {
        hidden += 1;
        continue;
      }
      lines.push(COPY[locale].runs(title.replace(/[\s\p{Cc}]+/gu, " ").trim()));
      const within = await workflowWithinTexts(
        configAssets,
        clientInstanceId,
        manifest,
        input.connectorTypes
      );
      lines.push(...withinLine(within, locale));
    }
    if (page.length < PAGE) break;
    after = page.at(-1)?.id;
  }
  return hidden > 0 ? [...lines, COPY[locale].hidden(hidden)] : lines;
}
