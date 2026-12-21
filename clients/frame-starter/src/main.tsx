import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createPageRegistry } from "@work-shape/catalyst-frame";
import { app } from "./app";
import { labels, language } from "./labels";
import { PreviewHost } from "./PreviewHost";
import "./styles.css";

document.documentElement.lang = language;
document.title = labels.app.name;

// Start page: second argument. An empty hash opens it.
const registry = createPageRegistry([app], "/worklist");
const user = { id: "local-preview", displayName: labels.user.displayName };

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <PreviewHost registry={registry} appName={app.name} user={user} />
  </StrictMode>
);
