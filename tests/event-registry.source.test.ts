// Source test: it reads source from disk instead of importing it, so no import graph reaches
// what it reads; the PR check runs it on every change (scripts/changed-tests.mjs).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  EVENTS,
  GUARDRAIL_EVENTS,
  joinEvents,
  type AuditEventName,
  type GuardrailEvent,
  type PlatformEventDefinition,
  type PlatformEventEmitter,
  type PlatformEventName
} from "@work-shape/catalyst-core";

type Callable = ts.FunctionDeclaration | ts.MethodDeclaration;
type EventArgument = { index: number; path: string[] };

// The types refuse a name the registry lacks; what they cannot see is a registered name nothing
// emits. So this follows the name a `CallAudit.record(name, …)` writes and the event a
// GuardrailRunner.check answers before an action, through wrappers that forward a parameter.
function emittedNames(sources: readonly string[]): Set<string> {
  const files = sources.map((source, index) =>
    ts.createSourceFile(`source-${index}.ts`, source, ts.ScriptTarget.Latest, true)
  );
  const calls: ts.CallExpression[] = [];
  const callables = new Map<string, Callable>();
  const variables: ts.VariableDeclaration[] = [];
  const wrappers = new Map<string, EventArgument[]>();
  const names = new Set<string>();

  function owner(node: ts.Node): Callable | undefined {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent)) return parent;
    }
    return undefined;
  }
  function className(node: ts.Node): string | undefined {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isClassDeclaration(parent)) return parent.name?.text;
    }
    return undefined;
  }
  function callableKey(node: Callable): string | undefined {
    if (!node.name || !ts.isIdentifier(node.name)) return undefined;
    return ts.isMethodDeclaration(node) ? `${className(node)}.${node.name.text}` : node.name.text;
  }
  function callKey(call: ts.CallExpression): string | undefined {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) return callee.text;
    if (
      ts.isPropertyAccessExpression(callee) &&
      callee.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      return `${className(call)}.${callee.name.text}`;
    }
    return undefined;
  }
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isVariableDeclaration(node)) variables.push(node);
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      const key = callableKey(node);
      if (key && node.body) callables.set(key, node);
    }
    ts.forEachChild(node, visit);
  }
  files.forEach(visit);

  // Resolve literal alternatives, local constants, and helper return objects only
  // when reached from an audit argument. Unrelated type properties are never scanned.
  function valuesAt(
    expression: ts.Expression,
    path: string[],
    seen = new Set<ts.Node>()
  ): ts.Expression[] {
    if (seen.has(expression)) return [];
    const nextSeen = new Set(seen).add(expression);
    if (ts.isParenthesizedExpression(expression))
      return valuesAt(expression.expression, path, nextSeen);
    if (ts.isConditionalExpression(expression)) {
      return [expression.whenTrue, expression.whenFalse].flatMap((branch) =>
        valuesAt(branch, path, nextSeen)
      );
    }
    if (ts.isPropertyAccessExpression(expression)) {
      const resolved = valuesAt(expression.expression, [expression.name.text, ...path], nextSeen);
      return resolved.length ? resolved : path.length ? [] : [expression];
    }
    if (ts.isIdentifier(expression)) {
      const declaration = variables.findLast(
        (variable) =>
          ts.isIdentifier(variable.name) &&
          variable.name.text === expression.text &&
          variable.getSourceFile() === expression.getSourceFile() &&
          owner(variable) === owner(expression) &&
          variable.pos < expression.pos
      );
      if (declaration?.initializer) return valuesAt(declaration.initializer, path, nextSeen);
    }
    if (ts.isCallExpression(expression)) {
      const key = callKey(expression);
      const declaration = key ? callables.get(key) : undefined;
      const returned: ts.Expression[] = [];
      function findReturns(node: ts.Node): void {
        if (ts.isReturnStatement(node) && node.expression) returned.push(node.expression);
        if (
          node !== declaration &&
          (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isArrowFunction(node))
        )
          return;
        ts.forEachChild(node, findReturns);
      }
      if (declaration?.body) findReturns(declaration.body);
      return returned.flatMap((value) => valuesAt(value, path, nextSeen));
    }
    if (!path.length) return [expression];
    if (!ts.isObjectLiteralExpression(expression)) return [];
    const [key, ...rest] = path;
    return expression.properties.flatMap((property) => {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property))
        return [];
      if (
        (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)) ||
        property.name.text !== key
      )
        return [];
      return valuesAt(
        ts.isPropertyAssignment(property) ? property.initializer : property.name,
        rest,
        nextSeen
      );
    });
  }

  function eventArguments(call: ts.CallExpression): EventArgument[] {
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = callee.expression;
      const receiverName = ts.isIdentifier(receiver)
        ? receiver.text
        : ts.isPropertyAccessExpression(receiver)
          ? receiver.name.text
          : undefined;
      // `audit.record("name", …)` on any bound recorder; a `record` that takes an object first
      // is someone else's, and `this.record(…)` is a class's own wrapper, followed below.
      const [first] = call.arguments;
      if (
        callee.name.text === "record" &&
        receiver.kind !== ts.SyntaxKind.ThisKeyword &&
        first &&
        !ts.isObjectLiteralExpression(first)
      )
        return [{ index: 0, path: [] }];
      if (callee.name.text === "check" && receiverName === "guardrails")
        return [{ index: 0, path: ["event"] }];
      if (callee.name.text === "emit" && receiverName === "events") return [{ index: 0, path: [] }];
    }
    // The store writes a few rows itself, through its private `appendAuditEvent({ type, … })`.
    if (ts.isIdentifier(callee) && callee.text === "appendAuditEvent") {
      const index = call.arguments.findIndex(ts.isObjectLiteralExpression);
      return index < 0 ? [] : [{ index, path: ["type"] }];
    }
    const key = callKey(call);
    return key ? (wrappers.get(key) ?? []) : [];
  }
  function eventValues(call: ts.CallExpression): ts.Expression[] {
    return eventArguments(call).flatMap(({ index, path }) => {
      const argument = call.arguments[index];
      return argument ? valuesAt(argument, path) : [];
    });
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const call of calls) {
      const declaration = owner(call);
      const key = declaration ? callableKey(declaration) : undefined;
      if (!declaration || !key) continue;
      // A wrapper may pass its parameter unchanged to another wrapper which reads a field
      // from it (upsert -> upsertAsset -> recordAssetEvent). Keep that field path while
      // following the parameter; valuesAt resolves the literals at the eventual call site.
      const forwarded = eventArguments(call).flatMap(({ index, path }) => {
        const argument = call.arguments[index];
        return argument ? [{ value: argument, path }] : [];
      });
      for (const { value, path: suffix } of [
        ...eventValues(call).map((value) => ({ value, path: [] as string[] })),
        ...forwarded
      ]) {
        let root = value;
        const path: string[] = [...suffix];
        while (ts.isPropertyAccessExpression(root)) {
          path.unshift(root.name.text);
          root = root.expression;
        }
        if (!ts.isIdentifier(root)) continue;
        const parameterName = root.text;
        const index = declaration.parameters.findIndex(
          (parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === parameterName
        );
        if (index < 0) continue;
        const arguments_ = wrappers.get(key) ?? [];
        if (
          arguments_.some(
            (argument) => argument.index === index && argument.path.join(".") === path.join(".")
          )
        )
          continue;
        wrappers.set(key, [...arguments_, { index, path }]);
        changed = true;
      }
    }
  }
  for (const call of calls) {
    for (const value of eventValues(call)) {
      if (ts.isStringLiteralLike(value)) names.add(value.text);
    }
  }
  return names;
}

