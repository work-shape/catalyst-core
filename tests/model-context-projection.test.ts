import { describe, expect, it, vi } from "vitest";
import {
  unknownToJsonValue,
  asAgentRunId,
  asClientInstanceId,
  asConversationId,
  asConversationAttachmentId,
  asManagedArtifactId,
  asManagedFileId,
  asMessageId,
  readAssistantWebSourceMetadata,
  type AttachmentManifest,
  type ChatMessage,
  type JsonObject,
  type ToolExecutionResult
} from "@work-shape/catalyst-core";
import {
  createAssistantFinalMetadata,
  createAssistantToolCallsMetadata,
  createModelVisibleToolOutput,
  createToolResultMetadata,
  cutResultHint,
  projectAgentVisibleHistory,
  selectRecentCompleteHistory
} from "../packages/agent-runtime/src/model-context-projection";
import {
  modelContentImages,
  modelContentText,
  modelContentWords
} from "@work-shape/catalyst-model-provider";
import { workspacePreviewImagesInputSchema } from "@work-shape/catalyst-tool-execution";

describe("model context projection", () => {
  // SPC-1: in a chat more than one person reads, the store names the sender of each person's
  // message; elsewhere it names none.
  it("names the sender in a marked first part of the person's turn, never in a system message", async () => {
    const message = (id: string, text: string, author?: ChatMessage["author"]): ChatMessage => ({
      id: asMessageId(id),
      clientInstanceId: asClientInstanceId("client_senders"),
      conversationId: asConversationId("conv_senders"),
      role: "user",
      text,
      createdAt: "2026-12-07T10:00:00.000Z",
      ...(author ? { author } : {})
    });
    const projected = await projectAgentVisibleHistory(
      [
        message("msg_1", "Can you check the totals?", {
          userId: "user-jana",
          displayLabel: "Jana\nWeber"
        }),
        message("msg_2", "Alone here.")
      ],
      { toolOutput: { maxTokens: 60000 } }
    );
    // Bedrock and Vertex move system messages into the system prompt: the name would leave the
    // thread and change the cached prompt start every turn.
    expect(projected.map((each) => each.role)).toEqual(["user", "user"]);
    expect(projected[0]?.content).toEqual([
      // A name never spans lines; what the person wrote stays apart from it.
      { type: "text", text: "[From: Jana Weber · Sent: Mon 2026-12-07 10:00]\n", turn: true },
      { type: "text", text: "Can you check the totals?" }
    ]);
    expect(modelContentWords(projected[0]?.content ?? "")).toBe("Can you check the totals?");
    expect(modelContentWords(projected[1]?.content ?? "")).toBe("Alone here.");
  });
  it("keeps refusal codes out of the model's words while retaining the stored error", async () => {
    const result: ToolExecutionResult = {
      status: "failed",
      error: {
        code: "not_allowed",
        message: "Du hast hier nicht das nötige Recht. Frag Mara.",
        details: { reason: "not_granted", action: "skill.write" }
      }
    };
    const projected = await createModelVisibleToolOutput(result, modelContextOptions());
    expect(projected.text).toContain("Frag Mara");
    expect(projected.text).not.toMatch(/not_allowed|not_granted|skill.write/u);
    expect(result.error.code).toBe("not_allowed");
  });
  it("keeps the operation a subagent must hand back for confirmation", async () => {
    const result: ToolExecutionResult = {
      status: "failed",
      error: {
        code: "confirmation_required",
        message: "Nothing ran. The parent still needs to make this call.",
        details: { operation: "demo.change", internalReason: "not_for_the_model" }
      }
    };
    const projected = await createModelVisibleToolOutput(result, modelContextOptions());
    expect(JSON.parse(projected.text)).toEqual({
      message: result.error.message,
      operation: "demo.change"
    });
  });
  it("round-trips assistant web sources and citations through message metadata", () => {
    const metadata = createAssistantFinalMetadata({
      runId: asAgentRunId("run_sources"),
      sources: [
        {
          id: "web_source_1",
          url: "https://example.com/source",
          title: "Example",
          provider: "openai-native"
        }
      ],
      citations: [
        {
          sourceId: "web_source_1",
          characterRange: {
            start: 4,
            end: 11
          }
        }
      ]
    });

    expect(readAssistantWebSourceMetadata(metadata)).toEqual({
      sources: [
        {
          id: "web_source_1",
          url: "https://example.com/source",
          title: "Example",
          provider: "openai-native"
        }
      ],
      citations: [
        {
          sourceId: "web_source_1",
          characterRange: {
            start: 4,
            end: 11
          }
        }
      ]
    });
  });

  it("replays tool calls and model-visible output without exposing private result fields", async () => {
    const runId = asAgentRunId("run_projection");
    const toolCall = {
      toolCallId: "toolcall_projection",
      toolName: "data.warehouse.render_view",
      input: {
        query: "select count(*) from customer_accounts",
        htmlTemplate: "<div>{{ROWS_JSON}}</div>"
      }
    };
    const result: ToolExecutionResult = {
      status: "success",
      output: {
        displayed: true,
        message: "Data has been displayed to the user."
      },
      privateOutput: {
        rows: [{ customerName: "Private Customer", balance: 1200000 }]
      },
      display: {
        kind: "private_hydrated_view",
        version: 1,
        data: {
          html: "<section>Private Customer balance: 1200000</section>"
        }
      }
    };
    const modelOutput = await createModelVisibleToolOutput(result, modelContextOptions());
    const messages = [
      createMessage("user", "Show me the account dashboard"),
      createMessage(
        "assistant",
        "",
        createAssistantToolCallsMetadata({ runId, toolCalls: [toolCall] })
      ),
      createMessage(
        "tool",
        modelOutput.text,
        createToolResultMetadata({
          runId,
          toolCall,
          result,
          modelOutput
        })
      )
    ];

    const projected = await projectAgentVisibleHistory(messages, modelContextOptions());
    const projectedJson = JSON.stringify(projected);

    expect(projected).toHaveLength(3);
    expect(projected[1]).toMatchObject({
      role: "assistant",
      toolCalls: [
        {
          toolCallId: "toolcall_projection",
          toolName: "data.warehouse.render_view",
          input: {
            query: "select count(*) from customer_accounts"
          }
        }
      ]
    });
    expect(projected[2]).toMatchObject({
      role: "tool",
      toolCallId: "toolcall_projection"
    });
    expect(modelContentText(projected[2]?.content ?? "")).toContain(
      "Data has been displayed to the user."
    );
    expect(JSON.stringify(messages[2]?.metadata)).toContain("Private Customer");
    expect(projectedJson).not.toContain("Private Customer");
    expect(projectedJson).not.toContain("1200000");
    expect(projectedJson).not.toContain("private_hydrated_view");
  });

  it("replays tool errors so the model can correct invalid tool calls", async () => {
    const runId = asAgentRunId("run_projection_error");
    const toolCall = {
      toolCallId: "toolcall_projection_error",
      toolName: "demo.echo",
      input: {
        text: 42
      }
    };
    const result: ToolExecutionResult = {
      status: "failed",
      error: {
        code: "validation_failed",
        message: "Tool input or output failed validation",
        details: {
          issues: [{ path: "text", message: "Expected string, received number" }]
        }
      }
    };
    const modelOutput = await createModelVisibleToolOutput(result, modelContextOptions());
    const projected = await projectAgentVisibleHistory(
      [
        createMessage(
          "assistant",
          "",
          createAssistantToolCallsMetadata({ runId, toolCalls: [toolCall] })
        ),
        createMessage(
          "tool",
          modelOutput.text,
          createToolResultMetadata({
            runId,
            toolCall,
            result,
            modelOutput
          })
        )
      ],
      modelContextOptions()
    );

    expect(projected[1]).toMatchObject({
      role: "tool",
      toolCallId: "toolcall_projection_error"
    });
    expect(modelContentText(projected[1]?.content ?? "")).toContain("validation_failed");
    expect(modelContentText(projected[1]?.content ?? "")).toContain("Expected string");
  });

  it("marks cancelled assistant final messages as incomplete in model-visible history", async () => {
    const runId = asAgentRunId("run_cancelled_projection");
    const projected = await projectAgentVisibleHistory(
      [
        createMessage(
          "assistant",
          "I started answering but was cut off",
          createAssistantFinalMetadata({
            runId,
            finishStatus: "cancelled",
            cancellationReason: "user_requested"
          })
        )
      ],
      modelContextOptions()
    );

    const content = modelContentText(projected[0]?.content ?? "");
    expect(content).toContain("I started answering but was cut off");
    expect(content).toContain("Assistant response stopped by the user before completion");
    expect(content).toContain("incomplete");
    expect(content).not.toContain("user_requested");
  });

  it("keeps tool-call blocks complete when selecting a bounded active history", async () => {
    const runId = asAgentRunId("run_projection_bounded");
    const toolCall = {
      toolCallId: "toolcall_projection_bounded",
      toolName: "view_document_page",
      input: {
        fileId: "file_contract",
        pageNumber: 6
      }
    };
    const result: ToolExecutionResult = {
      status: "success",
      output: {
        pageNumber: 6,
        status: "loaded"
      }
    };
    const modelOutput = await createModelVisibleToolOutput(result, modelContextOptions());
    const messages = [
      createMessage("user", "Earlier request"),
      createMessage(
        "assistant",
        "",
        createAssistantToolCallsMetadata({ runId, toolCalls: [toolCall] })
      ),
      createMessage(
        "tool",
        modelOutput.text,
        createToolResultMetadata({
          runId,
          toolCall,
          result,
          modelOutput
        })
      ),
      createMessage("assistant", "Page 6 loaded."),
      createMessage("user", "Did it work?")
    ];

    const selected = selectRecentCompleteHistory(messages, 4);

    expect(selected.map((message) => message.role)).toEqual([
      "assistant",
      "tool",
      "assistant",
      "user"
    ]);
    expect(selected[0]?.metadata).toMatchObject({
      agentRuntime: {
        kind: "assistant_tool_calls"
      }
    });
  });

  it("drops orphan tool outputs from projected provider context", async () => {
    const runId = asAgentRunId("run_projection_orphan");
    const toolCall = {
      toolCallId: "toolcall_projection_orphan",
      toolName: "view_document_page",
      input: {
        fileId: "file_contract",
        pageNumber: 6
      }
    };
    const result: ToolExecutionResult = {
      status: "success",
      output: {
        pageNumber: 6,
        status: "loaded"
      }
    };
    const modelOutput = await createModelVisibleToolOutput(result, modelContextOptions());
    const projected = await projectAgentVisibleHistory(
      [
        createMessage(
          "tool",
          modelOutput.text,
          createToolResultMetadata({
            runId,
            toolCall,
            result,
            modelOutput
          })
        ),
        createMessage("user", "Did it work?")
      ],
      modelContextOptions()
    );

    expect(projected.map((message) => message.role)).toEqual(["user"]);
  });

  it("projects user attachment manifests without embedding document text", async () => {
    const manifest: AttachmentManifest = {
      version: 1,
      attachments: [
        {
          kind: "document",
          fileId: asManagedFileId("file_contract"),
          attachmentId: asConversationAttachmentId("att_contract"),
          filename: "contract.pdf",
          byteSize: 1200,
          status: "ready",
          readable: true,
          modelContext: {
            section: "Attached documents",
            text: '- contract.pdf (fileId: file_contract, status: ready, size: 1200 bytes, format: pdf, words: 250). Use read_document({ "fileId": "file_contract", "mode": "full" }) to read the full prepared text. Use view_document_page({ "fileId": "file_contract", "pageNumber": 1 }) to visually inspect a specific PDF page when layout or images matter.'
          },
          metadata: {
            fileId: asManagedFileId("file_contract"),
            filename: "contract.pdf",
            byteSize: 1200,
            format: "pdf",
            wordCount: 250,
            warnings: []
          }
        }
      ]
    };
    const projected = await projectAgentVisibleHistory(
      [
        createMessage("user", "Summarize the attachment", {
          agentRuntime: {
            version: 1,
            kind: "user_message",
            attachmentManifest: manifest as unknown as JsonObject
          }
        })
      ],
      modelContextOptions()
    );

    const content = modelContentText(projected[0]?.content ?? "");
    expect(content).toContain("contract.pdf");
    expect(content).toContain('read_document({ "fileId": "file_contract", "mode": "full" })');
    expect(content).toContain("view_document_page");
    expect(content).not.toContain("Raw contract body");
  });

  it("projects user image attachments into visual context without embedding bytes in metadata", async () => {
    const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const manifest: AttachmentManifest = {
      version: 1,
      attachments: [
        {
          kind: "image",
          fileId: asManagedFileId("file_receipt"),
          attachmentId: asConversationAttachmentId("att_receipt"),
          filename: "receipt.png",
          mimeType: "image/png",
          byteSize: imageBytes.byteLength,
          status: "ready",
          readable: false,
          modelVisibility: {
            type: "image",
            mimeType: "image/png"
          },
          modelContext: {
            section: "Attached images",
            text: "- receipt.png (fileId: file_receipt, status: ready, mimeType: image/png, size: 8 bytes). The image is loaded directly into visual context when the provider supports image inputs."
          },
          metadata: {
            fileId: asManagedFileId("file_receipt"),
            filename: "receipt.png",
            mimeType: "image/png",
            byteSize: imageBytes.byteLength,
            format: "png",
            checksum: "checksum"
          }
        }
      ]
    };
    const metadata: JsonObject = {
      agentRuntime: {
        version: 1,
        kind: "user_message",
        attachmentManifest: manifest as unknown as JsonObject
      }
    };
    const projected = await projectAgentVisibleHistory(
      [createMessage("user", "What does the receipt show?", metadata)],
      {
        ...modelContextOptions(),
        clientInstanceId: asClientInstanceId("projection-client"),
        fileReader: {
          async readFile() {
            return {
              bytes: imageBytes,
              mimeType: "image/png"
            };
          }
        }
      }
    );

    expect(modelContentText(projected[0]?.content ?? "")).toContain("[Attached images]");
    expect(modelContentImages(projected[0]?.content ?? "")[0]?.data).toEqual(imageBytes);
    expect(JSON.stringify(metadata)).not.toContain("iVBOR");
  });

  it.each([
    ["with its attachment lines", true],
    ["without any line of text", false]
  ])("projects a picture sent without text %s", async (_case, withModelContext) => {
    const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    // The manifest as the message's metadata stores it.
    const attachmentManifest: JsonObject = {
      version: 1,
      attachments: [
        {
          kind: "image",
          fileId: "file_screenshot",
          attachmentId: "att_screenshot",
          filename: "screenshot.png",
          mimeType: "image/png",
          byteSize: imageBytes.byteLength,
          status: "ready",
          readable: false,
          modelVisibility: { type: "image", mimeType: "image/png" },
          ...(withModelContext
            ? {
                modelContext: {
                  section: "Attached images",
                  text: "- screenshot.png (fileId: file_screenshot)"
                }
              }
            : {}),
          metadata: { fileId: "file_screenshot", filename: "screenshot.png" }
        }
      ]
    };
    const projected = await projectAgentVisibleHistory(
      [
        createMessage("user", "", {
          agentRuntime: { version: 1, kind: "user_message", attachmentManifest }
        })
      ],
      {
        ...modelContextOptions(),
        clientInstanceId: asClientInstanceId("projection-client"),
        fileReader: {
          async readFile() {
            return { bytes: imageBytes, mimeType: "image/png" };
          }
        }
      }
    );

    const content = projected[0]?.content ?? "";
    expect(modelContentImages(content)[0]?.data).toEqual(imageBytes);
    // Providers refuse an empty text part, and the lines start the message without a gap.
    expect(
      Array.isArray(content) && content.filter((part) => part.type === "text" && !("turn" in part))
    ).toEqual(
      withModelContext
        ? [{ type: "text", text: "[Attached images]\n- screenshot.png (fileId: file_screenshot)" }]
        : []
    );
  });

  it("loads a derived attachment view without reading the original image", async () => {
    const bytes = new Uint8Array([255, 216, 255]);
    const artifactId = asManagedArtifactId("art_image_view");
    const readFile = vi.fn();
    const readArtifact = vi.fn(async () => ({ bytes, mimeType: "image/jpeg" }));
    const manifest: AttachmentManifest = {
      version: 1,
      attachments: [
        {
          kind: "image",
          fileId: asManagedFileId("file_original"),
          attachmentId: asConversationAttachmentId("att_photo"),
          filename: "photo.heic",
          byteSize: 400,
          status: "ready",
          modelVisibility: { type: "image", mimeType: "image/jpeg", artifactId }
        }
      ]
    };
    const projected = await projectAgentVisibleHistory(
      [
        createMessage("user", "Describe the photo", {
          agentRuntime: {
            version: 1,
            kind: "user_message",
            attachmentManifest: unknownToJsonValue(manifest)
          }
        })
      ],
      {
        ...modelContextOptions(),
        clientInstanceId: asClientInstanceId("projection-client"),
        fileReader: { readFile },
        artifactReader: { readArtifact }
      }
    );
    expect(modelContentImages(projected[0]?.content ?? "")[0]).toMatchObject({
      mimeType: "image/jpeg",
      data: bytes
    });
    expect(readArtifact).toHaveBeenCalledWith({
      clientInstanceId: asClientInstanceId("projection-client"),
      artifactId
    });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("loads model-visible image artifacts without storing base64 in history metadata", async () => {
    const runId = asAgentRunId("run_projection_image");
    const artifactId = asManagedArtifactId("art_page_image");
    const toolCall = {
      toolCallId: "toolcall_projection_image",
      toolName: "view_document_page",
      input: {
        fileId: "file_contract",
        pageNumber: 2
      }
    };
    const result: ToolExecutionResult = {
      status: "success",
      output: {
        fileId: "file_contract",
        pageNumber: 2,
        pageCount: 4,
        dpi: 160,
        image: {
          artifactId,
          mimeType: "image/png",
          byteSize: 8,
          checksum: "checksum"
        }
      },
      artifacts: [
        {
          artifactId,
          kind: "document.page_image",
          mimeType: "image/png",
          modelVisibility: {
            type: "image",
            mimeType: "image/png"
          },
          metadata: {
            fileId: "file_contract",
            pageNumber: 2,
            dpi: 160
          }
        }
      ]
    };
    const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const options = {
      ...modelContextOptions(),
      clientInstanceId: asClientInstanceId("projection-client"),
      artifactReader: {
        async readArtifact() {
          return {
            bytes: imageBytes,
            mimeType: "image/png"
          };
        }
      }
    };

    const modelOutput = await createModelVisibleToolOutput(result, options);
    const metadata = createToolResultMetadata({
      runId,
      toolCall,
      result,
      modelOutput
    });
    const projected = await projectAgentVisibleHistory(
      [
        createMessage(
          "assistant",
          "",
          createAssistantToolCallsMetadata({ runId, toolCalls: [toolCall] })
        ),
        createMessage("tool", modelOutput.text, metadata)
      ],
      options
    );

    expect(modelContentText(modelOutput.content)).toContain("[Visual context loaded]");
    expect(modelContentImages(modelOutput.content)).toHaveLength(1);
    // History is what earlier runs left: it names the image instead of loading it again.
    expect(modelContentImages(projected[1]?.content ?? "")).toEqual([]);
    expect(modelContentText(projected[1]?.content ?? "")).toContain(
      `fileId: file_contract, artifactId: ${artifactId}, mimeType: image/png, page: 2, dpi: 160`
    );
    expect(modelContentText(projected[1]?.content ?? "")).toContain("[Visual context not loaded:");
    expect(JSON.stringify(metadata)).not.toContain("iVBOR");
  });

  it("names an image of an earlier run by the values its tool takes", async () => {
    const preview = (id: string, metadata: JsonObject) => ({
      artifactId: asManagedArtifactId(id),
      kind: "artifact.preview_image",
      mimeType: "image/png",
      modelVisibility: { type: "image" as const, mimeType: "image/png" as const },
      metadata
    });
    const result: ToolExecutionResult = {
      status: "success",
      output: { status: "ready" },
      artifacts: [
        preview("art_preview_pdf_page", { sourceArtifactId: "art_pdf", pageNumber: 3 }),
        preview("art_preview_slide", { sourceArtifactId: "art_deck", slideNumber: 2 }),
        preview("art_preview_range", {
          sourceArtifactId: "art_sheet",
          sheet: "Costs",
          range: "A1:C4"
        }),
        preview("art_page_image", { fileId: "file_contract", pageNumber: 7, dpi: 160 })
      ]
    };

    const marker = (await createModelVisibleToolOutput(result, modelContextOptions(), "not_loaded"))
      .text;
    const named = marker
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) =>
        Object.fromEntries(
          line
            .slice(2)
            .split(", ")
            .map((pair) => pair.split(": "))
        )
      );

    expect(marker).toContain("[Visual context not loaded:");
    expect(marker).not.toContain("art_preview_");
    // What the marker names is what workspace.preview_images takes: the source and a selector.
    expect(
      workspacePreviewImagesInputSchema.parse({
        artifactId: named[0]?.artifactId,
        pages: [Number(named[0]?.page)]
      })
    ).toMatchObject({ artifactId: "art_pdf", pages: [3] });
    expect(
      workspacePreviewImagesInputSchema.parse({
        artifactId: named[1]?.artifactId,
        slides: [Number(named[1]?.slide)]
      })
    ).toMatchObject({ artifactId: "art_deck", slides: [2] });
    expect(
      workspacePreviewImagesInputSchema.parse({
        artifactId: named[2]?.artifactId,
        sheets: [named[2]?.sheet],
        ranges: [named[2]?.range]
      })
    ).toMatchObject({ artifactId: "art_sheet", sheets: ["Costs"], ranges: ["A1:C4"] });
    // A document page is asked for again by its file and page, as view_document_page takes them.
    expect(named[3]).toMatchObject({ fileId: "file_contract", page: "7" });
  });
});

