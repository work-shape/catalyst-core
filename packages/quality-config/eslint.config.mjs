import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { importX } from "eslint-plugin-import-x";
import perfectionist from "eslint-plugin-perfectionist";
import tseslint from "typescript-eslint";
import { assetBoundaryRules } from "./asset-boundary-rules.mjs";
import { envBoundaryRule } from "./env-boundary-rule.mjs";
import { importRules } from "./import-rules.mjs";
import { moduleSnapshotBoundaryRule } from "./module-snapshot-rule.mjs";
import { modelGatewayRules } from "./model-gateway-rules.mjs";
import { onePlaceRules } from "./one-place-rules.mjs";
import { runOperationBoundaryRule } from "./run-operation-rule.mjs";
import { retiredTermsRule } from "./retired-terms-rule.mjs";

/**
 * @typedef {import("eslint").Rule.RuleContext} Context
 * @typedef {import("eslint").Rule.Node} Node
 * @typedef {import("estree").Node} AnyNode
 * @typedef {import("estree").Identifier} Identifier
 * @typedef {{ directory: string, bins: string[] }} WorkspacePackage
 */

/**
 * The JSX nodes the literal-text rule reads. The estree types end before JSX.
 * @typedef {{ loc: import("estree").SourceLocation }} Located
 * @typedef {{ type: "JSXText", value: string }} JsxText
 * @typedef {{ type: "JSXExpressionContainer", expression: AnyNode | { type: "JSXEmptyExpression" } }} JsxExpression
 * @typedef {{ type: "JSXAttribute", value: AnyNode | JsxExpression | null }} JsxAttribute
 * @typedef {{ type: "TSAsExpression" | "TSSatisfiesExpression" | "TSNonNullExpression" | "TSTypeAssertion", expression: AnyNode }} TypeWrapper
 */

const root = process.cwd();

/**
 * Interval timers that are not jobs and stay: each keeps state of one process, which a job in
 * the database could not reach. `within` is the function that holds the timer and `count` how
 * many it holds. An entry needs the reason; a timer that does work for the instance is a
 * schedule on the job executor.
 * @type {{ file: string, within: string, count: number, why: string }[]}
 */
const processLocalTimers = [
  {
    file: "packages/preview-capture/src/adapters/memory.ts",
    within: "watchRendererMemory",
    count: 1,
    why: "kills only this process's Chromium renderers that exceed their resident-memory share; database jobs cannot observe them"
  },
  {
    file: "packages/server/src/http/rate-limit.ts",
    within: "count",
    count: 1,
    why: "removes the rate limiter's run-out counters from this process's memory"
  }
];

/** @type {Map<string, WorkspacePackage>} */
const workspacePackages = new Map();

/**
 * The workspace package that owns a file. Root files (tests, scripts) have none.
 * @param {string} filename
 * @returns {WorkspacePackage | undefined}
 */
const packageAt = (filename) => {
  const directory = relative(root, filename)
    .replaceAll("\\", "/")
    .match(/^(?:packages|clients)\/[^/]+(?=\/)/)?.[0];
  if (!directory) return undefined;
  let found = workspacePackages.get(directory);
  if (!found) {
    const { bin } = JSON.parse(readFileSync(resolve(root, directory, "package.json"), "utf8"));
    found = { directory, bins: typeof bin === "string" ? [bin] : Object.values(bin ?? {}) };
    workspacePackages.set(directory, found);
  }
  return found;
};

/**
 * @param {string} filename
 * @param {string} path Path inside the owning package.
 */
const isPackageFile = (filename, path) => {
  const pkg = packageAt(filename);
  return pkg !== undefined && resolve(root, pkg.directory, path) === filename;
};

/**
 * A rule with one message. `inScope` decides per file whether the rule applies.
 * @param {string} message
 * @param {(filename: string) => boolean} inScope
 * @param {(context: Context, report: (node: AnyNode) => void) => import("eslint").Rule.RuleListener} visit
 * @returns {import("eslint").Rule.RuleModule}
 */
const rule = (message, inScope, visit) => ({
  meta: { type: "problem", schema: [], messages: { violation: message } },
  create: (context) =>
    inScope(context.filename)
      ? visit(context, (node) => context.report({ node, messageId: "violation" }))
      : {}
});

