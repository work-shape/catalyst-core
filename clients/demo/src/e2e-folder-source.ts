import type { ConnectorTypeDefinition } from "@work-shape/catalyst-client-assembly";
import { DocumentSourceError } from "@work-shape/catalyst-core";
import { z } from "zod";

// A document source of the browser suite, with a form of its own: the New connection dialog
// offers it beside an MCP server and a REST API. It reaches nothing. Its folders are fixed
// here, and the secret `refused-secret` is refused by its test, as a wrong one would be.

const FOLDER_ACCESS_MAX = 5;
const EXCLUDE_MAX = 50;

const settings = z
  .object({
    accountId: z.string().min(1),
    region: z.literal("eu"),
    testFolderId: z.string().min(1).default("100"),
    // The folders its (absent) operations would work in: only the Connection page edits it.
    folderAccess: z
      .strictObject({
        folders: z.array(z.string().min(1)).min(1).max(FOLDER_ACCESS_MAX),
        exclude: z.array(z.string().min(1).max(500)).max(EXCLUDE_MAX).optional()
      })
      .optional()
  })
  .strict();

const REFUSED_SECRET = "refused-secret";

/** The folders by id, and the text of each item in them. */
const FOLDERS: Record<string, { id: string; name: string; text: string }[]> = {
  "100": [
    { id: "item-handbook", name: "handbook.txt", text: "The handbook of the folder source." }
  ],
  "200": [{ id: "item-other", name: "other.txt", text: "Outside the folder of the handbook." }]
};

/** The folders a person walks by name: each with its name and the folder it lies in. */
const TREE: Record<string, { name: string; parent?: string }> = {
  "300": { name: "Projects" },
  "310": { name: "Harbour Street 12", parent: "300" },
  "311": { name: "Contracts", parent: "310" },
  "312": { name: "Plans", parent: "310" },
  "313": { name: "Archive", parent: "310" },
  "320": { name: "Mill Lane 4", parent: "300" },
  "330": { name: "Station Road 7", parent: "300" },
  "340": { name: "Archive", parent: "300" },
  "400": { name: "Finance" },
  "410": { name: "Invoices", parent: "400" },
  "420": { name: "Payroll", parent: "400" },
  "500": { name: "Templates" }
};

function treePath(id: string): string {
  const folder = TREE[id];
  if (folder === undefined) return "/";
  const above = folder.parent === undefined ? "" : treePath(folder.parent);
  return `${above === "/" ? "" : above}/${folder.name}`;
}

const MODIFIED_AT = "2026-10-01T08:00:00.000Z";

export const folderSourceConnector: ConnectorTypeDefinition = {
  type: "test_folders",
  description: "Fixed folders of the browser suite. It reaches nothing.",
  settingsSchema: settings,
  authSchemes: ["client_credentials"],
  secretFields: ["clientSecret"],
  catalog: [],
  // The suite's `egress.allow` permits it; nothing is sent.
  target: () => ({ protocol: "https", host: "127.0.0.1", port: 8443 }),
  limits: { callTimeoutMs: 5_000, resultMaxBytes: 16 * 1024, maxParallelCalls: 4 },
  form: {
    title: { en: "Test folders", de: "Testordner" },
    description: {
      en: "Fixed folders of the browser suite.",
      de: "Feste Ordner der Browser-Tests."
    },
    service: "test-folders",
    authScheme: "client_credentials",
    settings: { region: "eu" },
    fields: [
      { label: { en: "Account ID", de: "Konto-ID" }, setting: "accountId" },
      {
        label: { en: "Test folder ID", de: "ID des Testordners" },
        help: {
          en: "The connection test reads this folder.",
          de: "Der Verbindungstest liest diesen Ordner."
        },
        setting: "testFolderId",
        optional: true
      },
      { label: { en: "Client secret", de: "Client-Secret" }, secret: true }
    ]
  },
  folderAccess: {
    setting: "folderAccess",
    maxFolders: FOLDER_ACCESS_MAX,
    maxExcludes: EXCLUDE_MAX
  },
  documentSource: {
    list: ({ boundary }) =>
      Promise.resolve({
        items: boundary.folderIds.flatMap((folderId) =>
          (FOLDERS[folderId] ?? []).map((item) => ({
            id: item.id,
            version: "1",
            path: `/${item.name}`,
            name: item.name,
            mime: "text/plain",
            size: Buffer.byteLength(item.text),
            modifiedAt: MODIFIED_AT,
            parents: [folderId]
          }))
        )
      }),
    folders({ parentId }) {
      if (parentId !== undefined && TREE[parentId] === undefined) {
        return Promise.reject(new DocumentSourceError("not_found", "The folder is gone"));
      }
      return Promise.resolve({
        folder:
          parentId === undefined
            ? { id: "0", name: "Test folders", path: "/" }
            : { id: parentId, name: TREE[parentId]?.name ?? "", path: treePath(parentId) },
        folders: Object.entries(TREE)
          .filter(([, folder]) => folder.parent === parentId)
          .map(([id, folder]) => ({ id, name: folder.name }))
      });
    },
    changes: () => Promise.resolve({ kind: "not_offered" }),
    async *fetch({ itemId }) {
      const item = Object.values(FOLDERS)
        .flat()
        .find((entry) => entry.id === itemId);
      if (item === undefined) throw new DocumentSourceError("not_found", "The item is gone");
      yield new TextEncoder().encode(item.text);
    }
  },
  test: (context) =>
    Promise.resolve({
      status:
        context.credentialFor(context.target)?.secret === REFUSED_SECRET ? "unauthorized" : "ready"
    }),
  execute: () => Promise.reject(new Error("The folder source has no operations"))
};
