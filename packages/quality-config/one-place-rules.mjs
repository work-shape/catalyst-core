import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Rules that keep one place for something a refactor gathered: each reports the way around
 * that place and names it. They read the platform's own files, so a repository opts in.
 *
 * @typedef {import("eslint").Rule.RuleContext} Context
 * @typedef {import("eslint").Rule.Node} Node
 * @typedef {import("estree").Node} AnyNode
 * @typedef {import("typescript").Type} Type
 * @typedef {import("typescript").TypeChecker} Checker
 * @typedef {{ file: string, count: number, why: string }} Exemption
 * @typedef {{
 *   root: string,
 *   rule: (
 *     message: string,
 *     inScope: (filename: string) => boolean,
 *     visit: (context: Context, report: (node: AnyNode) => void) => import("eslint").Rule.RuleListener
 *   ) => import("eslint").Rule.RuleModule,
 *   packageAt: (filename: string) => { directory: string } | undefined,
 *   keyName: (key: AnyNode, computed: boolean) => string | undefined
 * }} Helpers
 */

/**
 * Files that keep a finding of a rule on purpose: `count` is how many the file holds, one more
 * is a finding, and `why` says what makes them no way around the one place.
 * @type {Record<string, Exemption[]>}
 */
const exemptions = {
  "caller-presence": [
    {
      file: "packages/auth/src/identity-resolving-auth-adapter.ts",
      count: 1,
      why: "authentication builds the identity from the claims of the token it verified"
    },
    {
      file: "packages/core/src/personal-api-keys.ts",
      count: 1,
      why: "narrows a right by the scopes the key carries, which it reads next"
    },
    {
      file: "packages/core/src/audit.ts",
      count: 1,
      why: "records the key's id as the credential of the audit event"
    },
    {
      file: "packages/agent-runtime/src/agent-run-worker.ts",
      count: 2,
      why: "carries the key's actor and scopes into the run's authorization"
    },
    {
      file: "packages/server/src/access/personal-api-keys-service.ts",
      count: 1,
      why: "after callerPresence, tells a key that carries its scopes from one its person confirmed"
    },
    {
      file: "packages/server/src/routes/connection-routes.ts",
      count: 1,
      why: "after callerPresence, narrows to the key to read its id"
    },
    {
      file: "packages/tool-execution/src/operation-execution.ts",
      count: 1,
      why: "asks whether the call carries a key's scopes, which the scope check reads next"
    }
  ],
  "file-type-table": [
    {
      file: "packages/core/src/pages.ts",
      count: 1,
      why: "the Content-Type a served page file is sent with, charset included, for the web types a page serves (css, fonts, source maps) and not a file's type"
    },
    {
      file: "packages/server/src/app-kit-runtime.ts",
      count: 1,
      why: "the Content-Type of the App Kit's own runtime files as they are served"
    },
    {
      file: "packages/server/src/view-runtime.ts",
      count: 1,
      why: "the Content-Type of the view runtime's own vendored files as they are served"
    },
    {
      file: "packages/data-stores/src/knowledge/open-document.ts",
      count: 1,
      why: "keyed by a Knowledge document's accepted format, not a file name: the type a browser view of it is sent with, markdown as plain text"
    },
    {
      file: "packages/app-kit/src/client.ts",
      count: 1,
      why: "names a PDF download: a name without .pdf gets it, nothing reads a type from it; the App Kit runs in an App and does not load core"
    },
    {
      file: "packages/server/src/platform/platform-docs.ts",
      count: 1,
      why: "picks the markdown pages of the platform's own reference folder by path"
    },
    {
      file: "packages/client-assembly/scripts/platform-docs.ts",
      count: 1,
      why: "picks the markdown pages of the platform's own reference folder by path"
    },
    {
      file: "packages/connections/src/schema-check.ts",
      count: 1,
      why: "tells the module's source from its build by its own URL"
    },
    {
      file: "packages/docs/scripts/check-site.mjs",
      count: 2,
      why: "the documentation site's own check serves its built pages, without core"
    }
  ],
  "store-binding": [
    {
      file: "packages/postgres-store/src/postgres-file-store.ts",
      count: 1,
      why: "hands the conversation's touch to the file store as a dependency; it is no store method"
    }
  ]
};