/**
 * Every reference to a global that the file does not declare itself. Scope analysis finds
 * them however they are used, so destructuring and aliasing cannot hide a reference.
 * @param {Context} context
 * @param {string[]} names
 * @returns {Set<AnyNode>}
 */
const globalUses = (context, names) => {
  const scope = context.sourceCode.scopeManager.globalScope;
  if (!scope) return new Set();
  const references = [
    ...scope.through,
    ...scope.variables
      .filter((variable) => variable.defs.length === 0)
      .flatMap((variable) => variable.references)
  ];
  return new Set(
    references
      .map((reference) => reference.identifier)
      .filter((identifier) => names.includes(identifier.name))
  );
};

/**
 * @param {AnyNode} key
 * @param {boolean} computed
 */
const keyName = (key, computed) =>
  key.type === "Identifier" && !computed
    ? key.name
    : key.type === "Literal" && typeof key.value === "string"
      ? key.value
      : undefined;

/**
 * The property names read from an object by static member access or by destructuring.
 * Undefined when the object is used in any other way: aliased, passed on, compared or read
 * with a computed key. No rule can follow the object after that.
 * @param {AnyNode} object
 * @returns {string[] | undefined}
 */
const staticReads = (object) => {
  const { parent } = /** @type {Node} */ (object);
  if (!parent) return undefined;
  // A `typeof` test and a name in a type read nothing from the object and cannot pass it on.
  if (
    (parent.type === "UnaryExpression" && parent.operator === "typeof") ||
    ["TSTypeQuery", "TSQualifiedName"].includes(parent.type)
  )
    return [];
  if (parent.type === "MemberExpression" && parent.object === object) {
    const name = keyName(parent.property, parent.computed);
    return name === undefined ? undefined : [name];
  }
  const pattern =
    parent.type === "VariableDeclarator" && parent.init === object
      ? parent.id
      : parent.type === "AssignmentExpression" &&
          parent.operator === "=" &&
          parent.right === object &&
          parent.parent?.type === "ExpressionStatement"
        ? parent.left
        : undefined;
  if (pattern?.type !== "ObjectPattern") return undefined;
  /** @type {string[]} */
  const names = [];
  for (const item of pattern.properties) {
    const name = item.type === "Property" ? keyName(item.key, item.computed) : undefined;
    if (name === undefined) return undefined;
    names.push(name);
  }
  return names;
};

const hostObjects = ["globalThis", "global", "window", "self"];

/**
 * The references to a host object that statically read one of `members` from it, such as
 * `globalThis.fetch` or `const { console } = window`.
 * @param {Context} context
 * @param {string[]} members
 */
const hostMemberUses = (context, members) =>
  [...globalUses(context, hostObjects)].filter((host) =>
    staticReads(host)?.some((name) => members.includes(name))
  );

/**
 * The module a node loads, for static imports, dynamic imports and `require` calls.
 * @param {AnyNode} node
 */
const loadedModule = (node) => {
  const source =
    node.type === "ImportDeclaration" || node.type === "ImportExpression"
      ? node.source
      : node.type === "CallExpression" &&
          node.callee.type === "Identifier" &&
          node.callee.name === "require"
        ? node.arguments[0]
        : undefined;
  return source?.type === "Literal" && typeof source.value === "string" ? source.value : undefined;
};

/** @param {string} filename */
const isServerSource = (filename) => {
  const directory = packageAt(filename)?.directory;
  return (
    directory !== undefined &&
    /^packages\/[^/]+\/src\//.test(relative(root, filename).replaceAll("\\", "/")) &&
    !["config-cli", "chat-ui", "ui"].some((name) => directory === `packages/${name}`)
  );
};

/** @param {string} filename */
const mayFetch = (filename) =>
  packageAt(filename)?.directory === "packages/api-client" ||
  /[\\/](?:adapters|providers|connectors)[\\/]/.test(filename);

/**
 * The name of the closest named function or method around a node.
 * @param {Context} context
 * @param {AnyNode} node
 */
