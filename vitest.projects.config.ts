import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";

// Discover persistence and module-lifetime requirements separately. Follow runtime imports through
// test support, including re-exports, so a new test cannot silently join the pure pool by
// hiding its database access behind a helper. Type-only imports are erased by Vitest.
//
// Tests live in the root `tests/` (integration tests that span packages) and in
// `packages/<pkg>/test/` (tests of one package). A tag before `.test.ts` says what a file needs;
// the file itself says why, in a comment at its top:
// - `.tooling.test.ts`: runs real tools; `pnpm test:tooling`, never the product suite.
// - `.isolated.test.ts`: needs a fresh module graph (an isolated fork) even without a module mock.
// - `.source.test.ts`: reads source from disk; the PR check always runs it (scripts/changed-tests.mjs).
// - `.built.test.ts`: loads a package's `dist`; the PR check runs it after its build.
// A file may carry several tags, as `ui-chart.isolated.source.test.ts`.

/** The test files of the repository, root-relative: root `tests/` and every package's `test/`. */
export function testFiles(root: string): string[] {
  const rootTests = readdirSync(resolve(root, "tests"), { recursive: true })
    .filter((file): file is string => typeof file === "string" && file.endsWith(".test.ts"))
    .map((file) => resolve(root, "tests", file));
  const packages = resolve(root, "packages");
  const packageTests = (existsSync(packages) ? readdirSync(packages, { withFileTypes: true }) : [])
    .filter(
      (entry) => entry.isDirectory() && existsSync(resolve(root, "packages", entry.name, "test"))
    )
    .flatMap((entry) =>
      readdirSync(resolve(root, "packages", entry.name, "test"), { recursive: true })
        .filter((file): file is string => typeof file === "string" && /\.test\.tsx?$/.test(file))
        .map((file) => resolve(root, "packages", entry.name, "test", file))
    );
  return [...rootTests, ...packageTests]
    .map((file) => relative(root, file).replaceAll("\\", "/"))
    .sort();
}

/** The tags of a test file: `ui-chart.isolated.source.test.ts` has `isolated` and `source`. */
export function testTags(file: string): Set<string> {
  const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.test\.tsx?$/, "");
  return new Set(name.split(".").slice(1));
}

/** The tooling tests, for `vitest.tooling.config.ts` and the product suite's exclusions. */
export function toolingFiles(root: string): string[] {
  return testFiles(root).filter((file) => testTags(file).has("tooling"));
}

/** Test support is followed through imports: root `tests/` and each package's `test/`. */
function isTestSource(root: string, file: string) {
  const path = relative(root, file).replaceAll("\\", "/");
  return path.startsWith("tests/") || /^packages\/[^/]+\/test\//.test(path);
}

export function testProjects(root: string) {
  const modules = new Map<string, { isolate: boolean; postgres: boolean; imports: string[] }>();
  function module(file: string) {
    const cached = modules.get(file);
    if (cached) return cached;
    const text = readFileSync(file, "utf8");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
    const result = { isolate: false, postgres: false, imports: [] as string[] };
    modules.set(file, result);
    function dependency(specifier: string) {
      if (specifier === "postgres" || specifier.startsWith("@work-shape/catalyst-postgres-store"))
        result.postgres = true;
      if (!specifier.startsWith(".")) return;
      const target = resolve(dirname(file), specifier);
      if (target.startsWith(resolve(root, "packages/postgres-store") + "/")) result.postgres = true;
      const found = [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`].find(
        (candidate) => existsSync(candidate) && /\.[cm]?[jt]sx?$/.test(candidate)
      );
      if (found && isTestSource(root, found)) result.imports.push(found);
    }
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause?.isTypeOnly) continue;
        if (
          clause?.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          !clause.name &&
          clause.namedBindings.elements.every((element) => element.isTypeOnly)
        )
          continue;
        if (ts.isStringLiteralLike(statement.moduleSpecifier))
          dependency(statement.moduleSpecifier.text);
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        if (
          statement.exportClause &&
          ts.isNamedExports(statement.exportClause) &&
          statement.exportClause.elements.every((element) => element.isTypeOnly)
        )
          continue;
        if (statement.moduleSpecifier && ts.isStringLiteralLike(statement.moduleSpecifier))
          dependency(statement.moduleSpecifier.text);
      }
    }
    function runtimeEffects(node: ts.Node) {
      // SSR cannot consume a requested connection draft through React effects. Its writers
      // must not leave that handoff in a shared worker for another file to render.
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "openConnectionDraft"
      )
        result.isolate = true;
      // Module mocks replace cached imports for the rest of a non-isolated worker.
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "vi" &&
        ["mock", "doMock"].includes(node.expression.name.text)
      )
        result.isolate = true;
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      ) {
        const specifier = node.arguments[0];
        if (specifier && ts.isStringLiteralLike(specifier)) dependency(specifier.text);
      }
      if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === "POSTGRES_STORE_TEST_DATABASE_URL"
      )
        result.postgres = true;
      if (
        ts.isElementAccessExpression(node) &&
        node.argumentExpression &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "POSTGRES_STORE_TEST_DATABASE_URL"
      )
        result.postgres = true;
      if (
        ts.isBindingElement(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "POSTGRES_STORE_TEST_DATABASE_URL"
      )
        result.postgres = true;
      ts.forEachChild(node, runtimeEffects);
    }
    runtimeEffects(source);
    return result;
  }
  function requirements(
    file: string,
    seen = new Set<string>()
  ): { postgres: boolean; isolate: boolean } {
    if (seen.has(file)) return { postgres: false, isolate: false };
    seen.add(file);
    const result = module(file);
    const children = result.imports.map((dependency) => requirements(dependency, seen));
    return {
      postgres: result.postgres || children.some((child) => child.postgres),
      isolate:
        testTags(relative(root, file).replaceAll("\\", "/")).has("isolated") ||
        result.isolate ||
        children.some((child) => child.isolate)
    };
  }
  const files = testFiles(root).filter((file) => !testTags(file).has("tooling"));
  const classified = files.map((file) => ({ file, ...requirements(resolve(root, file)) }));
  return {
    pure: classified.filter((file) => !file.postgres && !file.isolate).map(({ file }) => file),
    postgres: classified.filter((file) => file.postgres && !file.isolate).map(({ file }) => file),
    isolated: classified.filter((file) => file.isolate).map(({ file }) => file)
  };
}
