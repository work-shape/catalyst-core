import type { AreaRecord } from "@work-shape/catalyst-frame";
import type { WorkspaceRoute } from "./workspace-route";

// A chat about a record of a business module (ADR-0036): which one, as one value to compare.

export function recordKey({ module, type, id }: AreaRecord): string {
  return JSON.stringify([module, type, id]);
}

/** The record the page of a route shows, where its area names one. */
export function routeRecord(route: WorkspaceRoute): AreaRecord | undefined {
  return route.kind === "business-page" ? route.record : undefined;
}
