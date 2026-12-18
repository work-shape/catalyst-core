import config from "@work-shape/catalyst-quality-config";

// Only the test seam may depend on chat-ui's folder layout.
const privateChatUi = String.raw`(?:^|/)packages/chat-ui/src(?:/|$)|^@work-shape/catalyst-chat-ui/src(?:/|$)`;
const message = "Use a public chat-ui subpath or tests/support/chat-ui/.";

export default [
  ...config,
  {
    files: ["tests/**/*.{ts,tsx,mts,cts,js,mjs,cjs}"],
    ignores: ["tests/support/chat-ui/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ regex: privateChatUi, message }] }],
      // no-restricted-imports covers static imports and re-exports; cover runtime/type loads too.
      "no-restricted-syntax": [
        "error",
        ...[
          "ImportExpression > Literal.source",
          "TSImportType > Literal.source",
          "CallExpression[callee.name='require'] > Literal.arguments"
        ].map((selector) => ({
          selector: `${selector}[value=/${privateChatUi.replaceAll("/", "\\/")}/]`,
          message
        }))
      ]
    }
  },
  {
    // The sole private chat-ui test seam is allowed to cross this package boundary.
    files: ["tests/support/chat-ui/**"],
    rules: { "import-x/no-relative-packages": "off" }
  },
  {
    // The test fixture shares the synthetic transport without publishing it as a connector API.
    files: ["tests/youtube-source-fixture.ts"],
    rules: {
      "import-x/no-relative-packages": [
        "error",
        { commonjs: true, ignore: [String.raw`^\.\./packages/connections/src/youtube/synthetic$`] }
      ]
    }
  },
  {
    // One registry writes every chat-ui query key, so an invalidation names an entry instead of
    // repeating a prefix that has to match a key written elsewhere.
    files: ["packages/chat-ui/src/**/*.{ts,tsx}"],
    ignores: ["packages/chat-ui/src/shared/api/query-keys.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "Property[key.name=/^(queryKey|mutationKey)$/] ArrayExpression",
          "CallExpression[callee.property.name=/^(invalidateQueries|refetchQueries|removeQueries|cancelQueries|resetQueries|fetchQuery|prefetchQuery|ensureQueryData|getQueryData|setQueryData|getQueriesData|setQueriesData|getQueryState)$/] > ArrayExpression.arguments:first-child",
          "VariableDeclarator[id.name=/(^k|K)ey$|^scope$/] > ArrayExpression",
          "VariableDeclarator[id.name=/(^k|K)ey$|^scope$/] > TSAsExpression > ArrayExpression"
        ].map((selector) => ({
          selector,
          message:
            "Write query keys in packages/chat-ui/src/shared/api/query-keys.ts and use them through useInstance().keys."
        }))
      ]
    }
  },
  {
    rules: {
      "catalyst/retired-terms": "error",
      // Each keeps the one place a refactor made for something; the message names it.
      "catalyst/caller-presence": "error",
      "catalyst/file-type-table": "error",
      "catalyst/source-json": "error",
      "catalyst/store-binding": "error",
      "catalyst/api-error-details": "error"
    }
  },
  {
    // An audit row is written through a recorder bound to its call, which fills in the actor,
    // the correlation id and the run, and checks the payload. Only the store writes rows.
    ignores: ["packages/postgres-store/src/**"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          property: "appendAuditEvent",
          message:
            "Write audit rows through a bound recorder: auditRecorder.bind(call).record(name, entry), or stores.audit.recorder(call) inside a transaction."
        }
      ]
    }
  },
  {
    // Release tooling reuses the kit in this checkout before its package is published.
    files: ["scripts/release/check-fresh-resolution.mjs"],
    rules: { "import-x/no-relative-packages": "off" }
  },
  {
    // The rule's vocabulary and its negative fixtures must keep naming the terms they reject.
    // The tests of the migrations that brought a term in and took it out seed and read the
    // tables that name it. A moved page keeps its old address.
    files: [
      "packages/docs/astro.config.mjs",
      "packages/quality-config/retired-terms-rule.mjs",
      "tests/access-legacy-equivalence.test.ts",
      "tests/ns-retire-migration.test.ts",
      "tests/quality-collector.tooling.test.ts",
      "tests/support/quality-lint-fixtures.ts"
    ],
    rules: { "catalyst/retired-terms": "off" }
  }
];