describe("a tool result as the model reads it", () => {
  const options = { toolOutput: { maxTokens: 12000 } };
  const success = (output: unknown): ToolExecutionResult => ({ status: "success", output });

  it("is compact JSON with its keys in order, the same text whichever order they came in", async () => {
    const first = await createModelVisibleToolOutput(
      success({ rows: [{ name: "a", id: 1 }], count: 1 }),
      options
    );
    const second = await createModelVisibleToolOutput(
      success({ count: 1, rows: [{ id: 1, name: "a" }] }),
      options
    );

    expect(first.text).toBe('{"count":1,"rows":[{"id":1,"name":"a"}]}');
    expect(second.text).toBe(first.text);
  });

  it("is cut in the middle above the bound, the same way every time, with how to get the rest", async () => {
    const lines = Array.from({ length: 20000 }, (_, index) => `line ${index}`).join("\n");
    const call = { toolName: "workspace.exec", toolCallId: "call_exec" };
    const cut = async () => createModelVisibleToolOutput(success(lines), options, "loaded", call);

    const first = await cut();
    const second = await cut();

    expect(first.text).toBe(second.text);
    expect(first.text.length).toBeLessThanOrEqual(12000 * 4);
    expect(first.text.startsWith("line 0\nline 1\n")).toBe(true);
    expect(first.text.endsWith("line 19999")).toBe(true);
    const leftOut = /Characters (\d+) to (\d+) are left out here/u.exec(first.text);
    const from = Number(leftOut?.[1]);
    expect(first.text).toContain(`[Result cut for the model: ${lines.length} characters`);
    expect(first.text.slice(0, from)).toBe(lines.slice(0, from));
    expect(first.text).toContain(`tool_result.read {"id":"call_exec","offset":${from}}`);
    expect(first.text).toContain(cutResultHint("workspace.exec"));
    expect(first.notice).toMatchObject({ type: "tool_output_bounded", maxTokens: 12000 });
  });
});

function createMessage(
  role: ChatMessage["role"],
  text: string,
  metadata?: JsonObject
): ChatMessage {
  return {
    id: asMessageId(`msg_${role}_${text.length}_${Math.random().toString(36).slice(2)}`),
    clientInstanceId: asClientInstanceId("projection-client"),
    conversationId: asConversationId("conv_projection"),
    role,
    text,
    createdAt: "2026-06-14T00:00:00.000Z",
    metadata
  };
}

function modelContextOptions() {
  return {
    toolOutput: {
      maxTokens: 60000
    }
  };
}
