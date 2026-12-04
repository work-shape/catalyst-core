import { describe, expect, it } from "vitest";
import {
  asApiCredentialId,
  asClientInstanceId,
  asPersonWithoutKey,
  asServicePrincipalId,
  callerPresence,
  servicePrincipalAsRunUser,
  type ActingServicePrincipal,
  type AuthenticatedUser
} from "@work-shape/catalyst-core";

const clientInstanceId = asClientInstanceId("demo-local");
const person: AuthenticatedUser = {
  id: "mara",
  externalUserId: "mara",
  displayLabel: "Mara",
  roles: ["user"],
  permissionRefs: [],
  clientInstanceId,
  authSource: "development"
};
const keyActor = {
  kind: "api_key",
  id: asApiCredentialId("key_1"),
  displayLabel: "laptop",
  authSource: "personal-api-key"
} as const;
const principal: ActingServicePrincipal = {
  kind: "service",
  id: asServicePrincipalId("sp_1"),
  credentialId: asApiCredentialId("cred_1"),
  displayLabel: "Importer",
  permissionRefs: [],
  permissions: [],
  clientInstanceId,
  authSource: "service",
  scopes: []
};

describe("callerPresence", () => {
  it("reads who stands behind a call, either mark of a key making it the key's", () => {
    expect(callerPresence(person)).toBe("person");
    expect(callerPresence({ ...person, delegatedActor: keyActor, keyScopes: ["chat.use"] })).toBe(
      "personal_key"
    );
    // A worker's actor rebuilt with the key's scopes, and an Inbox confirmation without them.
    expect(callerPresence({ ...person, keyScopes: [] })).toBe("personal_key");
    expect(callerPresence({ ...person, delegatedActor: keyActor })).toBe("personal_key");
    expect(
      callerPresence({
        ...person,
        delegatedActor: { kind: "service_principal", id: "host", authSource: "session-token" }
      })
    ).toBe("delegated");
    expect(callerPresence(principal)).toBe("service");
    expect(callerPresence(servicePrincipalAsRunUser(principal))).toBe("service");

    const withoutKey = asPersonWithoutKey({
      ...person,
      delegatedActor: keyActor,
      keyScopes: ["chat.use"]
    });
    expect("keyScopes" in withoutKey).toBe(false);
    expect(withoutKey.delegatedActor).toEqual(keyActor);
  });
});
