import { source } from "./quality-project";

// Each entry owns all of that rule's existing negative fixtures, including bypasses.
const expected = [
  `@typescript-eslint/no-floating-promises ${source}/floating.ts`,
  `@typescript-eslint/no-misused-promises ${source}/misused.ts`,
  `@typescript-eslint/return-await ${source}/return-await.ts`,
  `@typescript-eslint/no-non-null-assertion ${source}/non-null.ts`,
  `@typescript-eslint/no-explicit-any ${source}/any.ts`,
  `@typescript-eslint/no-explicit-any ${source}/any-module.mts`,
  `@typescript-eslint/no-unsafe-type-assertion ${source}/unsafe-assertion.ts`,
  `@typescript-eslint/no-unnecessary-type-assertion ${source}/unnecessary-assertion.ts`,
  `@typescript-eslint/ban-ts-comment ${source}/ts-comment.ts`,
  `eslint/inline-config ${source}/inline-config.ts`,
  `no-debugger ${source}/warned.ts`,
  `catalyst/sql-boundary ${source}/sql-import.ts`,
  `catalyst/sql-boundary ${source}/sql-dynamic.ts`,
  `catalyst/sql-boundary ${source}/sql-require.cjs`,
  `catalyst/sql-boundary ${source}/sql-export.ts`,
  `catalyst/sql-boundary ${source}/sql-import-type.ts`,
  `import-x/no-unresolved ${source}/sql-dynamic.ts`,
  `import-x/no-unresolved ${source}/sql-require.cjs`,
  `import-x/no-unresolved ${source}/sql-export.ts`,
  `catalyst/logger-boundary ${source}/logger-interface.ts`,
  `catalyst/console-boundary ${source}/console-member.ts`,
  `catalyst/console-boundary ${source}/console-destructured.ts`,
  `catalyst/console-boundary ${source}/console-alias.ts`,
  `catalyst/console-boundary ${source}/console-host.ts`,
  `catalyst/console-boundary ${source}/global-console.ts`,
  `catalyst/env-boundary ${source}/global-env.ts`,
  `catalyst/fetch-boundary ${source}/global-fetch.ts`,
  `catalyst/host-object-boundary ${source}/global-alias.ts`,
  `catalyst/env-boundary ${source}/env-member.ts`,
  `catalyst/env-boundary ${source}/env-computed.ts`,
  `catalyst/env-boundary ${source}/env-destructured.ts`,
  `catalyst/env-boundary ${source}/env-import.ts`,
  `catalyst/env-boundary ${source}/env-named-import.ts`,
  `catalyst/env-boundary ${source}/env-require.cjs`,
  `catalyst/env-boundary ${source}/env-alias.ts`,
  `catalyst/env-boundary ${source}/env-host.ts`,
  `catalyst/fetch-boundary ${source}/fetch-call.ts`,
  `catalyst/fetch-boundary ${source}/fetch-alias.ts`,
  `catalyst/fetch-boundary ${source}/fetch-member.ts`,
  `catalyst/fetch-boundary ${source}/fetch-destructured.ts`,
  `catalyst/adapter-import ${source}/adapter-import.ts`,
  `catalyst/adapter-import ${source}/adapter-export.ts`,
  `catalyst/adapter-import ${source}/adapter-dynamic.ts`,
  `catalyst/adapter-import ${source}/lib/adapter-type.ts`,
  `catalyst/host-object-boundary ${source}/host-alias.ts`,
  `catalyst/host-object-boundary ${source}/host-nested.ts`,
  `catalyst/host-object-boundary ${source}/host-computed.ts`,
  `import-x/no-unresolved ${source}/deep-import.ts`,
  `import-x/no-unresolved ${source}/deep-dynamic-import.ts`,
  `import-x/no-unresolved ${source}/deep-require.cjs`,
  `import-x/no-relative-packages ${source}/relative-file.ts`,
  `import-x/no-relative-packages ${source}/relative-package.ts`,
  `import-x/no-relative-packages ${source}/relative-require.cjs`,
  `catalyst/module-cycle ${source}/cycle-a.ts`,
  `catalyst/module-cycle ${source}/cycle-b.ts`,
  `catalyst/literal-text ${source}/screens/text.tsx`,
  `catalyst/literal-text ${source}/screens/expression.tsx`,
  `catalyst/literal-text ${source}/screens/condition.tsx`,
  `catalyst/literal-text ${source}/screens/fallback.tsx`,
  `catalyst/literal-text ${source}/screens/template.tsx`,
  `catalyst/literal-text ${source}/screens/aria-label.tsx`,
  `catalyst/literal-text ${source}/screens/title.tsx`,
  `catalyst/literal-text ${source}/screens/placeholder.tsx`,
  `catalyst/literal-text ${source}/screens/alt.tsx`,
  `catalyst/literal-text ${source}/screens/aria-description.tsx`,
  `catalyst/literal-text ${source}/screens/aria-roledescription.tsx`,
  `catalyst/literal-text ${source}/screens/concatenation.tsx`,
  `catalyst/literal-text ${source}/screens/typed.tsx`,
  `catalyst/literal-text ${source}/screens/typed.tsx`,
  `catalyst/literal-text ${source}/screens/asserted.tsx`,
  `@typescript-eslint/no-non-null-assertion ${source}/screens/asserted.tsx`,
  `@typescript-eslint/no-unnecessary-type-assertion ${source}/screens/asserted.tsx`,
  `catalyst/route-registration ${source}/route-direct.ts`,
  `catalyst/route-registration ${source}/route-options.ts`,
  `catalyst/route-registration ${source}/route-alias.ts`,
  `catalyst/route-registration ${source}/route-destructured.ts`,
  `catalyst/route-registration ${source}/route-computed.ts`,
  `catalyst/route-registration ${source}/route-renamed.ts`,
  "catalyst/route-registration packages/server/src/routes/better-auth-routes.ts",
  "catalyst/route-registration packages/document-worker/src/index.ts",
  "catalyst/route-registration packages/document-worker/src/index.ts",
  `catalyst/job-executor-boundary ${source}/claim-query.ts`,
  `catalyst/job-executor-boundary ${source}/claim-text.ts`,
  `catalyst/job-executor-boundary ${source}/claim-option.ts`,
  `catalyst/job-executor-boundary ${source}/interval.ts`,
  `catalyst/job-executor-boundary ${source}/interval-host.ts`,
  `catalyst/job-executor-boundary ${source}/interval-alias.ts`,
  "catalyst/job-executor-boundary packages/postgres-store/src/postgres-artifact-preview-operations.ts",
  "catalyst/job-executor-boundary packages/postgres-store/src/postgres-artifact-preview-operations.ts",
  "catalyst/job-executor-boundary packages/postgres-store/src/postgres-file-store.ts",
  "catalyst/job-executor-boundary packages/tool-execution/src/artifact-preview-worker.ts",
  "catalyst/job-executor-boundary packages/tool-execution/src/workspace-command-worker.ts",
  "catalyst/job-executor-boundary packages/postgres-store/src/postgres-execution-workspace-operations.ts",
  "catalyst/job-executor-boundary packages/postgres-store/src/postgres-execution-workspace-operations.ts",
  "catalyst/job-executor-boundary packages/agent-runtime/src/agent-run-worker.ts",
  "catalyst/job-executor-boundary packages/agent-runtime/src/agent-run-worker.ts",
  "catalyst/job-executor-boundary packages/agent-runtime/src/agent-run-worker.ts",
  "catalyst/job-executor-boundary packages/agent-runtime/src/agent-run-worker.ts",
  "catalyst/workspace-command-boundary packages/tool-execution/src/workspace-tools/queue-member.ts",
  "catalyst/workspace-command-boundary packages/tool-execution/src/workspace-tools/queue-destructured.ts",
  "catalyst/gateway-boundary packages/model-provider/src/adapter-call.ts",
  "catalyst/gateway-boundary packages/model-provider/src/adapter-destructured.ts",
  "catalyst/gateway-boundary packages/model-provider/src/adapter-picked.ts",
  "catalyst/gateway-boundary packages/model-provider/src/adapter-load.ts",
  "catalyst/adapter-import packages/model-provider/src/adapter-load.ts",
  `catalyst/usage-write-boundary ${source}/usage-write.ts`,
  `catalyst/usage-write-boundary ${source}/usage-record.ts`,
  `catalyst/usage-write-boundary ${source}/usage-picked.ts`,
  `catalyst/usage-write-boundary ${source}/usage-insert.ts`,
  `catalyst/usage-write-boundary ${source}/usage-table.ts`,
  `catalyst/provider-type-literal ${source}/provider-type.ts`,
  `catalyst/provider-type-literal ${source}/provider-type-list.ts`,
  `catalyst/provider-type-literal ${source}/provider-type-switch.ts`,
  `catalyst/provider-type-literal ${source}/provider-type-read.ts`,
  "catalyst/module-snapshot-boundary packages/server/src/module-member.ts",
  "catalyst/module-snapshot-boundary packages/server/src/module-destructured.ts",
  `catalyst/memory-store ${source}/memory-store.ts`,
  "catalyst/test-api-path tests/api-path.test.ts",
  "catalyst/test-api-path tests/api-template.test.ts",
  "catalyst/test-injection tests/injection.test.ts",
  "catalyst/test-injection tests/computed-injection.test.ts",
  "catalyst/test-injection tests/aliased-injection.test.ts",
  "catalyst/test-store tests/store-class.test.ts",
  "catalyst/test-store tests/store-alias.test.ts",
  `catalyst/database-skip tests/database.test.ts`,
  "catalyst/runtime-dependency packages/config-cli/src/undeclared.ts",
  ...["deep-import.ts", "deep-dynamic-import.ts", "deep-require.cjs"].map(
    (file) => `catalyst/runtime-dependency ${source}/${file}`
  ),
  `catalyst/runtime-dependency ${source}/undeclared-edge.ts`,
  `catalyst/runtime-dependency ${source}/undeclared.mdx`,
  "catalyst/runtime-dependency clients/demo/src/undeclared.ts",
  "catalyst/workspace-dependency clients/demo/tools/undeclared.ts",
  "catalyst/workspace-dependency packages/delta/scripts/undeclared.mjs",
  "catalyst/package-cycle packages/beta/package.json",
  "catalyst/package-cycle packages/gamma/package.json",
  ...["edge.ts", "import.ts", "type.ts", "dynamic.ts", "require.cjs"].map(
    (file) => `catalyst/runtime-dependency ${source}/dev-only-${file}`
  )
];

