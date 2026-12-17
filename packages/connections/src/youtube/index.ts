import { z } from "zod";
import { connectionCallError, type ConnectorTypeDefinition } from "@work-shape/catalyst-core";
import { sourceHttpTransport, type SourceHttpTransport } from "../document-source";
import { youtubeTarget } from "../registration";
import { createYouTubeSource, type CaptionDocument } from "./source";

export const YOUTUBE_CONNECTOR_TYPE = "youtube";

export interface YouTubeConnectorOptions {
  /** The same formatter as the Knowledge Base Workflow import, supplied by the assembly. */
  captionDocument: CaptionDocument;
  transport?: SourceHttpTransport;
}

export function createYouTubeConnectorType(
  options: YouTubeConnectorOptions
): ConnectorTypeDefinition {
  const source = createYouTubeSource(
    options.transport ?? sourceHttpTransport,
    options.captionDocument
  );
  return {
    type: YOUTUBE_CONNECTOR_TYPE,
    description: "YouTube playlists as synced Knowledge Base caption sources.",
    settingsSchema: z.strictObject({}),
    authSchemes: ["bearer"],
    secretFields: ["token"],
    catalog: [],
    target: () => youtubeTarget,
    limits: { callTimeoutMs: 45_000, resultMaxBytes: 16 * 1024 * 1024, maxParallelCalls: 4 },
    documentSource: source,
    form: {
      title: { en: "YouTube captions", de: "YouTube-Untertitel" },
      description: {
        en: "Sync captions you may share with all readers of the Knowledge Base.",
        de: "Synchronisiere Untertitel, die alle Leser der Wissensbasis sehen dürfen."
      },
      authScheme: "bearer",
      fields: [{ secret: true, label: { en: "Access token", de: "Zugriffstoken" } }]
    },
    async test(context) {
      try {
        await source.folders({}, context);
        return { status: "ready" };
      } catch {
        return { status: "unavailable" };
      }
    },
    async execute() {
      throw connectionCallError("operation_unknown");
    }
  };
}
