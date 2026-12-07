import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createImapConnectorType } from "@work-shape/catalyst-imap-connector";

// A changed name, description or schema asks every Connection to review the operation again.
// `answersStatusOnly` (SPC-2) changes this hash but asks for no review: it is not fingerprinted.
it("keeps the descriptors of the imap catalog as they were", () => {
  const catalog = JSON.stringify(createImapConnectorType().catalog);
  expect(createHash("sha256").update(catalog).digest("hex")).toBe(
    "140add43d20f1f2c7b769c4a25eaa2df1640b615a5a76afe30a89c3fd8f39b0b"
  );
});
