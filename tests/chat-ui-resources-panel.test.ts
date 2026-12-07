import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup, TranslationProvider } from "./chat-ui-render-harness";
import {
  createApiClient,
  type ConversationResourceListItem,
  type ProjectFileView,
  type StructuredDataResourceResponse
} from "@work-shape/catalyst-api-client";
import {
  formatStructuredDataValue,
  groupConversationResources,
  groupProjectContents,
  isResourcesPanelAvailable,
  resolveResourcesPanelOpen,
  ResourcesPanelToggle,
  structuredDataToTsv,
  conversationFileFromResource,
  createConversationFilePanelEntry,
  findSourceFileResource,
  findSourceFileResourceByAttachmentId,
  getSourceFilePreviewKind,
  SourceFilePreview
} from "./support/chat-ui";

const resources: ConversationResourceListItem[] = [
  {
    resourceId: "structured",
    resourceType: "structured_data",
    title: "Customer record",
    createdAt: "2026-07-30T12:00:00.000Z",
    updatedAt: "2026-07-30T12:00:00.000Z",
    preview: {
      kind: "structured_data",
      structuredDataResourceId: "structured_1"
    }
  },
  {
    resourceId: "analysis-new",
    resourceType: "analysis",
    title: "New analysis",
    createdAt: "2026-07-30T11:00:00.000Z",
    updatedAt: "2026-07-30T11:00:00.000Z",
    preview: {
      kind: "typed_display",
      display: { kind: "html.rendered", data: { html: "<p>Analysis</p>" } }
    }
  },
  {
    resourceId: "analysis-old",
    resourceType: "analysis",
    title: "Old analysis",
    createdAt: "2026-07-30T10:00:00.000Z",
    updatedAt: "2026-07-30T10:00:00.000Z",
    preview: {
      kind: "typed_display",
      display: { kind: "html.rendered", data: { html: "<p>Analysis</p>" } }
    }
  },
  {
    resourceId: "generated",
    resourceType: "generated_file",
    title: "Report.pdf",
    createdAt: "2026-07-30T09:00:00.000Z",
    updatedAt: "2026-07-30T09:00:00.000Z",
    preview: { kind: "artifact", artifactId: "artifact_1" },
    download: {
      kind: "artifact",
      artifactId: "artifact_1",
      filename: "Report.pdf"
    }
  },
  {
    resourceId: "source",
    resourceType: "source_file",
    attachmentId: "attachment_1",
    title: "Input.pdf",
    mimeType: "application/pdf",
    createdAt: "2026-07-30T08:00:00.000Z",
    updatedAt: "2026-07-30T08:00:00.000Z",
    preview: { kind: "source_file", fileId: "file_1" },
    download: {
      kind: "source_file",
      fileId: "file_1",
      filename: "Input.pdf"
    }
  }
];

const structuredData: StructuredDataResourceResponse = {
  id: "structured_1",
  resourceKey: "customer",
  title: "Customer record",
  revision: 1,
  createdAt: "2026-07-30T12:00:00.000Z",
  updatedAt: "2026-07-30T12:00:00.000Z",
  sections: [
    {
      key: "identity",
      label: "Identität",
      fields: [
        {
          key: "name",
          label: "Name",
          value: "Ada Lovelace",
          attention: { reason: "uncertain", message: "Scan is unclear" }
        },
        { key: "revenue", label: "Umsatz", value: 1234.5 },
        { key: "active", label: "Aktiv", value: true }
      ]
    }
  ]
};

