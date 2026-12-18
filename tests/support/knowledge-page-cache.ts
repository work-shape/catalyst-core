import { expect } from "vitest";
import { StoreBackedAuditRecorder } from "@work-shape/catalyst-core";
import { clientInstanceId } from "./data-store-instance";
import { knowledgePublisher, type useKnowledgeSync } from "./knowledge-sync";

export type World = Awaited<ReturnType<ReturnType<typeof useKnowledgeSync>["setup"]>>;

/** Puts the files, syncs them, and answers each one's document id by file name. */
export async function synced(world: World, files: Record<string, string>) {
  const items: Record<string, string> = {};
  for (const [name, text] of Object.entries(files))
    items[name] = world.world.put({
      folderId: "folder",
      name,
      mime: "text/plain",
      bytes: new TextEncoder().encode(text)
    });
  await world.drain(await world.sync());
  const rows = await world.sql`select d.id, i.name, i.item_id from catalyst_kb.documents d
    join catalyst_kb.source_items i on i.id = d.source_item_id`;
  const ids: Record<string, string> = {};
  for (const row of rows) ids[String(row.name)] = String(row.id);
  expect(
    await world.platform`select distinct status from managed_files where owner_id=${world.record.id}`
  ).toEqual([{ status: "released" }]);
  return { ids, items };
}

export function reader(world: World) {
  return new StoreBackedAuditRecorder({
    clientInstanceId,
    store: world.instance.stores.audit
  }).bind({
    actor: knowledgePublisher,
    correlationId: "corr_page"
  });
}
