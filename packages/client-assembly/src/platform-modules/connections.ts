import { defineModule } from "@work-shape/catalyst-core";
import {
  CONNECTION_CONNECT_MINE_TOOL_NAME,
  CONNECTION_DRAFT_TOOL_NAME,
  CONNECTION_OFFER_TOOL_NAME,
  CONNECTION_PROPOSE_TOOL_NAME
} from "@work-shape/catalyst-tool-execution";

/**
 * Connections: the asset kind that holds the access to an outside system, and its list in
 * Build. Off, the kind does not exist on the instance: no call reads, lists or writes one and
 * no right on one is handed out, and no discovery runs. What the store holds stays and is
 * inactive.
 */
export const connectionsModule = defineModule({
  name: "connections",
  operations: [
    "connections.mine",
    "connections.set_in_my_chats",
    "connections.set_in_shared_chats",
    "connections.shared_chat_limits",
    "connections.set_shared_chat_limit",
    "connections.people",
    "connections.revoke_person",
    "connections.get",
    "connections.access",
    "connections.test",
    "connections.set_secret",
    "connections.set_test_credential",
    "connections.set_own_secret",
    "connections.set_oauth_app",
    "connections.remove_test_credential",
    "connections.discover",
    "connections.source_folders",
    "connections.oauth_start",
    "connections.oauth_sign_in",
    "connections.oauth_complete",
    "connections.oauth_complete_connection",
    "connections.disconnect",
    "connections.person_context",
    "connections.set_person_context",
    "connections.list_tools",
    "connections.connector_types"
  ],
  kinds: ["connection"],
  // The agent's proposal of a new Connection and its draft of a REST API's tools check them
  // against the instance's Connector types; its offer of a Connection's tools to an agent is a
  // card the person confirms; any agent shows the person the Connect card of what they may
  // connect themself (CHAT-CONN-3).
  tools: [
    CONNECTION_PROPOSE_TOOL_NAME,
    CONNECTION_DRAFT_TOOL_NAME,
    CONNECTION_OFFER_TOOL_NAME,
    CONNECTION_CONNECT_MINE_TOOL_NAME
  ],
  jobKinds: [
    "connection.discover",
    "connection.discover_personal",
    "connection_setup_sessions.sweep",
    "connection_bindings.keep_alive"
  ],
  ui: ["build.connections"]
});