describe("Resources panel model", () => {
  it("is available only inside a persisted conversation", () => {
    expect(isResourcesPanelAvailable({ enabled: true, conversationId: undefined })).toBe(false);
    expect(isResourcesPanelAvailable({ enabled: true, conversationId: "conversation_1" })).toBe(
      true
    );
    expect(isResourcesPanelAvailable({ enabled: false, conversationId: "conversation_1" })).toBe(
      false
    );
  });

  it("routes uploaded Excel workbooks to the source-file preview", () => {
    expect(
      getSourceFilePreviewKind(
        "Cosmic_Cafe_REPAIRED.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      )
    ).toBe("spreadsheet");
    expect(getSourceFilePreviewKind("archive.zip", "application/zip")).toBeUndefined();

    const workbookResource: ConversationResourceListItem = {
      resourceId: "source-workbook",
      resourceType: "source_file",
      attachmentId: "attachment_workbook",
      title: "Cosmic_Cafe_REPAIRED.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      createdAt: "2026-08-03T09:00:00.000Z",
      updatedAt: "2026-08-03T09:00:00.000Z",
      preview: { kind: "source_file", fileId: "file_workbook" },
      download: {
        kind: "source_file",
        fileId: "file_workbook",
        filename: "Cosmic_Cafe_REPAIRED.xlsx"
      }
    };
    const entry = createConversationFilePanelEntry({
      client: createApiClient({ baseUrl: "https://example.test" }),
      conversationId: "conversation_1",
      file: conversationFileFromResource(workbookResource)
    });
    const markup = renderToStaticMarkup(
      createElement(TranslationProvider, { children: null, locale: "de" }, entry.node)
    );

    expect(markup).toContain("animate-spin");
    expect(markup).not.toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
  });

  it("resolves a committed attachment to its source-file preview resource", () => {
    expect(findSourceFileResource(resources, "file_1")?.resourceId).toBe("source");
    expect(findSourceFileResource(resources, "missing")).toBeUndefined();
    expect(findSourceFileResourceByAttachmentId(resources, "attachment_1")?.resourceId).toBe(
      "source"
    );
    expect(findSourceFileResourceByAttachmentId(resources, "missing")).toBeUndefined();
  });

  it("keeps an uploaded original as the download when its preview is an artifact", () => {
    const file = conversationFileFromResource({
      resourceId: "uploaded-office",
      resourceType: "source_file",
      attachmentId: "attachment_docx",
      title: "Proposal.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      createdAt: "2026-08-03T09:00:00.000Z",
      updatedAt: "2026-08-03T09:00:00.000Z",
      preview: {
        kind: "artifact",
        artifactId: "artifact_preview",
        mimeType: "application/pdf"
      },
      download: {
        kind: "source_file",
        fileId: "file_original",
        filename: "Proposal.docx"
      }
    });

    expect(file.preview).toMatchObject({
      kind: "artifact",
      artifact: { artifactId: "artifact_preview" }
    });
    expect(file.download).toEqual({ kind: "source_file", fileId: "file_original" });
    expect(file.filename).toBe("Proposal.docx");
  });

  it("groups in product order, hides empty sections, and preserves server order", () => {
    const grouped = groupConversationResources(
      resources.filter((resource) => resource.resourceType !== "generated_file")
    );

    expect(grouped.map((section) => section.type)).toEqual([
      "structured_data",
      "structured_result",
      "source_file"
    ]);
    expect(grouped[1]?.resources.map((resource) => resource.resourceId)).toEqual([
      "analysis-new",
      "analysis-old"
    ]);
  });

  it("keeps the file sections of a chat outside a project and drops them in a project", () => {
    expect(groupConversationResources(resources).map((section) => section.type)).toEqual([
      "structured_data",
      "structured_result",
      "generated_file",
      "source_file"
    ]);
    expect(
      groupConversationResources(resources, { inProject: true }).map((section) => section.type)
    ).toEqual(["structured_data", "structured_result"]);
  });

  describe("the one list of a chat in a project", () => {
    const projectFile = (
      path: string,
      origin: ProjectFileView["origin"],
      rest: Partial<ProjectFileView> = {}
    ): ProjectFileView => ({
      path,
      version: 1,
      byteSize: 1200,
      mimeType: "application/octet-stream",
      origin,
      updatedAt: "2026-07-30T08:00:00.000Z",
      ...rest
    });
    const rows = (files: ProjectFileView[], chat = resources) =>
      groupProjectContents({ files, resources: chat, conversationId: "conversation_1" }).map(
        (group) => [
          group.type,
          group.entries.map((entry) =>
            entry.kind === "project_file" ? entry.file.path : `chat:${entry.resource.title}`
          )
        ]
      );

    it("shows a chat file once where this chat made the folder's version of it", () => {
      expect(
        rows([
          projectFile("Input.pdf", "upload", {
            conversationId: "conversation_1",
            updatedAt: "2026-07-30T08:00:01.000Z"
          })
        ])
      ).toEqual([
        ["documents", ["Input.pdf"]],
        ["created", ["chat:Report.pdf"]]
      ]);
    });

    it("keeps a newer draft of the chat beside the folder's version, the newest per name", () => {
      const made = (resourceId: string, createdAt: string): ConversationResourceListItem => ({
        resourceId,
        resourceType: "generated_file",
        title: resourceId,
        createdAt,
        updatedAt: createdAt,
        preview: { kind: "artifact", artifactId: resourceId },
        download: { kind: "artifact", artifactId: resourceId, filename: "Offer.docx" }
      });
      const [created] = groupProjectContents({
        files: [
          projectFile("Offer.docx", "agent", {
            conversationId: "conversation_1",
            updatedAt: "2026-07-30T09:00:00.000Z"
          })
        ],
        resources: [
          made("first", "2026-07-30T09:00:00.000Z"),
          made("second", "2026-07-30T10:00:00.000Z"),
          made("third", "2026-07-30T11:00:00.000Z")
        ],
        conversationId: "conversation_1"
      });
      expect(
        created?.entries.map((entry) =>
          entry.kind === "project_file"
            ? [entry.file.path, entry.chatFile?.resourceId]
            : `chat:${entry.resource.resourceId}`
        )
      ).toEqual(["chat:third", ["Offer.docx", undefined]]);
    });

    it("does not merge a chat file with another chat's folder file of its name", () => {
      expect(
        rows([
          projectFile("archive/Input.pdf", "upload", {
            conversationId: "conversation_2",
            updatedAt: "2026-07-31T08:00:00.000Z"
          })
        ])
      ).toEqual([
        ["documents", ["chat:Input.pdf", "archive/Input.pdf"]],
        ["created", ["chat:Report.pdf"]]
      ]);
    });

    it("groups instructions, notes, documents and created files in that order", () => {
      expect(
        rows(
          [
            projectFile("Offer.docx", "agent"),
            projectFile("Scan.pdf", "upload"),
            projectFile("Readme.md", "upload"),
            projectFile("notes/Findings.md", "agent"),
            projectFile("AGENTS.md", "person")
          ],
          []
        )
      ).toEqual([
        ["instructions", ["AGENTS.md"]],
        ["notes", ["notes/Findings.md"]],
        ["documents", ["Readme.md", "Scan.pdf"]],
        ["created", ["Offer.docx"]]
      ]);
    });

    it("puts this chat's files first in a group and marks them, then the newest", () => {
      const [documents] = groupProjectContents({
        files: [
          projectFile("Newest.pdf", "upload", { updatedAt: "2026-08-02T08:00:00.000Z" }),
          projectFile("Older.pdf", "upload", { updatedAt: "2026-08-01T08:00:00.000Z" }),
          projectFile("Mine.pdf", "upload", { conversationId: "conversation_1" })
        ],
        resources: [],
        conversationId: "conversation_1"
      });
      expect(documents?.entries.map((entry) => entry.thisChat)).toEqual([true, false, false]);
      expect(
        documents?.entries.map((entry) => (entry.kind === "project_file" ? entry.file.path : ""))
      ).toEqual(["Mine.pdf", "Newest.pdf", "Older.pdf"]);
    });
  });

  it("opens only populated panels while respecting explicit preferences", () => {
    expect(
      resolveResourcesPanelOpen({
        preference: undefined,
        roomBeside: true,
        hasResources: true
      })
    ).toBe(true);
    expect(
      resolveResourcesPanelOpen({
        preference: "open",
        roomBeside: true,
        hasResources: false
      })
    ).toBe(false);
    expect(
      resolveResourcesPanelOpen({
        preference: "closed",
        roomBeside: true,
        hasResources: true
      })
    ).toBe(false);
    expect(
      resolveResourcesPanelOpen({
        preference: undefined,
        roomBeside: false,
        hasResources: true
      })
    ).toBe(false);
  });

  it("formats copy-all text as escaped TSV", () => {
    const data: StructuredDataResourceResponse = {
      ...structuredData,
      sections: [
        {
          key: "notes",
          label: "Notes",
          fields: [
            {
              key: "detail",
              label: "Detail",
              value: "line\tone\nnext"
            },
            {
              key: "quote",
              label: "Quote",
              value: 'A "quoted" value'
            }
          ]
        }
      ]
    };

    expect(structuredDataToTsv(data, "en")).toBe(
      'Section\tField\tValue\nNotes\tDetail\t"line\tone\nnext"\nNotes\tQuote\t"A ""quoted"" value"'
    );
  });

  it("shows a string that is exactly an ISO date in the user's locale", () => {
    expect(formatStructuredDataValue("1984-03-07", "de")).toBe("07.03.1984");
    expect(formatStructuredDataValue("1984-03-07", "en")).toBe("03/07/1984");
    for (const value of ["2023-02-29", "1984-03-07T10:00"]) {
      expect(formatStructuredDataValue(value, "de")).toBe(value);
    }
  });

  it("copies ISO dates in the user's locale", () => {
    const data: StructuredDataResourceResponse = {
      ...structuredData,
      sections: [
        {
          key: "person",
          label: "Person",
          fields: [{ key: "birthDate", label: "Geburtsdatum", value: "1984-03-07" }]
        }
      ]
    };

    expect(structuredDataToTsv(data, "de")).toBe(
      "Section\tField\tValue\nPerson\tGeburtsdatum\t07.03.1984"
    );
  });
});

describe("Resources panel rendering", () => {
  // Felix, 2026-12-07: showing and hiding the card is one button in one place. Open or closed
  // it is the same element with the same box; only its icon, its state and its shadow differ.
  it("keeps one toggle in one place whether the card is open or closed", () => {
    const toggle = (expanded: boolean) =>
      renderToStaticMarkup(
        createElement(
          TranslationProvider,
          { children: null, locale: "en" as const },
          createElement(ResourcesPanelToggle, { expanded, onToggle: () => undefined })
        )
      );
    const box = (markup: string) =>
      markup
        .replace(/<svg.*?<\/svg>/su, "")
        .replace(/ aria-(?:expanded|controls)="[^"]*"/gu, "")
        .replace(/ shadow-(?:overlay|control)\b/u, "");
    expect(toggle(true)).toContain('aria-expanded="true"');
    expect(toggle(false)).toContain('aria-expanded="false"');
    expect(toggle(false)).toContain("shadow-overlay");
    expect(box(toggle(true))).toBe(box(toggle(false)));
  });

  it("renders cookie-authenticated source images through the browser-managed URL", () => {
    const client = createApiClient({ baseUrl: "https://example.test" });
    const markup = renderToStaticMarkup(
      createElement(
        TranslationProvider,
        { children: null, locale: "de" },
        createElement(SourceFilePreview, {
          client,
          conversationId: "conversation/1",
          attachmentId: "attachment 1",
          fileId: "file 1",
          filename: "Screenshot.png",
          mimeType: "image/png"
        })
      )
    );

    expect(markup).toContain(
      'src="https://example.test/api/v1/conversations/conversation%2F1/files/file%201/content"'
    );
  });

  it("renders source PDFs through the browser using the original file", () => {
    const client = createApiClient({ baseUrl: "https://example.test" });
    const markup = renderToStaticMarkup(
      createElement(
        TranslationProvider,
        { children: null, locale: "de" },
        createElement(SourceFilePreview, {
          client,
          conversationId: "conversation/1",
          attachmentId: "attachment 1",
          fileId: "file 1",
          filename: "Input.pdf",
          mimeType: "application/pdf"
        })
      )
    );

    expect(markup).toContain('<iframe title="Input.pdf"');
    expect(markup).toContain(
      'src="https://example.test/api/v1/conversations/conversation%2F1/files/file%201/content"'
    );
  });
});
