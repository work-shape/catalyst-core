import { storesPendingWith } from "../apps/app-closure";
import type { AssetKindReads } from "../types";
import { appCallersByWorkflow } from "./app-callers";
import { workflowCallers } from "./workflow-callers";
import { workflowStepFacts } from "./workflow-step-facts";
import { workflowConnectorEventState } from "./connector-event-state";

/**
 * What reads of a Workflow answer beside every kind's: the Apps and Workflows that start it,
 * what each step does, and the Data Store drafts one Publish of it publishes with it.
 */
export const WORKFLOW_ASSET_READS: AssetKindReads = {
  // The Apps that start each Workflow of the page, from one pass over the Apps.
  async listPage({ options, call, records }) {
    const appCallers =
      records.length > 0 ? await appCallersByWorkflow(options, call.access) : undefined;
    return {
      entry: (record) => {
        const callers = appCallers?.get(record.name);
        return callers === undefined || callers.length === 0 ? {} : { appCallers: callers };
      }
    };
  },
  async detail({ options, call, kind, asset, config, publishedOnly, allowed }) {
    const stepFacts = await workflowStepFacts(
      options,
      config,
      asset.name,
      call.access,
      // The zone and the next due time both of the published revision, which is what runs.
      (asset.publishedConfig ? kind.readSchedule?.(asset.publishedConfig) : undefined) ?? {
        timeZone: options.config.clientInstance.timeZone ?? "UTC"
      }
    );
    // The Data Store drafts one Publish of the Workflow publishes with it, for who may (LIVE-2).
    const publishDataStores =
      !publishedOnly && allowed.includes("publish")
        ? await storesPendingWith(
            options,
            { kind: kind.kind, scope: asset.scope, config },
            call.access
          )
        : undefined;
    return {
      stepFacts,
      connectorEventWatches: await workflowConnectorEventState(
        options.stores,
        options.clientInstanceId,
        asset.id
      ),
      workflowCallers: await workflowCallers(options, asset.name, call.access),
      appCallers: (await appCallersByWorkflow(options, call.access)).get(asset.name) ?? [],
      ...(publishDataStores?.length ? { publishDataStores } : {})
    };
  }
};
