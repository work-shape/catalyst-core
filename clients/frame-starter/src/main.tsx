import { renderStandaloneChatApp } from "@work-shape/catalyst-chat-ui/shell";
import { worklistArea } from "./area";
import "./styles.css";

// The dev server answers for the instance; see sample-instance.ts.
renderStandaloneChatApp({ apiBaseUrl: window.location.origin, areas: [worklistArea] });
