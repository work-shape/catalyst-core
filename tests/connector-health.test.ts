import { describe, expect, it } from "vitest";
import {
  connectionHealthAfter,
  type ConnectorFailure,
  type ConnectorPurpose
} from "@work-shape/catalyst-connections";

// The one rule for what a failed invocation of a Connector type says about the Connection's
// health, the same for a call, a test, a probe, a discovery and a source. `undefined` leaves
// the health as it is.

const ALL: readonly ConnectorPurpose[] = ["call", "test", "probe", "discover", "source"];
const WORK: readonly ConnectorPurpose[] = ["call", "discover", "source"];
const TESTS: readonly ConnectorPurpose[] = ["test", "probe"];

const cases: [ConnectorFailure | undefined, readonly ConnectorPurpose[], string | undefined][] = [
  ["secret_unreadable", ALL, "secret_unreadable"],
  ["connection_not_configured", ALL, "needs_configuration"],
  ["connection_not_connected", ALL, "needs_configuration"],
  ["oauth_required", TESTS, "needs_configuration"],
  ["token_required", TESTS, "needs_configuration"],
  ["upstream_unauthorized", ALL, "failed"],
  ["connection_needs_reconnect", ALL, "failed"],
  ["connection_unavailable", ALL, "failed"],
  ["connection_disabled", ALL, undefined],
  ["person_context_unmapped", ALL, undefined],
  ["personal_connection_context", ALL, undefined],
  ["upstream_timeout", WORK, undefined],
  ["upstream_timeout", TESTS, "failed"],
  ["egress_denied", WORK, undefined],
  ["egress_denied", TESTS, "failed"],
  ["upstream_error", WORK, undefined],
  ["unauthorized", TESTS, "failed"],
  [undefined, WORK, undefined],
  [undefined, TESTS, "failed"]
];

describe("the health a failed invocation leaves", () => {
  it("is the same for a reason whatever was asked, and only a test or probe fails on anything", () => {
    for (const [failure, purposes, health] of cases) {
      for (const purpose of purposes) {
        expect({ purpose, failure, health: connectionHealthAfter(purpose, failure) }).toEqual({
          purpose,
          failure,
          health
        });
      }
    }
  });
});
