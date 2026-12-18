import { z } from "zod";
import {
  DocumentSourceError,
  connectionCallError,
  egressOriginOf,
  type ConnectorTypeDefinition
} from "@work-shape/catalyst-core";
import { sourceHttpTransport, type SourceHttpTransport } from "../document-source";
import { oauthSettingsSchema, staticOAuth } from "../http-api/oauth-settings";
import {
  NO_MANAGED_OAUTH_CLIENTS,
  refuseUnavailableManagedClient,
  type ManagedOAuthClients
} from "../oauth/managed-clients";
import { youtubeTarget } from "../registration";
import { createYouTubeSource, type CaptionDocument } from "./source";

export const YOUTUBE_CONNECTOR_TYPE = "youtube";

const READ_ONLY_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const oauthSchema = z
  .strictObject({
    clientId: oauthSettingsSchema.shape.clientId,
    managedClient: oauthSettingsSchema.shape.managedClient,
    scopes: z.array(z.literal(READ_ONLY_SCOPE)).length(1).default([READ_ONLY_SCOPE])
  })
  .refine(
    ({ clientId, managedClient }) => (clientId === undefined) !== (managedClient === undefined),
    {
      message: "Specify exactly one of clientId or managedClient"
    }
  );

export interface YouTubeConnectorOptions {
  /** The same formatter as the Knowledge Base Workflow import, supplied by the assembly. */
  captionDocument: CaptionDocument;
  transport?: SourceHttpTransport;
  managedClients?: ManagedOAuthClients;
}

export function createYouTubeConnectorType(
  options: YouTubeConnectorOptions
): ConnectorTypeDefinition {
  const managedClients = options.managedClients ?? NO_MANAGED_OAUTH_CLIENTS;
  const settingsSchema = z
    .strictObject({ oauth: oauthSchema.optional() })
    .superRefine((settings, context) => {
      refuseUnavailableManagedClient(managedClients, settings.oauth?.managedClient, context);
    });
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
      (settings) => {
        const { oauth } = settingsSchema.parse(settings);
        if (!oauth) return undefined;
        return {
          ...oauth,
          issuer: "https://accounts.google.com",
          authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          revocationUrl: "https://oauth2.googleapis.com/revoke",
          authorizationParams: { access_type: "offline", prompt: "consent" }
        };
      },
      managedClients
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