const enclosingFunctionName = (context, node) => {
  for (const current of context.sourceCode.getAncestors(node).reverse()) {
    if (current.type === "FunctionDeclaration" && current.id) return current.id.name;
    if (
      (current.type === "MethodDefinition" || current.type === "Property") &&
      current.value.type === "FunctionExpression"
    )
      return keyName(current.key, current.computed);
  }
  return undefined;
};

const letter = /\p{L}/u;

/**
 * Whether an expression is text written in the source: a string, a template with words in
 * it, or a condition or concatenation that yields one, with or without a type written around
 * it. A call such as `t("key")` is not, whatever it is given.
 * @param {AnyNode | JsxExpression | TypeWrapper | { type: "JSXEmptyExpression" } | null} node
 * @returns {boolean}
 */
const isLiteralText = (node) => {
  switch (node?.type) {
    case "JSXExpressionContainer":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
    case "TSTypeAssertion":
      return isLiteralText(node.expression);
    case "Literal":
      return typeof node.value === "string" && letter.test(node.value);
    case "TemplateLiteral":
      return node.quasis.some((quasi) => letter.test(quasi.value.raw));
    case "ConditionalExpression":
      return isLiteralText(node.consequent) || isLiteralText(node.alternate);
    case "LogicalExpression":
      return isLiteralText(node.left) || isLiteralText(node.right);
    case "BinaryExpression":
      return node.operator === "+" && (isLiteralText(node.left) || isLiteralText(node.right));
    default:
      return false;
  }
};

/** @param {string} filename */
const isTestCaller = (filename) => {
  const path = relative(root, filename).replaceAll("\\", "/");
  return path.startsWith("tests/") && !path.startsWith("tests/support/");
};

const routeMethods = ["get", "head", "post", "put", "patch", "delete", "options", "all", "route"];

/**
 * The paths a file may register on the HTTP server itself. Every product route goes through
 * the route helper; the sign-in library's mount and the document worker's private transport
 * are the two exemptions, each held to its own paths.
 * A path is undefined when the call does not write it out, or when the method is not called.
 * @type {{ directory: string, file: string, allows: (path: string | undefined) => boolean }[]}
 */
const routeRegistrars = [
  { directory: "packages/server", file: "src/http/route.ts", allows: () => true },
  {
    directory: "packages/server",
    file: "src/routes/better-auth-routes.ts",
    allows: (path) => path?.startsWith("/api/auth/") ?? false
  },
  {
    directory: "packages/document-worker",
    file: "src/index.ts",
    allows: (path) =>
      path === "/health" || path === "/ready" || (path?.startsWith("/internal/") ?? false)
  }
];

/**
 * @param {import("typescript").Type} type
 * @returns {boolean}
 */
const isHttpServer = (type) =>
  type.isUnionOrIntersection()
    ? type.types.some(isHttpServer)
    : [type.getSymbol()?.name, type.aliasSymbol?.name].includes("FastifyInstance");

/**
 * The path a registration call names, when it is written out in the call.
 * @param {import("estree").CallExpression} call
 * @param {string | undefined} method
 */
const registeredPath = (call, method) => {
  const first = call.arguments[0];
  const path =
    method === "route" && first?.type === "ObjectExpression"
      ? first.properties.find(
          (item) => item.type === "Property" && keyName(item.key, item.computed) === "url"
        )
      : first;
  const value = path?.type === "Property" ? path.value : path;
  return value?.type === "Literal" && typeof value.value === "string" ? value.value : undefined;
};

/** Barrels that hold one re-export per statement in sorted order (`catalyst/sorted-barrel`). */
const SORTED_BARRELS = ["packages/core/src/index.ts"];

const onePlace = onePlaceRules({ root, rule, packageAt, keyName });

