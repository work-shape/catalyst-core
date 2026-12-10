import { parseArgs } from "node:util";
import {
  boxEgressRuleText,
  parseBoxEgressRule,
  type BoxEgressRule
} from "@work-shape/catalyst-core";
import { createEgressProxy } from "./egress-proxy";

// `sandbox-egress-proxy --listen <address>:<port> --allow <host>:<port> ...`: the sidecar of one
// box with network (agent-workspace.md, The egress proxy). Its rules are its arguments, fixed for
// the box's life; a rule it cannot read stops it before it listens. Each tunnel is one JSON line
// on standard output, which the worker reads back for the refusals.

function fail(message: string): never {
  process.stderr.write(`sandbox-egress-proxy: ${message}\n`);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    listen: { type: "string" },
    allow: { type: "string", multiple: true },
    // The image's build asks it once, so an image without a working proxy is never shipped.
    check: { type: "boolean" }
  },
  strict: true
});

if (values.check === true) {
  process.stdout.write("sandbox-egress-proxy: ok\n");
  process.exit(0);
}

const listen = /^([0-9.]+):(\d{1,5})$/u.exec(values.listen ?? "");
if (!listen) fail("--listen takes an IPv4 address and a port, such as 0.0.0.0:3128");
const rules: BoxEgressRule[] = [];
for (const written of values.allow ?? []) {
  const separator = written.lastIndexOf(":");
  const parsed = parseBoxEgressRule({
    host: separator === -1 ? written : written.slice(0, separator),
    port: separator === -1 ? undefined : Number(written.slice(separator + 1))
  });
  if ("issue" in parsed) fail(`'${written}' is no rule (${parsed.issue})`);
  rules.push(parsed.rule);
}

const server = createEgressProxy({
  rules,
  log: (record) => process.stdout.write(`${JSON.stringify(record)}\n`)
});
server.listen({ host: listen[1], port: Number(listen[2]) }, () => {
  process.stderr.write(
    `sandbox-egress-proxy: listening with ${String(rules.length)} rules: ${rules.map(boxEgressRuleText).join(" ")}\n`
  );
});
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    server.close();
    process.exit(0);
  });
