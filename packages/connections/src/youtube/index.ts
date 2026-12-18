import { z } from "zod";
import {
  DocumentSourceError,
  connectionCallError,
  egressOriginOf,
  type ConnectorTypeDefinition
} from "@work-shape/catalyst-core";
import { sourceHttpTransport, type SourceHttpTransport } from "../document-source";
import { oauthSettingsSchema, staticOAuth } from "../http-api/oauth-settings";
import { youtubeTarget } from "../registration";
import { createYouTubeSource, type CaptionDocument } from "./source";

export const YOUTUBE_CONNECTOR_TYPE = "youtube";

const settingsSchema = z.strictObject({
  // The instance admin supplies the OAuth client for this Connection.
  oauth: oauthSettingsSchema
    .safeExtend({ clientId: oauthSettingsSchema.shape.clientId.unwrap() })
    .optional()
});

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
    settingsSchema,
    authSchemes: ["bearer", "oauth"],
    ...staticOAuth(
      () => egressOriginOf(youtubeTarget),
      (settings) => settingsSchema.parse(settings).oauth
    ),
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
      } catch (error) {
        if (error instanceof DocumentSourceError && error.sourceCode === "unauthorized")
          return { status: "unauthorized" };
        return { status: "unavailable" };
      }
    },
    async execute() {
      throw connectionCallError("operation_unknown");
    }
  };
}
