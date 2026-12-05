import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createImapConnectorType } from "@work-shape/catalyst-imap-connector";

// A changed name, description or schema asks every Connection to review the operation again.
it("keeps the descriptors of the imap catalog as they were", () => {
  const catalog = JSON.stringify(createImapConnectorType().catalog);
  expect(createHash("sha256").update(catalog).digest("hex")).toBe(
    "40df3fb3c26c78a743eccee725a50d163c89ac64ea2bdd6aec2a7da64a467ff4"
  );
});
