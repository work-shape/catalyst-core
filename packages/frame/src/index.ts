/** A reference to the current record. It carries no grant or record contents. */
export interface ChatReference {
  readonly type: string;
  readonly id: string;
}

/** Supplied by the host. A page can render even when there is no chat. */
export interface CatalystPageProps {
  readonly user: { readonly id: string; readonly displayName: string };
  readonly openChat?: (reference: ChatReference) => void;
  readonly closeChat?: () => void;
}

/** The host supplies the component type so this contract needs no router or UI runtime. */
export interface CatalystPage<Component> {
  readonly path: string;
  readonly label: string;
  readonly component: Component;
}

export interface CatalystApp<Component> {
  readonly version: 1;
  readonly id: string;
  readonly name: string;
  readonly pages: readonly CatalystPage<Component>[];
}

export function defineCatalystApp<Component>(
  app: Omit<CatalystApp<Component>, "version">
): CatalystApp<Component> {
  return { ...app, version: 1 };
}

export interface PageRegistry<Component> {
  readonly pages: readonly CatalystPage<Component>[];
  readonly startPage: CatalystPage<Component>;
  readonly findPage: (path: string) => CatalystPage<Component> | undefined;
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Assemble trusted, statically imported pages. Check all contributions before mounting any. */
export function createPageRegistry<Component>(
  apps: readonly CatalystApp<Component>[],
  startPath?: string
): PageRegistry<Component> {
  const ids = new Set<string>();
  const byPath = new Map<string, CatalystPage<Component>>();
  for (const app of apps) {
    if (app.version !== 1) throw new Error(`Unsupported contract version for ${app.id}`);
    if (typeof app.id !== "string" || !slug.test(app.id) || !app.name.trim() || !app.pages.length) {
      throw new Error(`Invalid app: ${app.id}. Expected an id, a name and at least one page.`);
    }
    if (ids.has(app.id)) throw new Error(`Duplicate app id: ${app.id}`);
    ids.add(app.id);
    for (const page of app.pages) {
      const { path, label, component } = page;
      if (
        !path.startsWith("/") ||
        !path
          .slice(1)
          .split("/")
          .every((part) => slug.test(part))
      ) {
        throw new Error(`Invalid static path in ${app.id}: ${path}`);
      }
      if (!label.trim() || component == null) {
        throw new Error(`Missing label or component for ${path}`);
      }
      if (byPath.has(path)) throw new Error(`Duplicate page path: ${path}`);
      // The assembler may reuse or edit its input after mounting.
      byPath.set(path, Object.freeze({ path, label, component }));
    }
  }

  const pages = Object.freeze(Array.from(byPath.values()));
  const startPage = startPath === undefined ? pages[0] : byPath.get(startPath);
  if (!startPage) throw new Error(`Missing start page: ${startPath ?? "no apps registered"}`);
  return {
    pages,
    startPage,
    findPage: (path: string) => byPath.get(path)
  };
}
