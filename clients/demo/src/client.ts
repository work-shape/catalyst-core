import { sampleResultShapers } from "./result-shapers";
import {
  defineClientInstance,
  loadCatalogueEntries,
  youtubeConnectorType
} from "@work-shape/catalyst-client-assembly";
import { demoTools } from "../tools";

export default defineClientInstance({
  knowledgeWorker: "separate",
  rootDir: new URL("..", import.meta.url),
  resultShapers: sampleResultShapers,
  tools: demoTools,
  connectorTypes: [youtubeConnectorType()],
  // The demo's sample entry; config/app.yaml offers it under catalogue.entries.
  catalogue: loadCatalogueEntries(new URL("../catalogue", import.meta.url))
});
