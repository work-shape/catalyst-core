import type { SafeConfig } from "@work-shape/catalyst-api-client";
import { OPERATION_EFFECTS } from "@work-shape/catalyst-core";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useMyConnectionsForToolCalls } from "../../shared/api/personal-connections";
import { useEmbeddedSession } from "../../shared/embedded-session";
import {
  connectionCategory,
  connectionNameOfTool,
  type ConnectionFacts
} from "../../shared/connection-facts";

/** What a tool call of a Connection touched, as the conversation says it. */
export interface ConnectionToolSubject {
  connection: ConnectionFacts;
  /** The Connector type, for the words of an operation the interface knows. */
  connectorType?: string;
  /** Whether the call reads or changes. Unknown for a tool no listed agent holds any more. */
  effect?: (typeof OPERATION_EFFECTS)[number];
}

/** Of an agent, only the Connections its tools reach are read. */
type Agents = readonly Pick<SafeConfig["agents"][number], "connections">[];

const ToolSubjectsContext = createContext<ReadonlyMap<string, ConnectionToolSubject>>(new Map());

/**
 * Tells the tool calls below it what they touch: the Connections the listed agents' tools
 * reach, by tool name, as the instance names them for those agents, and the person's own
 * Connections, which reach their runs without an agent listing them.
 */
export function ToolSubjectsProvider({
  agents,
  ownConnections = true,
  children
}: {
  agents: Agents;
  /** False while the instance has the Module `connections` off: nobody has one to ask for. */
  ownConnections?: boolean;
  children: ReactNode;
}) {
  // An embedding host's session has no own Connections to ask for.
  const embedded = useEmbeddedSession();
  const mine = useMyConnectionsForToolCalls(ownConnections && !embedded);
  const subjects = useMemo(() => {
    const byToolName = new Map<string, ConnectionToolSubject>();
    const connections = [
      ...agents.flatMap((agent) => agent.connections ?? []),
      ...(mine ?? []).map((own) => ({ ...own, tools: own.tools ?? [] }))
    ];
    for (const { name, title, service, connectorType, tools } of connections) {
      const connection = { name, title, service, category: connectionCategory(connectorType) };
      for (const tool of tools) {
        if (byToolName.has(tool.toolName)) continue;
        byToolName.set(tool.toolName, { connection, connectorType, effect: tool.effect });
      }
    }
    return byToolName;
  }, [agents, mine]);
  return <ToolSubjectsContext value={subjects}>{children}</ToolSubjectsContext>;
}

/**
 * What a tool call touched, where the tool is an operation of a Connection. A Connection the
 * instance no longer names for an agent is still told apart by the tool's name: it shows the
 * generic Connection icon and the Connection's id.
 */
export function useConnectionToolSubject(toolName: string): ConnectionToolSubject | undefined {
  const subjects = useContext(ToolSubjectsContext);
  const name = connectionNameOfTool(toolName);
  if (name === undefined) {
    return undefined;
  }
  return subjects.get(toolName) ?? { connection: { name, title: name } };
}