/**
 * Reports the nodes of a file beyond what its exemption allows, once the file is read.
 * @param {string} name
 * @param {string} file
 * @param {(node: AnyNode) => void} report
 */
const counted = (name, file, report) => {
  const allowed = exemptions[name]?.find((entry) => entry.file === file)?.count ?? 0;
  /** @type {AnyNode[]} */
  const found = [];
  return {
    /** @param {AnyNode} node */
    add: (node) => found.push(node),
    flush: () => found.slice(allowed).forEach(report)
  };
};

/**
 * Whether a type, a member of it or the constraint of a type parameter is one of `names`, by its
 * own name, its alias or a class it extends.
 * @param {Type} type
 * @param {Set<string>} names
 * @param {Checker} checker
 * @returns {boolean}
 */
const isNamedType = (type, names, checker) => {
  if (type.isUnionOrIntersection()) return type.types.some((t) => isNamedType(t, names, checker));
  if ([type.getSymbol()?.name, type.aliasSymbol?.name].some((name) => name && names.has(name)))
    return true;
  // A type parameter stands for its constraint; any other type is its own.
  const constraint = checker.getBaseConstraintOfType(type);
  if (constraint && constraint !== type) return isNamedType(constraint, names, checker);
  return type.isClassOrInterface()
    ? checker.getBaseTypes(type).some((base) => isNamedType(base, names, checker))
    : false;
};

/**
 * A typed check of a node, where the file has type information. Undefined where it has none.
 * @param {Context} context
 */
const typesOf = (context) => {
  const services = context.sourceCode.parserServices;
  if (!services?.program) return undefined;
  const checker = services.program.getTypeChecker();
  return {
    /** @param {AnyNode} node @param {Set<string>} names */
    isNamed: (node, names) => isNamedType(services.getTypeAtLocation(node), names, checker),
    /** @param {AnyNode} node */
    isPromise: (node) =>
      isNamedType(services.getTypeAtLocation(node), new Set(["Promise"]), checker)
  };
};

/**
 * Each static read of one of `members` from an object: a member access, or a property of a
 * destructuring pattern. `onRead` gets the read and the node that holds the object.
 * @param {Helpers["keyName"]} keyName
 * @param {string[]} members
 * @param {(read: AnyNode, object: AnyNode) => void} onRead
 * @returns {import("eslint").Rule.RuleListener}
 */
const memberReads = (keyName, members, onRead) => ({
  MemberExpression: (node) => {
    const name = keyName(node.property, node.computed);
    if (name !== undefined && members.includes(name) && node.object.type !== "Super")
      onRead(node, node.object);
  },
  ObjectPattern: (node) => {
    // The object is the value destructured where it is written out; a parameter's is its own.
    const { parent } = node;
    const object =
      parent.type === "VariableDeclarator" && parent.id === node && parent.init
        ? parent.init
        : parent.type === "AssignmentExpression" && parent.left === node
          ? parent.right
          : node;
    for (const item of node.properties) {
      const name = item.type === "Property" ? keyName(item.key, item.computed) : undefined;
      if (name !== undefined && members.includes(name)) onRead(item, object);
    }
  }
});

/**
 * The node with any optional chain or non-null assertion written around it.
 * @param {AnyNode} node
 * @returns {Node}
 */
const wrapped = (node) => {
  let current = /** @type {Node} */ (node);
  while (
    current.parent &&
    ["ChainExpression", "TSNonNullExpression"].includes(String(current.parent.type))
  )
    current = current.parent;
  return current;
};

/** The extensions of core's one table of file types, read from it. Empty where it is not. */
const tableExtensions = () => {
  const table = resolve(dirname(fileURLToPath(import.meta.url)), "../core/src/file-types.ts");
  try {
    const body = readFileSync(table, "utf8").match(/MEDIA_TYPES_BY_EXTENSION[^{]*\{([^}]*)\}/);
    return new Set([...(body?.[1] ?? "").matchAll(/^\s*"?([a-z0-9]+)"?\s*:/gm)].map((m) => m[1]));
  } catch {
    return new Set();
  }
};

const mediaType =
  /^(?:application|audio|font|image|message|model|multipart|text|video)\/[\w.+-]+(?:\s*;.*)?$/u;