export const extraLintFiles: Record<string, string> = {
  "packages/ui/package.json": JSON.stringify({ name: "@fixture/ui" }),
  "packages/chat-ui/package.json": JSON.stringify({ name: "@fixture/chat-ui" }),
  [`${source}/run-operation.ts`]:
    'export { runOperation } from "@work-shape/catalyst-tool-execution";\n',
  "packages/ui/src/data/other.ts": 'export { init } from "echarts/core";\n',
  "packages/chat-ui/src/header.tsx":
    "export const header = <PageHeader description={asset.id} />;\n",
  "packages/tool-execution/src/workspace-tools/handle.ts":
    "export const id = context.toolRequest.conversationId;\n",
  [`${source}/retired-probe.ts`]: 'export const namespaceId = "example";\n',
  "packages/core/package.json": JSON.stringify({ name: "@fixture/core" }),
  "packages/core/src/a.ts": "export const a = 1;\n",
  "packages/core/src/b.ts": "export const b = 2;\n",
  "packages/core/src/index.ts": 'export * from "./b";\nexport * from "./a";\n',
  // Each rule of one place: the way around it, a bypass, and what it leaves alone.
  [`${source}/caller-presence.ts`]: `interface AuthenticatedUser {
  keyScopes?: readonly string[];
  delegatedActor?: { kind: string; id: string };
}
declare const user: AuthenticatedUser;
export const unscoped = user.keyScopes === undefined;
export const keyed = user.delegatedActor?.kind === "api_key";
export const copied = user.delegatedActor ? { delegatedActor: user.delegatedActor } : {};
export const scopes = user.keyScopes ?? [];
`,
  [`${source}/caller-presence-destructured.ts`]: `interface AuthenticatedUser {
  delegatedActor?: { kind: string; id: string };
}
declare const user: AuthenticatedUser;
const { delegatedActor } = user;
export const own = !delegatedActor;
`,
  [`${source}/file-type-map.ts`]:
    'export const types = { pdf: "application/pdf", tool: "text/plain" };\n',
  [`${source}/file-type-pairs.ts`]: 'export const types = new Map([[".png", "image/png"]]);\n',
  [`${source}/file-type-check.ts`]:
    'export const isPdf = (name: string) => name.endsWith(".pdf") && !name.endsWith(".read");\n',
  "packages/connections/package.json": JSON.stringify({ name: "@fixture/connections" }),
  "packages/connections/src/document-source/answer.ts": `declare const response: { json(): Promise<unknown> };
declare const z: { json(): string };
export const body = response.json();
export const schema = z.json();
`,
  "packages/postgres-store/src/thing-operations.ts": `declare function readThing(db: string, input: string): string;
export function createThingStore(db: string) {
  return {
    read: (input: string) => readThing(db, input),
    async list(input: string) {
      return readThing(db, input);
    },
    trimmed: (input: string) => readThing(db, input.trim())
  };
}
`,
  "packages/chat-ui/src/refusal.ts": `declare class ApiError extends Error {
  payload: unknown;
  reason?: string;
}
declare const error: ApiError;
export const envelope = error.payload;
const { payload } = error;
export const reason = error.reason;
export { payload };
`
};
expected.push(
  `catalyst/run-operation-boundary ${source}/run-operation.ts`,
  "catalyst/chart-engine-import packages/ui/src/data/other.ts",
  "catalyst/asset-head-description packages/chat-ui/src/header.tsx",
  "catalyst/workspace-handle-boundary packages/tool-execution/src/workspace-tools/handle.ts",
  `catalyst/retired-terms ${source}/retired-probe.ts`,
  "catalyst/sorted-barrel packages/core/src/index.ts",
  `catalyst/caller-presence ${source}/caller-presence.ts`,
  `catalyst/caller-presence ${source}/caller-presence.ts`,
  `catalyst/caller-presence ${source}/caller-presence-destructured.ts`,
  `catalyst/file-type-table ${source}/file-type-map.ts`,
  `catalyst/file-type-table ${source}/file-type-pairs.ts`,
  `catalyst/file-type-table ${source}/file-type-check.ts`,
  "catalyst/source-json packages/connections/src/document-source/answer.ts",
  "catalyst/store-binding packages/postgres-store/src/thing-operations.ts",
  "catalyst/store-binding packages/postgres-store/src/thing-operations.ts",
  "catalyst/api-error-details packages/chat-ui/src/refusal.ts",
  "catalyst/api-error-details packages/chat-ui/src/refusal.ts"
);

const byRule = new Map<string, string[]>();
for (const finding of expected) {
  const rule = finding.slice(0, finding.indexOf(" "));
  const findings = byRule.get(rule) ?? [];
  findings.push(finding);
  byRule.set(rule, findings);
}
export const lintFixtures = [...byRule].map(([rule, findings]) => ({ rule, findings }));