/**
 * The names handed to a `PlatformEventEmitter` where the call is written, `emit("name", …)`,
 * and the before-events an operation's `beforeEvents` names for the call path to emit, written
 * as the name of an `OperationBeforeEvent` or as the choice between such names.
 */
function emitterNames(sources: readonly string[]): Set<string> {
  return new Set(
    sources.flatMap((source) => [
      ...Array.from(
        source.matchAll(/\bemit\(\s*"([a-z_]+\.[a-z_.]+)"/gu),
        (match) => match[1] ?? ""
      ),
      ...Array.from(
        source.matchAll(/(?:\bname: |[?:] )"([a-z_]+\.before_[a-z_]+)"/gu),
        (match) => match[1] ?? ""
      )
    ])
  );
}

function unusedNames(emitted: ReadonlySet<string>, registered: readonly string[]): string[] {
  return registered.filter((name) => !emitted.has(name)).sort();
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/u.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

describe("event registry", () => {
  const platformPackages = fileURLToPath(new URL("../packages/", import.meta.url));
  const capabilityPackages = fileURLToPath(
    new URL("../../capabilities/packages/", import.meta.url)
  );
  const hasCapabilities = existsSync(capabilityPackages);

  const sourcesByRoot = new Map<string, string[]>();
  function packageSources(root: string): string[] {
    const cached = sourcesByRoot.get(root);
    if (cached) return cached;
    const sources = readPackageSources(root);
    sourcesByRoot.set(root, sources);
    return sources;
  }
  function readPackageSources(root: string): string[] {
    return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
      const src = resolve(root, entry.name, "src");
      if (!entry.isDirectory() || !existsSync(src)) return [];
      return sourceFiles(src).map((path) => readFileSync(path, "utf8"));
    });
  }

  it.skipIf(!hasCapabilities)(
    hasCapabilities
      ? "emits every registered name across platform and capabilities"
      : "capabilities completeness skipped: sibling capabilities/packages repository is absent",
    () => {
      const sources = [...packageSources(platformPackages), ...packageSources(capabilityPackages)];
      const names = new Set([...emittedNames(sources), ...emitterNames(sources)]);
      expect(unusedNames(names, Object.keys(EVENTS))).toEqual([]);
    }
  );

  it("follows a recorded name through constants, alternatives, helpers and wrappers", () => {
    const names = emittedNames([
      `
      function terminalType(command) {
        if (command.done) return { type: "subject.completed" };
        return { type: "subject.failed" };
      }
      function recordLifecycle(input) {
        return input.audit?.record(input.type, { subject: input.id });
      }
      class Workflow {
        recordMutation(call, type) { return call.audit.record(type, {}); }
        run(command) {
          const terminal = terminalType(command);
          const type = command.started ? "subject.started" : "subject.queued";
          recordLifecycle({ type });
          recordLifecycle({ type: terminal.type });
          this.recordMutation(call, "subject.updated");
          stores.audit.recorder(binding).record("subject.created", { payload: { type: "x.nested" } });
        }
      }
      console.warn({ type: "subject.console_only" });
      telemetry.record({ type: "subject.telemetry" });
      const unrelated = { type: "subject.unused" };
      class Other { run() { this.recordMutation(call, "subject.unrelated_wrapper"); } }
      class Roles {
        record(call, type) { return call.audit.record(type, {}); }
        run() { this.record(call, "subject.wrapped"); }
      }
      appendAuditEvent(db, { type: "subject.appended" });
    `
    ]);
    expect([...names].sort()).toEqual([
      "subject.appended",
      "subject.completed",
      "subject.created",
      "subject.failed",
      "subject.queued",
      "subject.started",
      "subject.updated",
      "subject.wrapped"
    ]);
    expect(unusedNames(names, ["subject.created", "subject.console_only"])).toEqual([
      "subject.console_only"
    ]);
  });

  it("requires the writing Operation Run in row-write event payloads", () => {
    expect(EVENTS["data_store.rows_written"].payload).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining(["store", "table", "operationRunId"]),
      properties: { operationRunId: { type: "string" } }
    });
  });

  it("joins the events of every domain and refuses a name two domains declare", () => {
    const sent: PlatformEventDefinition = {
      name: "x.sent",
      subject: "x",
      legacy: false,
      audited: true,
      phases: ["after"]
    };
    const read = { ...sent, name: "x.read" };
    expect(Object.keys(joinEvents({ "x.sent": sent }, { "x.read": read }))).toEqual([
      "x.sent",
      "x.read"
    ]);
    expect(() => joinEvents({ "x.sent": sent }, { "x.sent": sent })).toThrow(
      "The event 'x.sent' is declared twice"
    );
  });

  it("retains every current audit name unchanged as legacy and audited", async () => {
    const definitions: [string, PlatformEventDefinition][] = Object.entries(EVENTS);
    for (const [name, definition] of definitions) {
      expect(definition.name).toBe(name);
      expect(definition.subject).not.toBe("");
      if (!definition.legacy) continue;
      expect(definition.audited).toBe(true);
      expect(definition.phases).toEqual(["after"]);
    }
    // One line per event makes additions and metadata changes reviewable in one place.
    await expect(
      definitions
        .map(([name, { legacy, audited, phases }]) =>
          JSON.stringify({ name, legacy: legacy ?? false, audited, phases })
        )
        .sort()
        .join("\n") + "\n"
    ).toMatchFileSnapshot("./__snapshots__/events.txt");
    expectTypeOf<(typeof EVENTS)[PlatformEventName]>().toExtend<PlatformEventDefinition>();
    // An audit row is written only for an audited event, and every event says which it is.
    expectTypeOf<AuditEventName>().toExtend<PlatformEventName>();
    expectTypeOf<"agent.before_publish">().not.toExtend<AuditEventName>();
    type Undecided = {
      [Name in PlatformEventName]: boolean extends (typeof EVENTS)[Name]["audited"] ? Name : never;
    }[PlatformEventName];
    expectTypeOf<Undecided>().toEqualTypeOf<never>();
    // A guardrail binds only to a registered before-event.
    expectTypeOf<GuardrailEvent>().toExtend<PlatformEventName>();
    for (const event of GUARDRAIL_EVENTS) {
      expect(EVENTS[event].phases).toEqual(["before"]);
    }
    expectTypeOf<PlatformEventEmitter["emit"]>().parameter(0).toEqualTypeOf<PlatformEventName>();
  });
});
