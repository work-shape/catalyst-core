import { z } from "zod";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True for an origin a browser may be sent back to: `https`, or `http` on a loopback host
 * for local development. Only the origin counts; a path, query, fragment or user part is refused
 * so the redirect URI built on it is one fixed string.
 */
function isPublicOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return false;
  if (url.search !== "" || url.hash !== "") return false;
  if (url.pathname !== "/" && url.pathname !== "") return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
}

/**
 * Facts about where the instance is reached. `publicUrl` is the origin a person's browser opens
 * the instance on; an OAuth sign-in for a Connection sends the provider back to the instance's
 * one callback, `<publicUrl>/api/v1/connections/oauth/callback` (a client registered by DCR
 * keeps `<publicUrl>/api/v1/connections/<name>/oauth/callback`). Without it, Connect is refused.
 */
export const instanceConfigSchema = z
  .object({
    publicUrl: z
      .string()
      .refine(isPublicOrigin, {
        message:
          "instance.publicUrl is an origin such as 'https://chat.example.test' ('http' only for localhost), without a path"
      })
      .transform((value) => new URL(value).origin)
      .optional(),
    /**
     * The instance holds a customer's production data, or copies of it (a staging instance
     * does). Then a box with network runs only on a separate sandbox host,
     * `infrastructure.sandbox.endpoint`, and the development switch
     * `allowNetworkWithoutSandboxedRuntime` is refused (agent-workspace.md, Where boxes run).
     * Required, true or false, where the module `agentWorkspaces` runs boxes on Docker: the
     * gates for production data must never be off by default. Absent elsewhere it means false.
     */
    holdsProductionData: z.boolean().optional()
  })
  .default({});