/** @type {import("eslint").ESLint.Plugin} */
const plugin = {
  rules: {
    // ESLint's no-restricted-globals and no-restricted-properties would cover these three,
    // but under one rule name. The baseline counts by rule and each boundary has its own owner.
    "sql-boundary": rule(
      "SQL drivers and Drizzle belong in postgres-store, auth or postgres-connector",
      (filename) => {
        const directory = packageAt(filename)?.directory;
        return (
          directory !== undefined &&
          !["packages/postgres-store", "packages/auth", "packages/postgres-connector"].includes(
            directory
          )
        );
      },
      (_context, report) => {
        /** @param {AnyNode} node */
        const check = (node) => {
          const loaded = loadedModule(node);
          if (
            loaded &&
            /^(?:drizzle-orm|drizzle-kit|postgres|pg|pg-pool|pg-native)(?:\/|$)/.test(loaded)
          )
            report(node);
        };
        return {
          ImportDeclaration: check,
          ImportExpression: check,
          CallExpression: check,
          ExportNamedDeclaration: (node) => {
            if (
              node.source?.type === "Literal" &&
              typeof node.source.value === "string" &&
              /^(?:drizzle-orm|drizzle-kit|postgres|pg|pg-pool|pg-native)(?:\/|$)/.test(
                node.source.value
              )
            )
              report(node);
          },
          ExportAllDeclaration: (node) => {
            if (
              typeof node.source.value === "string" &&
              /^(?:drizzle-orm|drizzle-kit|postgres|pg|pg-pool|pg-native)(?:\/|$)/.test(
                node.source.value
              )
            )
              report(node);
          },
          /** @param {AnyNode & { source: { type: string, value?: unknown } }} node */
          TSImportType: (node) => {
            if (
              node.source.type === "Literal" &&
              typeof node.source.value === "string" &&
              /^(?:drizzle-orm|drizzle-kit|postgres|pg|pg-pool|pg-native)(?:\/|$)/.test(
                node.source.value
              )
            )
              report(node);
          }
        };
      }
    ),
    "console-boundary": rule(
      "Server packages log through core Logger; only config-cli may use console",
      isServerSource,
      (context, report) => ({
        "Program:exit": () =>
          [...globalUses(context, ["console"]), ...hostMemberUses(context, ["console"])].forEach(
            report
          )
      })
    ),
    "logger-boundary": rule(
      "Logger interfaces belong in core",
      (filename) => isServerSource(filename) && packageAt(filename)?.directory !== "packages/core",
      (_context, report) => ({
        "TSInterfaceDeclaration[id.name=/Logger$/]": report,
        "TSTypeAliasDeclaration[id.name=/Logger$/]": report
      })
    ),
    "env-boundary": envBoundaryRule({
      rule,
      packageAt,
      isPackageFile,
      globalUses,
      staticReads,
      hostMemberUses,
      loadedModule
    }),
    // A provider enters the product through its package's registration and nowhere else, so
    // no other file can construct an adapter or read a vendor type from one.
    "adapter-import": rule(
      "Files under src/adapters are loaded only by the package's src/registration.ts",
      (filename) => {
        const pkg = packageAt(filename);
        return (
          pkg !== undefined &&
          !isPackageFile(filename, "src/registration.ts") &&
          !filename.startsWith(`${resolve(root, pkg.directory, "src/adapters")}${sep}`)
        );
      },
      (context, report) => {
        const adapters = resolve(
          root,
          packageAt(context.filename)?.directory ?? "",
          "src/adapters"
        );
        /**
         * @param {AnyNode} node
         * @param {unknown} specifier
         */
        const check = (node, specifier) => {
          if (typeof specifier !== "string" || !specifier.startsWith(".")) return;
          const target = resolve(dirname(context.filename), specifier);
          if (target === adapters || target.startsWith(`${adapters}${sep}`)) report(node);
        };
        /** @param {AnyNode} node */
        const checkLoad = (node) => check(node, loadedModule(node));
        return {
          ImportDeclaration: checkLoad,
          ImportExpression: checkLoad,
          CallExpression: checkLoad,
          ExportNamedDeclaration: (node) => check(node, node.source?.value),
          ExportAllDeclaration: (node) => check(node, node.source.value),
          /** @param {AnyNode & { source: { value?: unknown } }} node */
          TSImportType: (node) => check(node, node.source.value)
        };
      }
    ),
    "fetch-boundary": rule(
      "Fetch belongs in api-client or a provider or connector adapter",
      (filename) => packageAt(filename) !== undefined && !mayFetch(filename),
      (context, report) => ({
        "Program:exit": () =>
          [...globalUses(context, ["fetch"]), ...hostMemberUses(context, ["fetch"])].forEach(report)
      })
    ),
    // The three rules above follow a host object only through its named members. This rule
    // reports every other use of one, so that no alias reaches console, process or fetch.
    "host-object-boundary": rule(
      "globalThis, global, window and self are only read through named members",
      (filename) => packageAt(filename) !== undefined,
      (context, report) => ({
        "Program:exit": () =>
          [
            ...[...globalUses(context, hostObjects)].filter(
              (host) => staticReads(host) === undefined
            ),
            ...hostMemberUses(context, hostObjects)
          ].forEach(report)
      })
    ),
    "literal-text": {
      meta: {
        type: "problem",
        schema: [],
        messages: { violation: "Interface text belongs in the translations" }
      },
      create: (context) => {
        if (!packageAt(context.filename)) return {};
        /** @param {Located} node */
        const report = (node) => context.report({ loc: node.loc, messageId: "violation" });
        return {
          /** @param {JsxText & Located} node */
          JSXText: (node) => {
            if (letter.test(node.value)) report(node);
          },
          /** @param {JsxExpression & Located} node */
          ":matches(JSXElement, JSXFragment) > JSXExpressionContainer": (node) => {
            if (isLiteralText(node)) report(node);
          },
          /** @param {JsxAttribute & Located} node */
          "JSXAttribute[name.name=/^(aria-label|aria-description|aria-roledescription|title|placeholder|alt)$/]":
            (node) => {
              if (isLiteralText(node.value)) report(node);
            }
        };
      }
    },
    // The receiver's type decides, so no variable name and no alias hides a registration.
    "route-registration": rule(
      "Routes are registered through the route helper in server/src/http/route.ts",
      (filename) => packageAt(filename) !== undefined,
      (context, report) => {
        const services = context.sourceCode.parserServices;
        if (!services?.program) return {};
        const registrar = routeRegistrars.find(
          ({ directory, file }) =>
            packageAt(context.filename)?.directory === directory &&
            isPackageFile(context.filename, file)
        );
        /** @param {AnyNode} node */
        const onServer = (node) => isHttpServer(services.getTypeAtLocation(node));
        return {
          MemberExpression: (node) => {
            const method = keyName(node.property, node.computed);
            if (method !== undefined && !routeMethods.includes(method)) return;
            if (node.object.type === "Super" || !onServer(node.object)) return;
            // Outside the helper, the only allowed form is a call that writes out a path the
            // file may register.
            const { parent } = node;
            const path =
              parent.type === "CallExpression" && parent.callee === node
                ? registeredPath(parent, method)
                : undefined;
            if (!registrar?.allows(path)) report(node);
          },
          VariableDeclarator: (node) => {
            if (
              node.id.type === "ObjectPattern" &&
              node.init &&
              onServer(node.init) &&
              node.id.properties.some(
                (item) =>
                  item.type !== "Property" ||
                  routeMethods.includes(keyName(item.key, item.computed) ?? "route")
              )
            )
              report(node);
          }
        };
      }
    ),
    "test-api-path": rule(
      "Test callers name catalog operations; API paths belong in tests/support",
      isTestCaller,
      (_context, report) => ({
        Literal: (node) => {
          if (typeof node.value === "string" && node.value.startsWith("/api/")) report(node);
        },
        TemplateElement: (node) => {
          if (node.value.raw.startsWith("/api/")) report(node);
        }
      })
    ),
    "test-injection": rule(
      "HTTP injection belongs in tests/support; use instance.call",
      isTestCaller,
      (_context, report) => ({
        MemberExpression: (node) => {
          if (keyName(node.property, node.computed) === "inject") report(node);
        },
        VariableDeclarator: (node) => {
          if (
            node.id.type === "ObjectPattern" &&
            node.id.properties.some(
              (item) => item.type === "Property" && keyName(item.key, item.computed) === "inject"
            )
          )
            report(node);
        }
      })
    ),
    "test-store": rule(
      "Platform store construction belongs in tests/support; use createTestInstance().stores",
      isTestCaller,
      (_context, report) => ({
        ImportSpecifier: (node) => {
          if (
            /^(?:InMemoryPlatformStore|createPostgresStores)$/.test(
              keyName(node.imported, false) ?? ""
            )
          )
            report(node);
        },
        NewExpression: (node) => {
          if (
            node.callee.type === "Identifier" &&
            /^(?:InMemoryPlatformStore|createPostgresStores)$/.test(node.callee.name)
          )
            report(node);
        },
        CallExpression: (node) => {
          if (node.callee.type === "Identifier" && node.callee.name === "createPostgresStores")
            report(node);
        },
        MemberExpression: (node) => {
          if (
            /^(?:InMemoryPlatformStore|createPostgresStores)$/.test(
              keyName(node.property, node.computed) ?? ""
            )
          )
            report(node);
        }
      })
    ),
    "job-executor-boundary": rule(
      "Claim queries (skip locked) and interval timers belong in postgres-store/src/jobs; a new leased kind registers on the job executor",
      (filename) =>
        isServerSource(filename) &&
        !relative(root, filename)
          .replaceAll("\\", "/")
          .startsWith("packages/postgres-store/src/jobs/"),
      (context, report) => {
        /** @type {AnyNode[]} */
        const found = [];
        const skipLocked = /skip\s+locked/iu;
        return {
          /** @param {AnyNode} node */
          Literal: (node) => {
            if (
              node.type === "Literal" &&
              typeof node.value === "string" &&
              skipLocked.test(node.value)
            )
              found.push(node);
          },
          /** @param {AnyNode & { value: { raw: string } }} node */
          TemplateElement: (node) => {
            if (skipLocked.test(node.value.raw)) found.push(node);
          },
          /** @param {AnyNode} node */
          Property: (node) => {
            if (node.type === "Property" && keyName(node.key, node.computed) === "skipLocked")
              found.push(node);
          },
          "Program:exit": () => {
            found.push(
              ...globalUses(context, ["setInterval"]),
              ...hostMemberUses(context, ["setInterval"])
            );
            const file = relative(root, context.filename).replaceAll("\\", "/");
            /** @type {Map<string, number>} */
            const seen = new Map();
            for (const node of found) {
              const within = enclosingFunctionName(context, node);
              const allowed =
                processLocalTimers.find((entry) => entry.file === file && entry.within === within)
                  ?.count ?? 0;
              const count = (seen.get(within ?? "") ?? 0) + 1;
              seen.set(within ?? "", count);
              if (count > allowed) report(node);
            }
          }
        };
      }
    ),
    "run-operation-boundary": runOperationBoundaryRule({
      rule,
      isServerSource,
      packageAt,
      isPackageFile,
      keyName,
      staticReads
    }),
    "workspace-command-boundary": rule(
      "A workspace command is queued, read and cancelled only through tool-execution/src/workspace-command-client.ts",
      (filename) => {
        const file = relative(root, filename).replaceAll("\\", "/");
        return (
          isServerSource(filename) &&
          !file.startsWith("packages/postgres-store/") &&
          // The client, and the job handler that runs the command at the other end.
          file !== "packages/tool-execution/src/workspace-command-client.ts" &&
          file !== "packages/tool-execution/src/workspace-command-worker.ts"
        );
      },
      (_context, report) => {
        const queueMethod =
          /^(?:enqueueWorkspaceCommand|getWorkspaceCommand|requestWorkspaceCommandCancellation)$/;
        return {
          MemberExpression: (node) => {
            if (queueMethod.test(keyName(node.property, node.computed) ?? "")) report(node);
          },
          /** @param {AnyNode} node */
          "ObjectPattern > Property": (node) => {
            if (
              node.type === "Property" &&
              queueMethod.test(keyName(node.key, node.computed) ?? "")
            )
              report(node);
          }
        };
      }
    ),
    "module-snapshot-boundary": moduleSnapshotBoundaryRule({
      rule,
      isServerSource,
      packageAt,
      keyName
    }),
    "memory-store": rule(
      "Postgres is the only platform store; STORE=memory and InMemoryPlatformStore stay removed",
      () => true,
      (_context, report) => ({
        /** @param {AnyNode} node */
        ":matches(BinaryExpression[operator=/^===?$/], LogicalExpression)": (node) => {
          if (
            (node.type === "BinaryExpression" || node.type === "LogicalExpression") &&
            node.left.type === "MemberExpression" &&
            keyName(node.left.property, node.left.computed) === "STORE" &&
            node.right.type === "Literal" &&
            node.right.value === "memory"
          )
            report(node);
        },
        "ClassDeclaration[id.name='InMemoryPlatformStore']": report,
        "NewExpression[callee.name='InMemoryPlatformStore']": report
      })
    ),
    "database-skip": rule(
      "CB-3b removes conditional database skips",
      () => true,
      (context, report) =>
        context.sourceCode.text.includes("POSTGRES_STORE_TEST_DATABASE_URL")
          ? { "MemberExpression[property.name=/^(skip|skipIf|runIf)$/]": report }
          : {}
    ),
    ...modelGatewayRules({ root, rule, packageAt, keyName, loadedModule }),
    "chart-engine-import": rule(
      "Only ui/src/data/chart-engine.ts imports ECharts",
      (filename) =>
        packageAt(filename)?.directory === "packages/ui" &&
        !isPackageFile(filename, "src/data/chart-engine.ts"),
      (_context, report) => {
        /** @param {AnyNode} node */
        const check = (node) => {
          const name =
            node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration"
              ? node.source?.value
              : loadedModule(node);
          if (name === "echarts" || (typeof name === "string" && name.startsWith("echarts/")))
            report(node);
        };
        return {
          ImportDeclaration: check,
          ImportExpression: check,
          CallExpression: check,
          ExportNamedDeclaration: check,
          ExportAllDeclaration: check
        };
      }
    ),
    ...assetBoundaryRules({ rule, keyName, staticReads }),
    ...onePlace,
    // Feature PRs that each append an export at the end of a barrel collide on its last line.
    // A sorted barrel with one export per statement spreads their inserts over the file.
    "sorted-barrel": rule(
      "This barrel holds one re-export per statement, sorted by module and then by name",
      (filename) => SORTED_BARRELS.includes(relative(root, filename).replaceAll("\\", "/")),
      (context, report) => ({
        Program: () => {
          let previous = "";
          for (const statement of context.sourceCode.ast.body) {
            const single =
              statement.type === "ExportAllDeclaration" ||
              (statement.type === "ExportNamedDeclaration" &&
                statement.source !== null &&
                statement.declaration === null &&
                statement.specifiers.length === 1);
            if (!single) {
              report(statement);
              continue;
            }
            const exported =
              statement.type === "ExportAllDeclaration"
                ? statement.exported
                : statement.specifiers[0]?.exported;
            const name =
              exported === null || exported === undefined
                ? "*"
                : exported.type === "Identifier"
                  ? exported.name
                  : String(exported.value);
            const key = `${String(statement.source?.value)}\u0000${name}`.toLowerCase();
            if (key < previous) report(statement);
            previous = key;
          }
        }
      })
    ),
    "retired-terms": retiredTermsRule
  }
};

