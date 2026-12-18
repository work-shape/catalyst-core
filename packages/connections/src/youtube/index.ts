import { z } from "zod";
import {
  DocumentSourceError,
  connectionCallError,
  egressOriginOf,
  type ConnectorTypeDefinition
} from "@work-shape/catalyst-core";
import { sourceHttpTransport, type SourceHttpTransport } from "../document-source";
import { oauthSettingsSchema, staticOAuth } from "../http-api/oauth-settings";
import { youtubeOAuth, youtubeTarget } from "../registration";
import { createYouTubeSource, type CaptionDocument } from "./source";

export const YOUTUBE_CONNECTOR_TYPE = "youtube";

const READ_ONLY_SCOPE = youtubeOAuth.readOnlyScope;
const oauthSchema = z.strictObject({
  clientId: oauthSettingsSchema.shape.clientId.unwrap(),
  scopes: z.array(z.literal(READ_ONLY_SCOPE)).length(1).default([READ_ONLY_SCOPE])
});
const settingsSchema = z.strictObject({ oauth: oauthSchema.optional() });

export interface YouTubeConnectorOptions {
  /** The same formatter as the Knowledge Base Workflow import, supplied by the assembly. */
  captionDocument: CaptionDocument;
  transport?: SourceHttpTransport;
  now?: () => number;
}

export function createYouTubeConnectorType(
  options: YouTubeConnectorOptions
): ConnectorTypeDefinition {
  const source = createYouTubeSource(
    options.transport ?? sourceHttpTransport,
    options.captionDocument,
    options.now ?? Date.now
  );
  return {
    type: YOUTUBE_CONNECTOR_TYPE,
    description: "YouTube playlists as synced Knowledge Base caption sources.",
    settingsSchema,
    authSchemes: ["bearer", "oauth"],
    ...staticOAuth(
      () => egressOriginOf(youtubeTarget),
      (settings) => {
        const oauth = settingsSchema.safeParse(settings).data?.oauth;
        if (!oauth) return undefined;
        return {
          ...oauth,
          issuer: youtubeOAuth.issuer,
          authorizationUrl: youtubeOAuth.authorizationUrl,
          tokenUrl: youtubeOAuth.tokenUrl,
          revocationUrl: youtubeOAuth.revocationUrl,
          authorizationParams: { access_type: "offline", prompt: "consent" }
        };
      }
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

export { youtubeTarget };
export {
  createSyntheticYouTubeConnectorType,
  SYNTHETIC_YOUTUBE_CONNECTOR_TYPE,
  syntheticYouTubeTarget
} from "./synthetic";