/** @param {Helpers} helpers */
export const onePlaceRules = ({ root, rule, packageAt, keyName }) => {
  /** @param {string} filename */
  const fileOf = (filename) => relative(root, filename).replaceAll("\\", "/");
  const extensions = tableExtensions();
  /** @param {unknown} value */
  const isExtension = (value) =>
    typeof value === "string" && extensions.has(value.replace(/^\./u, "").toLowerCase());
  /** @param {AnyNode | null | undefined} node */
  const isMediaType = (node) =>
    node?.type === "Literal" && typeof node.value === "string" && mediaType.test(node.value);

  return {
    "caller-presence": rule(
      "Who stands behind a call is read in core's identity.ts only: use callerPresence, asPersonWithoutKey or isPersonInOwnSession instead of reading keyScopes or delegatedActor off an identity",
      (filename) =>
        packageAt(filename) !== undefined && fileOf(filename) !== "packages/core/src/identity.ts",
      (context, report) => {
        const types = typesOf(context);
        if (!types) return {};
        const findings = counted("caller-presence", fileOf(context.filename), report);
        const identities = new Set(["AuthenticatedUser", "AuthenticatedIdentity"]);
        /**
         * Whether a read decides something: it, or the `kind` read from it, is compared,
         * negated or taken as a condition. A condition that only copies what it tests, as in
         * `actor.delegatedActor ? { delegatedActor: actor.delegatedActor } : {}`, decides
         * nothing; nor does handing the value on.
         * @param {AnyNode} read
         */
        const decides = (read) => {
          let node = wrapped(read);
          const { parent } = node;
          if (
            parent?.type === "MemberExpression" &&
            parent.object === node &&
            keyName(parent.property, parent.computed) === "kind"
          )
            node = wrapped(parent);
          const holder = node.parent;
          if (holder?.type === "BinaryExpression")
            return ["==", "===", "!=", "!=="].includes(holder.operator);
          if (holder?.type === "UnaryExpression") return holder.operator === "!";
          let test = node;
          while (test.parent?.type === "LogicalExpression" && test.parent.operator !== "??")
            test = test.parent;
          const around = test.parent;
          if (around?.type === "ConditionalExpression" && around.test === test)
            return !context.sourceCode
              .getText(around.consequent)
              .includes(context.sourceCode.getText(read));
          return (
            test !== node ||
            (["IfStatement", "WhileStatement", "DoWhileStatement", "ForStatement"].includes(
              around?.type ?? ""
            ) &&
              /** @type {{ test?: AnyNode }} */ (around).test === test)
          );
        };
        return {
          ...memberReads(keyName, ["keyScopes", "delegatedActor"], (read, object) => {
            if (!types.isNamed(object, identities)) return;
            if (read.type === "MemberExpression") {
              if (decides(read)) findings.add(read);
              return;
            }
            // A destructured value is followed to each of its reads.
            const value = read.type === "Property" ? read.value : undefined;
            const local =
              value?.type === "Identifier"
                ? value
                : value?.type === "AssignmentPattern" && value.left.type === "Identifier"
                  ? value.left
                  : undefined;
            if (!local) {
              findings.add(read);
              return;
            }
            let scope = /** @type {import("eslint").Scope.Scope | null} */ (
              context.sourceCode.getScope(/** @type {Node} */ (read))
            );
            while (scope && !scope.set.has(local.name)) scope = scope.upper;
            for (const reference of scope?.set.get(local.name)?.references ?? [])
              if (reference.isRead() && decides(reference.identifier))
                findings.add(reference.identifier);
          }),
          "Program:exit": findings.flush
        };
      }
    ),
    "file-type-table": rule(
      "File types come from core's file-types.ts: use mediaTypeOfFileName or fileExtensionOfMediaType instead of a table of extensions or an extension check",
      (filename) =>
        packageAt(filename) !== undefined && fileOf(filename) !== "packages/core/src/file-types.ts",
      (context, report) => {
        const findings = counted("file-type-table", fileOf(context.filename), report);
        return {
          ObjectExpression: (node) => {
            const pairs = node.properties.filter(
              (item) =>
                item.type === "Property" &&
                isExtension(keyName(item.key, item.computed)) &&
                isMediaType(item.value)
            );
            if (pairs.length > 0) findings.add(node);
          },
          ArrayExpression: (node) => {
            const [first, second] = node.elements;
            if (
              node.elements.length === 2 &&
              first?.type === "Literal" &&
              isExtension(first.value) &&
              isMediaType(second)
            )
              findings.add(node);
          },
          CallExpression: (node) => {
            const [argument] = node.arguments;
            if (
              node.callee.type === "MemberExpression" &&
              keyName(node.callee.property, node.callee.computed) === "endsWith" &&
              argument?.type === "Literal" &&
              typeof argument.value === "string" &&
              argument.value.startsWith(".") &&
              isExtension(argument.value)
            )
              findings.add(node);
          },
          "Program:exit": findings.flush
        };
      }
    ),
    "source-json": rule(
      "A document source reads an answer's JSON with readSourceJson from connections/src/document-source/http-kit.ts, which bounds and closes it",
      (filename) => {
        const file = fileOf(filename);
        return (
          file.startsWith("packages/connections/src/document-source/") ||
          file.startsWith("packages/connections/src/web/") ||
          /-connector$/u.test(packageAt(filename)?.directory ?? "")
        );
      },
      (context, report) => {
        const types = typesOf(context);
        return {
          CallExpression: (node) => {
            if (
              node.callee.type === "MemberExpression" &&
              keyName(node.callee.property, node.callee.computed) === "json" &&
              node.arguments.length === 0 &&
              (types?.isPromise(node) ?? true)
            )
              report(node);
          }
        };
      }
    ),
    "store-binding": rule(
      "A Postgres store is bound from its operations with bindOperations in postgres-store/src/bind-operations.ts, not by a method that hands the connection to its operation",
      (filename) => {
        const file = fileOf(filename);
        return (
          file.startsWith("packages/postgres-store/src/") &&
          file !== "packages/postgres-store/src/bind-operations.ts"
        );
      },
      (context, report) => {
        /**
         * The call a method is: its body, awaited or not, or the one statement that returns it.
         * @param {AnyNode} method
         */
        const forwardedCall = (method) => {
          if (method.type !== "ArrowFunctionExpression" && method.type !== "FunctionExpression")
            return undefined;
          let body = method.body;
          if (body.type === "BlockStatement") {
            const [only] = body.body;
            if (body.body.length !== 1 || only?.type !== "ReturnStatement" || !only.argument)
              return undefined;
            body = only.argument;
          }
          if (body.type === "AwaitExpression") body = body.argument;
          return body.type === "CallExpression" ? body : undefined;
        };
        const findings = counted("store-binding", fileOf(context.filename), report);
        return {
          /** @param {AnyNode} node */
          "ObjectExpression > Property": (node) => {
            if (node.type !== "Property") return;
            const method = node.value;
            const call = forwardedCall(method);
            if (
              !call ||
              (method.type !== "ArrowFunctionExpression" && method.type !== "FunctionExpression")
            )
              return;
            const [connection, ...rest] = call.arguments;
            // The method hands on its own arguments as they are, after the connection.
            const own = method.params.map((param) =>
              param.type === "Identifier" ? param.name : undefined
            );
            if (
              connection?.type !== "Identifier" ||
              rest.length !== own.length ||
              rest.some(
                (argument, index) => argument.type !== "Identifier" || argument.name !== own[index]
              )
            )
              return;
            // The connection is a parameter of a function around the method, never its own.
            const variable = context.sourceCode
              .getScope(/** @type {Node} */ (connection))
              .references.find((reference) => reference.identifier === connection)?.resolved;
            const definition = variable?.defs[0];
            if (definition?.type === "Parameter" && definition.node !== method) findings.add(node);
          },
          "Program:exit": findings.flush
        };
      }
    ),
    "api-error-details": rule(
      "A refusal's details are read from ApiError's typed details and reason, not parsed from its payload",
      (filename) => fileOf(filename).startsWith("packages/chat-ui/src/"),
      (context, report) => {
        const types = typesOf(context);
        if (!types) return {};
        const errors = new Set(["ApiError"]);
        return memberReads(keyName, ["payload"], (read, object) => {
          if (types.isNamed(object, errors)) report(read);
        });
      }
    )
  };
};
