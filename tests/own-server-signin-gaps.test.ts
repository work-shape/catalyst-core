import { describe, expect, it } from "vitest";
import {
  OAuthPortError,
  createSdkOAuthPort,
  registrationClientName,
  type OAuthFetch
} from "@work-shape/catalyst-connections";

// Two vendors' servers an own server signs in to (connections spec, PMCP point 4): one accepts
// a registered client's name only in letters, digits, hyphens and spaces; one publishes no
// protected resource metadata and serves its authorization server metadata at its own origin,
// as the MCP specification of 2025-03-26 had it.

const SERVER = "https://mcp.example.com/v1/mcp";

/** A server that answers only the paths it is given, 404 everywhere else. */
function serving(paths: Record<string, unknown>): { fetch: OAuthFetch; asked: string[] } {
  const asked: string[] = [];
  const fetch: OAuthFetch = (input) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    const body = paths[url.pathname];
    return Promise.resolve(
      body === undefined
        ? new Response("Not Found", { status: 404 })
        : Response.json(body, { status: 200 })
    );
  };
  return { fetch, asked };
}

describe("an own server's sign-in", () => {
  it("names a registered client in letters, digits, hyphens and spaces only", () => {
    const name = registrationClientName("https://chat.example.com:8443");
    expect(name).toMatch(/^[A-Za-z0-9 -]+$/u);
    expect(name).toContain("chat-example-com-8443");
  });

  it("falls back to the server's origin where it publishes no resource metadata", async () => {
    const { fetch } = serving({
      "/.well-known/oauth-authorization-server": {
        issuer: "https://mcp.example.com",
        authorization_endpoint: "https://mcp.example.com/v1/authorize",
        token_endpoint: "https://mcp.example.com/v1/token",
        registration_endpoint: "https://mcp.example.com/v1/register",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"]
      }
    });
    await expect(
      createSdkOAuthPort().discoverResource({ resourceUrl: SERVER, originFallback: true, fetch })
    ).resolves.toEqual({ resource: SERVER, authorizationServers: ["https://mcp.example.com"] });
  });

  it("does not fall back where the resource metadata failed for another reason", async () => {
    const { fetch } = serving({
      "/.well-known/oauth-authorization-server": {
        issuer: "https://mcp.example.com",
        authorization_endpoint: "https://mcp.example.com/v1/authorize",
        token_endpoint: "https://mcp.example.com/v1/token",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"]
      }
    });
    const failing: OAuthFetch = (input, init) =>
      new URL(String(input)).pathname.startsWith("/.well-known/oauth-protected-resource")
        ? Promise.resolve(new Response("Bad Gateway", { status: 502 }))
        : fetch(input, init);
    const refusal = await createSdkOAuthPort()
      .discoverResource({ resourceUrl: SERVER, originFallback: true, fetch: failing })
      .catch((error: unknown) => error);
    expect(refusal instanceof OAuthPortError ? refusal.failure : refusal).toBe(
      "no_resource_metadata"
    );
  });

  it("finds no sign-in where the origin serves no authorization server either", async () => {
    const { fetch } = serving({});
    const refusal = await createSdkOAuthPort()
      .discoverResource({ resourceUrl: SERVER, originFallback: true, fetch })
      .catch((error: unknown) => error);
    expect(refusal instanceof OAuthPortError ? refusal.failure : refusal).toBe(
      "no_resource_metadata"
    );
  });
});
