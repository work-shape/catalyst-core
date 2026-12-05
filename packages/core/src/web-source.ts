import type { messageCitationSchema, webSourceSchema } from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import { WEB_SOURCE_PROVIDERS } from "@work-shape/catalyst-asset-schemas";
export type WebSourceProvider = (typeof WEB_SOURCE_PROVIDERS)[number];

export type WebSource = z.infer<typeof webSourceSchema>;

export type MessageCitation = z.infer<typeof messageCitationSchema>;