const scripts = "js,jsx,mjs,cjs";
const typed = "ts,tsx,mts,cts";

// Perfectionist sorts imports, exports and tables, but has no fluent-chain rule.
// Compare adjacent arguments without changing the combiner's duplicate-key type checks.
/** @type {import("eslint").Rule.RuleModule} */
const sortedTranslationChain = {
  meta: { schema: [], messages: { order: "Add translation areas in alphabetical order." } },
  create: (context) => ({
    CallExpression(node) {
      if (
        node.callee.type !== "MemberExpression" ||
        node.callee.computed ||
        node.callee.property.type !== "Identifier" ||
        node.callee.property.name !== "and" ||
        node.callee.object.type !== "CallExpression"
      )
        return;
      const previous = node.callee.object;
      const isStart =
        previous.callee.type === "Identifier" && previous.callee.name === "combineTranslations";
      const isAnd =
        previous.callee.type === "MemberExpression" &&
        !previous.callee.computed &&
        previous.callee.property.type === "Identifier" &&
        previous.callee.property.name === "and";
      if (!isStart && !isAnd) return;
      const before = previous.arguments[0];
      const after = node.arguments[0];
      if (
        before?.type === "Identifier" &&
        after?.type === "Identifier" &&
        before.name.localeCompare(after.name, "en-US", { sensitivity: "base" }) > 0
      ) {
        context.report({ node: after, messageId: "order" });
      }
    }
  })
};

