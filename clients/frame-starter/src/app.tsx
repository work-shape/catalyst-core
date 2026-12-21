import type { ComponentType } from "react";
import { defineCatalystApp, type CatalystPageProps } from "@work-shape/catalyst-frame";
import { Chat } from "./Chat";
import { Guide } from "./Guide";
import { Knowledge } from "./Knowledge";
import { labels } from "./labels";
import { Worklist } from "./Worklist";

// ?chat=off must come before the hash, e.g. /?chat=off#/worklist.
export const chatEnabled = new URLSearchParams(window.location.search).get("chat") !== "off";

export const app = defineCatalystApp<ComponentType<CatalystPageProps>>({
  id: "werkbank",
  name: labels.app.name,
  pages: [
    { path: "/worklist", label: labels.nav.worklist, component: Worklist },
    ...(chatEnabled ? [{ path: "/chat", label: labels.nav.chat, component: Chat }] : []),
    { path: "/knowledge", label: labels.nav.knowledge, component: Knowledge },
    { path: "/guide", label: labels.nav.guide, component: Guide }
  ]
});
