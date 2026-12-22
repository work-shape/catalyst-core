import { defineArea } from "@work-shape/catalyst-frame";
import { ListChecks } from "lucide-react";
import { Worklist, WorkItem } from "./worklist";

/** What a business module exports: the row in the sidebar and the pages behind it. */
export const worklistArea = defineArea({
  id: "worklist",
  labels: { de: "Arbeitsliste", en: "Worklist" },
  icon: ListChecks,
  // Switched as `modules.worklist.enabled` in the release config of an instance.
  module: "worklist",
  pages: [
    { path: "/", component: Worklist },
    // "Chat" beside an item is about that item.
    { path: "/items/:id", component: WorkItem, record: { type: "item", id: ":id" } }
  ]
});