const alphabetical = { type: "alphabetical", order: "asc" };

/** @type {import("eslint").Linter.Config[]} */
const config = [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "packages/postgres-store/migrations/**",
      // Third-party files and released App Kit versions, served as published; tests hold hashes.
      "packages/server/vendor/view-runtime/**",
      "packages/server/vendor/app-kit/**",
      // The source of the demo's seeded Apps: files the seed writes to an instance, built there
      // against the App Kit, and no part of this workspace's own code.
      "clients/demo/seed/apps/**",
      "**/.astro/**",
      "**/coverage/**",
      "**/playwright-report/**",
      "**/test-results/**"
    ]
  },
  {
    files: [`**/*.{${scripts},${typed}}`],
    // One parser for every source file lets the import rules follow imports across both kinds.
    languageOptions: { parser: tseslint.parser },
    // Inline directives never suppress a finding. ESLint warns about each one it meets, and
    // the collector counts that warning, so a directive is itself a baselined violation.
    linterOptions: { noInlineConfig: true },
    plugins: { catalyst: plugin, "import-x": importX },
    settings: importRules(root).settings,
    rules: {
      ...importRules(root).rules,
      ...Object.fromEntries(
        Object.keys(plugin.rules ?? {}).map((name) => [`catalyst/${name}`, "error"])
      ),
      // Each repository opts into the product vocabulary ratchet with its own measured baseline.
      "catalyst/retired-terms": "off",
      // These name the platform's own files, so the platform opts into them.
      ...Object.fromEntries(Object.keys(onePlace).map((name) => [`catalyst/${name}`, "off"]))
    }
  },
  {
    files: [`**/*.{${typed}}`],
    languageOptions: {
      parserOptions: { project: ["tsconfig.lint.json"], tsconfigRootDir: root }
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false }],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/return-await": ["error", "in-try-catch"],
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true }
      ]
    }
  },
  {
    files: [
      "packages/chat-ui/src/shared/i18n/translations.ts",
      "packages/chat-ui/src/shared/i18n/refusals.ts",
      "packages/chat-ui/src/studio/build-area/index.ts",
      "packages/chat-ui/src/studio/build-area/build-asset-kind.ts",
      "packages/chat-ui/src/studio/build-area/build-asset-kinds.ts"
    ],
    plugins: { perfectionist },
    rules: {
      "perfectionist/sort-imports": [
        "error",
        { ...alphabetical, groups: [], newlinesBetween: "ignore" }
      ],
      "perfectionist/sort-named-imports": ["error", alphabetical],
      "perfectionist/sort-exports": ["error", alphabetical],
      "perfectionist/sort-named-exports": ["error", alphabetical]
    }
  },
  {
    files: ["packages/chat-ui/src/shared/i18n/translations.ts"],
    plugins: {
      "chat-ui-registries": { rules: { "sorted-translation-chain": sortedTranslationChain } }
    },
    rules: { "chat-ui-registries/sorted-translation-chain": "error" }
  },
  {
    files: ["packages/chat-ui/src/shared/i18n/refusals.ts"],
    rules: {
      // Spreads and computed keys keep their precedence; only sort within those boundaries.
      "perfectionist/sort-objects": [
        "error",
        {
          ...alphabetical,
          partitionByComputedKey: true,
          useConfigurationIf: {
            matchesAstSelector:
              ":matches(VariableDeclarator[id.name=/^(APP_WORKFLOW_ROWS|DATA_STORE_ROWS|DATA_HANDOVER_ROWS|REFUSALS)$/] > ObjectExpression, VariableDeclarator[id.name=/^(APP_WORKFLOW_ROWS|DATA_STORE_ROWS|DATA_HANDOVER_ROWS|REFUSALS)$/] > TSSatisfiesExpression > ObjectExpression)"
          }
        },
        { type: "unsorted", useConfigurationIf: {} }
      ],
      "perfectionist/sort-arrays": [
        "error",
        {
          ...alphabetical,
          useConfigurationIf: {
            matchesAstSelector:
              "VariableDeclarator[id.name=/^WORKFLOW_DEFINITION_(SHARED_)?REASONS$/] > TSAsExpression > ArrayExpression"
          }
        },
        { type: "unsorted", useConfigurationIf: {} }
      ]
    }
  }
];

export default config;
