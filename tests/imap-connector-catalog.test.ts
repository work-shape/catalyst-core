import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createImapConnectorType } from "@work-shape/catalyst-imap-connector";

// A changed name, description or schema asks every Connection to review the operation again.
// `answersStatusOnly` (SPC-2) changes this hash but asks for no review: it is not fingerprinted.
// The printable-text checks left the schemas as `pattern`s (OpenAI refuses `\p{…}`), a real change.
it("keeps the descriptors of the imap catalog as they were", () => {
  const catalog = JSON.stringify(createImapConnectorType().catalog);
  expect(createHash("sha256").update(catalog).digest("hex")).toBe(
    "0f39ccb6124b0fe6bdbb882ed62e061d234c4a36c5ab557e0a6a43f46d690054"
  );
});
