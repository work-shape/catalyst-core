// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableIframePageLoading":true,"disableIframePageLoading":false}}

import {
  APP_BRIDGE_CONNECTION_CALL_REMOVED,
  APP_BRIDGE_MARK,
  APP_BRIDGE_VERSION,
  type AppBridgeContext
} from "@work-shape/catalyst-api-contract";
import { act, createElement, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, type ApiUser, type ApprovalRequestView } from "@work-shape/catalyst-api-client";
import { UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import { item } from "./chat-ui-inbox-harness";
import { WorkspaceApiClientProvider } from "@work-shape/catalyst-chat-ui/workspace-api-client";
import { renderToStaticMarkup, TranslationProvider } from "./chat-ui-render-harness";
import {
  ApprovalRevisionHostProvider,
  createTranslationContext,
  FrameApprovalWait,
  LivePagePreview,
  tellRefusal,
  createQueryKeys
} from "./support/chat-ui";
import {
  callResultMessage,
  contextMessage,
  createFrameCalls,
  createPageBridge,
  feedbackResultMessage,
  frameCallFailure,
  pdfResultMessage,
  PageHostProvider,
  workflowRunResultMessage,
  frameSessionProof,
  useFrameCallTexts,
  type ArrivedMessage,
  type FrameCallAnswer,
  type FrameCalls,
  type FrameTestRun,
  type FrameWorkflowRunAnswer
} from "@work-shape/catalyst-chat-ui/pages";

const NOT_ASKED = { code: "failed", message: "not asked" };

// The calls a Page asks the interface to make: what the bridge does with a call message, and
// how the interface names the frame to the instance.
// Every test here fails without the change: the bridge read no call of a Page, and the
// interface had no way to make one.

const context: AppBridgeContext = {
  viewer: { kind: "member", id: "user-1", displayName: "Anna Beispiel" },
  workspace: null,
  locale: "de",
  theme: {
    surfaceColor: "#ffffff",
    backgroundColor: "#f6f6f4",
    textColor: "#1b1b1a",
    mutedTextColor: "#6b6b68",
    borderColor: "#e3e3df",
    accentColor: "#2f6fed",
    accentStrongColor: "#1f4fb8"
  },
  mode: "light",
  pageId: "page-1",
  fileSetNumber: 2,
  initialRoute: "/"
};

/** The windows of a shown Page: the holding document in the frame, and the Page inside it. */
function frames() {
  const posted: { message: unknown; targetOrigin: string }[] = [];
  const page = {
    postMessage(message: unknown, targetOrigin: string) {
      posted.push({ message, targetOrigin });
    }
  };
  const holder = { length: 1, 0: page };
  const from = (source: unknown, data: unknown, origin = "null"): ArrivedMessage => ({
    data,
    origin,
    source
  });
  const message = (body: object) => ({ [APP_BRIDGE_MARK]: APP_BRIDGE_VERSION, ...body });
  return { posted, page, holder, from, message };
}

describe("a call a Page asks the interface to make", () => {
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  function bridge(
    calls: FrameCalls | undefined,
    onCallWaits?: (runId: string) => void,
    onTestRun?: (run: FrameTestRun) => void
  ) {
    const windows = frames();
    let frame: { length: number; [index: number]: unknown } | undefined = windows.holder;
    const made = createPageBridge({
      frame: () => frame,
      session: "s-1",
      context: () => context,
      onNavigate: () => undefined,
      onResize: () => undefined,
      calls: () => calls,
      ...(onCallWaits ? { onCallWaits } : {}),
      ...(onTestRun ? { onTestRun } : {})
    });
    return {
      ...windows,
      made,
      setFrame(next: typeof frame) {
        frame = next;
      }
    };
  }

  it("serializes personal writes, rejects foreign frames and answers a failed write without server text", async () => {
    const mutations: unknown[] = [];
    const { made, posted, page, from, message } = bridge({
      can: () => Promise.resolve(undefined),
      run: () => Promise.reject(new Error("not asked")),
      workflowRun: () => Promise.reject(new Error("not asked")),
      writeStorage: async (mutation) => {
        mutations.push(mutation);
        if (mutations.length === 1) throw new Error("private provider text");
      }
    });
    const first = {
      type: "storage_write",
      session: "s-1",
      requestId: "r-1",
      mutation: { type: "set", key: "note", value: "first" }
    };
    made.receive(from({}, message(first)));
    made.receive(from(page, message({ ...first, session: "another-session" })));
    expect(mutations).toEqual([]);
    made.receive(from(page, message(first)));
    made.receive(
      from(page, message({ ...first, requestId: "r-2", mutation: { type: "remove", key: "note" } }))
    );
    await settled();
    expect(mutations).toEqual([first.mutation, { type: "remove", key: "note" }]);
    expect(posted.map((item) => item.message)).toEqual([
      message({ type: "storage_result", session: "s-1", requestId: "r-1", ok: false }),
      message({ type: "storage_result", session: "s-1", requestId: "r-2", ok: true })
    ]);
  });

  it("is made once, and its answer goes to the Page under the id the Page gave it", async () => {
    const ran: unknown[] = [];
    const { made, posted, page, from, message } = bridge({
      writeStorage: () => Promise.resolve(),
      can: () => Promise.resolve({ load: "allow", save: "deny" }),
      run: (call) => {
        ran.push(call);
        return Promise.resolve({ ok: true, result: { runId: "run-1", status: "done", result: 7 } });
      },
      workflowRun: () => Promise.reject(new Error("not asked"))
    });

    made.receive(from(page, message({ type: "ready" })));
    await settled();
    // The context names what the viewer may do with each action.
    expect(posted).toEqual([
      {
        message: contextMessage("s-1", { ...context, can: { load: "allow", save: "deny" } }),
        targetOrigin: "*"
      }
    ]);

    const call = { type: "action", session: "s-1", requestId: "r-1", name: "load", input: {} };
    made.receive(from(page, message(call)));
    // A call that names another session, or comes from another window, is not made.
    made.receive(from(page, message({ ...call, session: "other" })));
    made.receive(from({ postMessage() {} }, message(call)));
    await settled();

    expect(ran).toEqual([{ [APP_BRIDGE_MARK]: APP_BRIDGE_VERSION, ...call }]);
    expect(posted.at(-1)).toEqual({
      message: callResultMessage("s-1", "r-1", {
        ok: true,
        result: { runId: "run-1", status: "done", result: 7 }
      }),
      targetOrigin: "*"
    });
    expect(posted).toHaveLength(2);
  });

  it("is answered to nobody when the frame shows another document by then", async () => {
    const { made, posted, page, from, message, setFrame } = bridge({
      writeStorage: () => Promise.resolve(),
      can: () => Promise.resolve(undefined),
      run: () => Promise.resolve({ ok: false, error: { code: "failed", message: "No" } }),
      workflowRun: () => Promise.reject(new Error("not asked"))
    });

    made.receive(
      from(
        page,
        message({ type: "action", session: "s-1", requestId: "r-1", name: "load", input: {} })
      )
    );
    setFrame({ length: 1, 0: { postMessage() {} } });
    await settled();

    expect(posted).toEqual([]);
  });

  // DAILY-WINS 9: a call held for an approval is said by the host over the frame, so the
  // bridge tells it which run waits, for that answer alone and only to a frame still shown.
  it("tells the host which run waits when a call is held for an approval", async () => {
    const answers: FrameCallAnswer[] = [
      { ok: true, result: { runId: "run-held", status: "pending_approval" } },
      { ok: true, result: { runId: "run-done", status: "done", result: 1 } },
      { ok: true, result: { status: "dry_run", message: "Would send", result: {} } },
      { ok: false, error: { code: "forbidden", message: "No" } }
    ];
    const waits: string[] = [];
    const { made, page, from, message, setFrame } = bridge(
      {
        writeStorage: () => Promise.resolve(),
        can: () => Promise.resolve(undefined),
        run: () => Promise.resolve(answers.shift() ?? { ok: false, error: NOT_ASKED }),
        workflowRun: () => Promise.reject(new Error("not asked"))
      },
      (runId) => waits.push(runId)
    );
    const call = (requestId: string) =>
      from(page, message({ type: "action", session: "s-1", requestId, name: "send", input: {} }));

    for (const requestId of ["r-1", "r-2", "r-3", "r-4"]) {
      made.receive(call(requestId));
      await settled();
    }
    expect(waits).toEqual(["run-held"]);

    // A frame that shows another document by the answer has nobody waiting on it.
    answers.push({ ok: true, result: { runId: "run-late", status: "pending_approval" } });
    made.receive(call("r-5"));
    setFrame({ length: 1, 0: { postMessage() {} } });
    await settled();
    expect(waits).toEqual(["run-held"]);
  });

  // Fails before DP-1: a test run the draft started looked like a live one in the frame.
  it("tells the host of a test run a call of the draft started, and of each read of it", async () => {
    const test = {
      id: "wfr-7",
      workflow: "notify-clients",
      status: "running" as const,
      mode: "test" as const,
      workflowRevision: { kind: "draft" as const, number: 7 }
    };
    const reads: FrameWorkflowRunAnswer[] = [
      { ok: true, run: test },
      { ok: true, run: { ...test, status: "done", simulatedSteps: ["send"] } },
      { ok: true, run: { id: "wfr-8", workflow: "notify-clients", status: "done" } }
    ];
    const answers: FrameCallAnswer[] = [
      {
        ok: true,
        result: { runId: "op-1", status: "done", result: { id: "wfr-7", mode: "test" } }
      },
      { ok: true, result: { runId: "op-2", status: "done", result: { id: "wfr-8", mode: "live" } } }
    ];
    const shown: FrameTestRun[] = [];
    const { made, page, from, message } = bridge(
      {
        writeStorage: () => Promise.resolve(),
        can: () => Promise.resolve(undefined),
        run: () => Promise.resolve(answers.shift() ?? { ok: false, error: NOT_ASKED }),
        workflowRun: () => Promise.resolve(reads.shift() ?? { ok: false, error: NOT_ASKED })
      },
      undefined,
      (run) => shown.push(run)
    );
    const call = (requestId: string) =>
      from(page, message({ type: "action", session: "s-1", requestId, name: "notify", input: {} }));
    const read = (requestId: string, runId: string) =>
      from(page, message({ type: "workflow_run", session: "s-1", requestId, runId }));

    // The call's answer names a test run: the host reads it once for which revision ran.
    made.receive(call("r-1"));
    await settled();
    await settled();
    expect(shown).toEqual([test]);
    // The Page's own reads tell the rest, such as the steps that were simulated.
    made.receive(read("r-2", "wfr-7"));
    await settled();
    expect(shown.at(-1)).toMatchObject({ status: "done", simulatedSteps: ["send"] });
    // A live run is no test run, and a read of one tells the host nothing.
    made.receive(call("r-3"));
    await settled();
    made.receive(read("r-4", "wfr-8"));
    await settled();
    expect(shown).toHaveLength(2);
  });

  // Fails before the removal: the bridge made the call of a Connection operation the Page named.
  it("refuses the retired free call of a Connection at once and calls nothing", async () => {
    const ran: unknown[] = [];
    const { made, posted, page, from, message } = bridge({
      writeStorage: () => Promise.resolve(),
      can: () => Promise.resolve(undefined),
      run: (call) => {
        ran.push(call);
        return Promise.resolve({ ok: true, result: { runId: "run-1", status: "done" } });
      },
      workflowRun: () => Promise.reject(new Error("not asked"))
    });

    // What `connections.call` of kits 1.0.0 to 1.3.0 still sends.
    made.receive(
      from(
        page,
        message({
          type: "connection_call",
          session: "s-1",
          requestId: "r-1",
          connection: "crm",
          operation: "list",
          input: {}
        })
      )
    );
    await settled();

    expect(ran).toEqual([]);
    expect(posted).toEqual([
      {
        message: callResultMessage("s-1", "r-1", {
          ok: false,
          error: { ...APP_BRIDGE_CONNECTION_CALL_REMOVED }
        }),
        targetOrigin: "*"
      }
    ]);
  });

  // Fails without APP-6a: the bridge took no read of a Workflow Run, so a Page that started one
  // could not follow it.
  it("reads a Workflow Run for the Page and answers it under the id the Page gave the read", async () => {
    const read: string[] = [];
    const run = { id: "wfr-1", workflow: "visit-log-entries", status: "done" as const, output: 1 };
    const { made, posted, page, from, message } = bridge({
      writeStorage: () => Promise.resolve(),
      can: () => Promise.resolve(undefined),
      run: () => Promise.reject(new Error("not asked")),
      workflowRun: (runId) => {
        read.push(runId);
        return Promise.resolve({ ok: true, run });
      }
    });

    made.receive(
      from(
        page,
        message({ type: "workflow_run", session: "s-1", requestId: "r-2", runId: "wfr-1" })
      )
    );
    // A read that carries more than the run's id is no message of the bridge.
    made.receive(
      from(
        page,
        message({ type: "workflow_run", session: "s-1", requestId: "r-3", runId: "wfr-1", x: 1 })
      )
    );
    await settled();

    expect(read).toEqual(["wfr-1"]);
    expect(posted).toEqual([
      { message: workflowRunResultMessage("s-1", "r-2", { ok: true, run }), targetOrigin: "*" }
    ]);
  });

  // Fails before LU-6: the bridge read no comment of a Page.
  it("sends a Page's feedback once and answers it under the id the Page gave, and refuses it where the frame cannot send any", async () => {
    const texts: string[] = [];
    const { made, posted, page, from, message } = bridge({
      writeStorage: () => Promise.resolve(),
      can: () => Promise.resolve(undefined),
      run: () => Promise.reject(new Error("not asked")),
      workflowRun: () => Promise.reject(new Error("not asked")),
      sendFeedback: (text) => {
        texts.push(text);
        return Promise.resolve({ ok: true });
      }
    });
    const comment = {
      type: "feedback",
      session: "s-1",
      requestId: "r-1",
      text: " Die Summe fehlt. "
    };
    made.receive(from(page, message(comment)));
    // A comment that names the App itself is no message of the bridge: the interface names it.
    made.receive(from(page, message({ ...comment, requestId: "r-2", app: "other-app" })));
    made.receive(from(page, message({ ...comment, requestId: "r-3", text: "   " })));
    await settled();
    expect(texts).toEqual(["Die Summe fehlt."]);
    expect(posted).toEqual([
      { message: feedbackResultMessage("s-1", "r-1", { ok: true }), targetOrigin: "*" }
    ]);

    // Calls that bring no way to send feedback, such as a draft's capture, refuse at once.
    const without = bridge({
      writeStorage: () => Promise.resolve(),
      can: () => Promise.resolve(undefined),
      run: () => Promise.reject(new Error("not asked")),
      workflowRun: () => Promise.reject(new Error("not asked"))
    });
    without.made.receive(without.from(without.page, without.message(comment)));
    await settled();
    expect(without.posted).toEqual([
      {
        message: feedbackResultMessage("s-1", "r-1", {
          ok: false,
          error: { code: "not_available", message: "This frame cannot make calls." }
        }),
        targetOrigin: "*"
      }
    ]);
  });

  // Fails before PDF-1: the bridge read no print of a Page.
  it("prints a Page's HTML once and answers the PDF's bytes under the id the Page gave", async () => {
    const asked: unknown[] = [];
    const bytes = new TextEncoder().encode("%PDF-1.7 fixture").buffer;
    const failed: [string, string][] = [];
    const windows = frames();
    const made = createPageBridge({
      frame: () => windows.holder,
      session: "s-1",
      context: () => context,
      onNavigate: () => undefined,
      onResize: () => undefined,
      onCallFailed: (name, code) => failed.push([name, code]),
      calls: () => ({
        writeStorage: () => Promise.resolve(),
        can: () => Promise.resolve(undefined),
        run: () => Promise.reject(new Error("not asked")),
        workflowRun: () => Promise.reject(new Error("not asked")),
        renderPdf: (request) => {
          asked.push(request);
          return Promise.resolve(
            asked.length === 1
              ? { ok: true, pdf: bytes }
              : { ok: false, error: { code: "pdf_too_many_pages", message: "Too long." } }
          );
        }
      })
    });
    const { page, from, message, posted } = windows;
    const print = {
      type: "pdf",
      session: "s-1",
      requestId: "r-1",
      html: "<h1>Bericht</h1>",
      options: { format: "A4", landscape: true, margin: { top: "15mm" } }
    };
    made.receive(from(page, message(print)));
    // A print that names an address, or a margin that is no length, is no message of the bridge.
    made.receive(from(page, message({ ...print, requestId: "r-2", url: "https://pdf.example" })));
    made.receive(
      from(page, message({ ...print, requestId: "r-3", options: { margin: { top: "1;x" } } }))
    );
    made.receive(from(page, message({ ...print, requestId: "r-4" })));
    await settled();
    expect(asked).toEqual([
      { html: print.html, options: print.options },
      { html: print.html, options: print.options }
    ]);
    expect(posted).toEqual([
      { message: pdfResultMessage("s-1", "r-1", { ok: true, pdf: bytes }), targetOrigin: "*" },
      {
        message: pdfResultMessage("s-1", "r-4", {
          ok: false,
          error: { code: "pdf_too_many_pages", message: "Too long." }
        }),
        targetOrigin: "*"
      }
    ]);
    expect(failed).toEqual([["pdf", "pdf_too_many_pages"]]);

    // Calls that bring no renderer, such as a server capture's, refuse at once.
    const without = bridge({
      writeStorage: () => Promise.resolve(),
      can: () => Promise.resolve(undefined),
      run: () => Promise.reject(new Error("not asked")),
      workflowRun: () => Promise.reject(new Error("not asked"))
    });
    without.made.receive(without.from(without.page, without.message(print)));
    await settled();
    expect(without.posted).toEqual([
      {
        message: pdfResultMessage("s-1", "r-1", {
          ok: false,
          error: { code: "not_available", message: "This frame cannot make calls." }
        }),
        targetOrigin: "*"
      }
    ]);
  });

  it("is refused where the frame has no way to the instance, and the context names no action", async () => {
    const { made, posted, page, from, message } = bridge(undefined);

    made.receive(from(page, message({ type: "ready" })));
    made.receive(
      from(
        page,
        message({ type: "action", session: "s-1", requestId: "r-1", name: "load", input: {} })
      )
    );
    await settled();

    expect(posted).toEqual([
      { message: contextMessage("s-1", context), targetOrigin: "*" },
      {
        message: callResultMessage("s-1", "r-1", {
          ok: false,
          error: { code: "not_available", message: "This frame cannot make calls." }
        }),
        targetOrigin: "*"
      }
    ]);
  });
});

describe("the calls of a frame", () => {
  const address = {
    url: "https://api.example.test/app-content/session-1/set-2/token-3/",
    fileSetId: "set-2",
    pageSessionId: "session-1"
  };
  const refusal = (status: number, code: string, message: string, details?: object) =>
    new ApiError(status, message, { error: { code, message, ...(details ? { details } : {}) } });

  it("are named to the instance by what the frame's address holds, and by nothing else", () => {
    expect(frameSessionProof(address)).toEqual({
      pageSessionId: "session-1",
      fileSetId: "set-2",
      token: "token-3"
    });
    expect(frameSessionProof({ ...address, url: `${address.url}index.html?x=1#top` })).toEqual(
      expect.objectContaining({ token: "token-3" })
    );
    expect(
      frameSessionProof({ ...address, url: "https://api.example.test/other/" })
    ).toBeUndefined();
    expect(
      frameSessionProof({ ...address, url: "https://api.example.test/app-content/set-2" })
    ).toBeUndefined();
  });

  it("carry the proof and the frame's key, and no key the frame did not give", async () => {
    const sent: unknown[] = [];
    const answer = { runId: "run-1", status: "done" as const, result: { rows: [] } };
    const record = (operation: string) => (request: unknown) => {
      sent.push({ operation, request });
      return Promise.resolve(answer);
    };
    const run = { id: "wfr-1", workflow: "visit-log-entries", status: "running" as const };
    const calls = createFrameCalls(
      {
        apps: {
          sessions: {
            write_storage: () =>
              Promise.resolve({
                status: "done" as const,
                output: { saved: true as const },
                operationRunId: "storage-1",
                replayed: false
              }),
            context: () => Promise.resolve({ can: { load: "allow" as const } }),
            call_action: record("call_action"),
            get_workflow_run: (request: unknown) => {
              sent.push({ operation: "get_workflow_run", request });
              return Promise.resolve(run);
            },
            render_pdf: () => Promise.reject(new Error("not asked"))
          }
        }
      },
      address
    );
    if (!calls) throw new Error("The address names a frame");

    expect(await calls.can()).toEqual({ load: "allow" });
    expect(
      await calls.run({
        type: "action",
        name: "save",
        input: { note: "x" },
        idempotencyKey: "key-1"
      })
    ).toEqual({ ok: true, result: answer });
    expect(await calls.workflowRun("wfr-1")).toEqual({ ok: true, run });

    const proof = { fileSetId: "set-2", token: "token-3" };
    expect(sent).toEqual([
      {
        operation: "call_action",
        request: {
          params: { pageSessionId: "session-1", name: "save" },
          body: { ...proof, input: { note: "x" } },
          idempotencyKey: "key-1"
        }
      },
      {
        operation: "get_workflow_run",
        request: { params: { pageSessionId: "session-1", runId: "wfr-1" }, body: proof }
      }
    ]);
  });

  // Fails before LU-6: a frame had no way to send its viewer's feedback.
  it("send feedback with the frame's proof and the text only, and tell the Page what refused it", async () => {
    const sent: unknown[] = [];
    const sessions = {
      write_storage: () => Promise.reject(new Error("not asked")),
      context: () => Promise.reject(new Error("not asked")),
      call_action: () => Promise.reject(new Error("not asked")),
      get_workflow_run: () => Promise.reject(new Error("not asked")),
      render_pdf: () => Promise.reject(new Error("not asked"))
    };
    const own = {
      id: "fb-1",
      state: "new" as const,
      text: "Die Summe fehlt.",
      includesExchange: false,
      createdAt: "2026-10-29T10:00:00.000Z",
      updatedAt: "2026-10-29T10:00:00.000Z"
    };
    const calls = createFrameCalls(
      {
        apps: { sessions },
        feedback: {
          send_from_app: (request: unknown) => {
            sent.push(request);
            return sent.length === 1
              ? Promise.resolve({
                  status: "done" as const,
                  output: own,
                  operationRunId: "op-1",
                  replayed: false
                })
              : Promise.reject(
                  refusal(404, "NOT_FOUND", "Only a published App takes feedback.", {
                    reason: "feedback_app_unpublished"
                  })
                );
          }
        }
      },
      address
    );
    if (!calls?.sendFeedback) throw new Error("The address names a frame that sends feedback");

    expect(await calls.sendFeedback("Die Summe fehlt.")).toEqual({ ok: true });
    expect(await calls.sendFeedback("Noch etwas.")).toEqual({
      ok: false,
      error: {
        code: "feedback_app_unpublished",
        message: "Only a published App takes feedback.",
        retryable: false
      }
    });
    expect(sent[0]).toEqual({
      params: { pageSessionId: "session-1" },
      body: { fileSetId: "set-2", token: "token-3", text: "Die Summe fehlt." }
    });

    // A client that reaches no feedback tells the Page it cannot send any.
    const without = createFrameCalls({ apps: { sessions } }, address);
    expect(await without?.sendFeedback?.("x")).toMatchObject({
      ok: false,
      error: { code: "not_available" }
    });
  });

  // Fails before PDF-1: a frame had no way to print its HTML to a PDF.
  it("print with the frame's proof, the HTML and the layout only, and tell the Page what refused it", async () => {
    const sent: unknown[] = [];
    const calls = createFrameCalls(
      {
        apps: {
          sessions: {
            write_storage: () => Promise.reject(new Error("not asked")),
            context: () => Promise.reject(new Error("not asked")),
            call_action: () => Promise.reject(new Error("not asked")),
            get_workflow_run: () => Promise.reject(new Error("not asked")),
            render_pdf: (request: unknown) => {
              sent.push(request);
              return sent.length === 1
                ? Promise.resolve(new Blob(["%PDF-1.7"], { type: "application/pdf" }))
                : Promise.reject(
                    refusal(422, "VALIDATION_FAILED", "The document is too large.", {
                      reason: "pdf_too_large"
                    })
                  );
            }
          }
        }
      },
      address
    );
    if (!calls?.renderPdf) throw new Error("The address names a frame that prints");

    const printed = await calls.renderPdf({ html: "<p>x</p>", options: { landscape: true } });
    if (!printed.ok) throw new Error("The first print succeeds");
    expect(new TextDecoder().decode(printed.pdf)).toBe("%PDF-1.7");
    expect(await calls.renderPdf({ html: "<p>y</p>" })).toEqual({
      ok: false,
      error: { code: "pdf_too_large", message: "The document is too large.", retryable: false }
    });
    expect(sent).toEqual([
      {
        params: { pageSessionId: "session-1" },
        body: {
          fileSetId: "set-2",
          token: "token-3",
          html: "<p>x</p>",
          options: { landscape: true }
        }
      },
      {
        params: { pageSessionId: "session-1" },
        body: { fileSetId: "set-2", token: "token-3", html: "<p>y</p>" }
      }
    ]);
  });

  it("tell a Page a fixed word for what refused it, the right where one is missing, and that trying again will not help", () => {
    expect(
      frameCallFailure(
        refusal(403, "FORBIDDEN", "Not allowed", { action: "connection.use", reason: "no_grant" })
      )
    ).toEqual({
      code: "forbidden",
      message: "Not allowed",
      right: "connection.use",
      retryable: false
    });
    expect(
      frameCallFailure(
        refusal(409, "CONFLICT", "A draft changes nothing", { reason: "draft_safe_mode" })
      )
    ).toEqual({
      code: "draft_safe_mode",
      message: "A draft changes nothing",
      retryable: false
    });
    expect(
      frameCallFailure(refusal(404, "NOT_FOUND", "No such action", { reason: "action_unknown" }))
    ).toEqual({ code: "action_unknown", message: "No such action", retryable: false });
    // Fails without the change: a Page that reads a Data Store was offered to try again.
    expect(
      frameCallFailure(
        refusal(409, "CONFLICT", "Save it as an App", { reason: "data_store_needs_app" })
      )
    ).toEqual({ code: "data_store_needs_app", message: "Save it as an App", retryable: false });
    // A limit passes, so the Page may offer to try again.
    expect(frameCallFailure(refusal(429, "RATE_LIMITED", "Too many calls"))).toEqual({
      code: "rate_limited",
      message: "Too many calls"
    });
  });

  // Fails without LU-5: a usage limit reached a Page as a bare "forbidden" with the instance's
  // English sentence, and the Page offered to try again.
  it("tell a Page a usage limit stopped the action, in the person's language, and that trying again will not help", () => {
    const limit = {
      reason: "MODEL_USAGE_LIMIT_REACHED",
      period: "month",
      metric: "costMicros",
      scope: "workspace"
    };
    const { t } = createTranslationContext("de");
    const texts = {
      connectionUseDenied: () => "",
      refusal: (d: Record<string, unknown>) => tellRefusal(d, t)?.message
    };
    const failure = frameCallFailure(
      refusal(403, "FORBIDDEN", "A usage limit refused the call", limit),
      texts
    );
    expect(failure).toEqual({
      code: "limit_reached",
      message: t("refusals.usageLimitNamed", {
        period: t("runUsageLimitPeriodMonth"),
        metric: t("runUsageLimitMetricCostMicros"),
        scope: t("runUsageLimitScopeWorkspace"),
        reset: t("runUsageLimitResetMonth")
      }),
      retryable: false
    });
    // A refusal that names no known limit still reads as one.
    expect(
      frameCallFailure(
        refusal(403, "FORBIDDEN", "x", { reason: "MODEL_USAGE_LIMIT_REACHED" }),
        texts
      )
    ).toEqual({
      code: "limit_reached",
      message: t("refusals.usageLimitReached"),
      retryable: false
    });
  });

  // Fails without PREVIEW-1: nothing outside the frame heard that a preview is no App, so the
  // person saw only what the agent's code made of the refusal.
  it("tell the surface when a call was refused because the preview is no App, and only then", async () => {
    const refusals = [
      refusal(409, "CONFLICT", "Save it as an App", { reason: "data_store_needs_app" }),
      refusal(409, "CONFLICT", "A draft changes nothing", { reason: "draft_safe_mode" })
    ];
    let heard = 0;
    const calls = createFrameCalls(
      {
        apps: {
          sessions: {
            write_storage: () => Promise.reject(new Error("not asked")),
            context: () => Promise.resolve({ can: {} }),
            call_action: () => Promise.reject(refusals.shift()),
            get_workflow_run: () => Promise.reject(new Error("not asked")),
            render_pdf: () => Promise.reject(new Error("not asked"))
          }
        }
      },
      address,
      undefined,
      { onPreviewIsNoApp: () => (heard += 1) }
    );
    if (!calls) throw new Error("The address names a frame");

    const first = await calls.run({ type: "action", name: "load", input: {} });
    expect(first).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "data_store_needs_app" })
    });
    expect(heard).toBe(1);
    await calls.run({ type: "action", name: "save", input: {} });
    expect(heard).toBe(1);
  });

  // GR-3. Fails without the change: an App's refused action showed the frame's text alone.
  it("tell the surface which guardrail refused an action, beside the frame's own refusal", async () => {
    const answer = {
      name: "no-iban",
      title: "Keine IBAN",
      outcome: "block" as const,
      reason: "Bankdaten gehören nicht hierher.",
      origin: "asset" as const,
      scope: { kind: "instance" as const },
      revision: 2
    };
    const refusals = [
      refusal(403, "GUARDRAIL_BLOCKED", "Blocked", { guardrailId: "no-iban", guardrail: answer }),
      refusal(403, "FORBIDDEN", "Forbidden")
    ];
    const heard: unknown[] = [];
    const calls = createFrameCalls(
      {
        apps: {
          sessions: {
            write_storage: () => Promise.reject(new Error("not asked")),
            context: () => Promise.resolve({ can: {} }),
            call_action: () => Promise.reject(refusals.shift()),
            get_workflow_run: () => Promise.reject(new Error("not asked")),
            render_pdf: () => Promise.reject(new Error("not asked"))
          }
        }
      },
      address,
      undefined,
      { onGuardrailAnswer: (refused) => heard.push(refused) }
    );
    if (!calls) throw new Error("The address names a frame");

    const first = await calls.run({ type: "action", name: "save", input: {} });
    expect(first.ok).toBe(false);
    expect(heard).toEqual([answer]);
    // The frame is told the refusal, never the guardrail's answer.
    expect(JSON.stringify(first)).not.toContain("Bankdaten");
    await calls.run({ type: "action", name: "save", input: {} });
    expect(heard).toHaveLength(1);
  });

  // Fails without the fix round: the run of a refused or failed call was dropped, so
  // `AppCallError.runId` named nothing, and each App worded a missing right itself.
  it("keep the run of a refusal and word a missing right on a Connection in the person's language", () => {
    const texts = {
      connectionUseDenied: (label: string | undefined, frame: "page" | "app") =>
        `sentence for ${label ?? `no label in the ${frame}`}`,
      refusal: () => undefined
    };
    const denied = (details: Record<string, unknown>) =>
      frameCallFailure(
        refusal(403, "FORBIDDEN", "Missing the right", {
          action: "connection.use",
          reason: "no_grant",
          operationRunId: "oprun_1",
          ...details
        }),
        texts
      );

    expect(denied({ connectionUseDenied: true, connectionLabel: "Warehouse" })).toEqual({
      code: "forbidden",
      message: "sentence for Warehouse",
      right: "connection.use",
      retryable: false,
      runId: "oprun_1"
    });
    // A viewer who may not read the Connection is told no label.
    // It names what the person looks at, and never calls a Page an app.
    expect(denied({ connectionUseDenied: true, frame: "app" }).message).toBe(
      "sentence for no label in the app"
    );
    expect(denied({ connectionUseDenied: true, frame: "page" }).message).toBe(
      "sentence for no label in the page"
    );
    // Another missing right keeps the sentence of the instance.
    expect(denied({ action: "app.use" }).message).toBe("Missing the right");
    expect(
      frameCallFailure(
        refusal(502, "CONNECTION_FAILED", "The system answered an error", {
          reason: "upstream_error",
          operationRunId: "oprun_2"
        })
      )
    ).toEqual({
      code: "upstream_error",
      message: "The system answered an error",
      runId: "oprun_2"
    });
  });

  it("word a missing right on a Connection with whom to ask, never a page the person cannot open", () => {
    const API = "https://chat.example.com";
    const sentence = (instanceAdminName: string | undefined) => {
      const queryClient = new QueryClient();
      queryClient.setQueryData(["me", API], { instanceAdminName });
      function Probe() {
        return useFrameCallTexts().connectionUseDenied("Warehouse", "app");
      }
      return renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(
            WorkspaceApiClientProvider,
            { apiBaseUrl: API, children: null },
            createElement(TranslationProvider, { locale: "en", children: createElement(Probe) })
          )
        )
      );
    };
    expect(sentence("Mara")).toContain("Mara");
    expect(sentence("Mara")).not.toMatch(/Settings/u);
  });

  // REFUSE-1: an App shows a refusal's sentence as it is, so the host tells it in the viewer's
  // language. The code the App reads stays the instance's. Fails without the change: the App
  // was handed the instance's English sentence.
  it("tell an App a refusal the interface knows in the viewer's language, with the code unchanged", () => {
    const API = "https://chat.example.com";
    const failure = (
      locale: "en" | "de",
      details: Record<string, unknown>,
      [status, code]: [number, string] = [409, "CONFLICT"]
    ) => {
      const queryClient = new QueryClient();
      queryClient.setQueryData(["me", API], { instanceAdminName: undefined });
      let told: ReturnType<typeof frameCallFailure> | undefined;
      function Probe() {
        told = frameCallFailure(
          refusal(status, code, "Save the Page as an App with app.save", details),
          useFrameCallTexts()
        );
        return null;
      }
      renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(
            WorkspaceApiClientProvider,
            { apiBaseUrl: API, children: null },
            createElement(TranslationProvider, { locale, children: createElement(Probe) })
          )
        )
      );
      return told;
    };
    const instance = "Save the Page as an App with app.save";
    const known = failure("de", { reason: "data_store_needs_app", dataStore: "belege" });
    expect(known).toMatchObject({ code: "data_store_needs_app", retryable: false });
    expect(known?.message).not.toBe(instance);
    expect(
      failure("en", { reason: "data_store_unavailable", dataStore: "belege", operationRunId: "r1" })
    ).toMatchObject({ code: "data_store_unavailable", runId: "r1" });
    // A missing right on a Data Store, not on a Connection: still a refusal for the right.
    const right = failure("de", { reason: "no_grant", action: "data_store.read" }, [
      403,
      "FORBIDDEN"
    ]);
    expect(right).toMatchObject({ code: "forbidden", right: "data_store.read", retryable: false });
    expect(right?.message).not.toBe(instance);
    // A right this interface does not know is not named by a placeholder.
    expect(
      failure("de", { reason: "no_grant", action: "connection_exposure.outside" }, [
        403,
        "FORBIDDEN"
      ])?.message
    ).toBe(instance);
    // A reason the interface does not know keeps the instance's sentence.
    expect(failure("de", { reason: "upstream_error" })?.message).toBe(instance);
  });

  it("tell a Page nothing of what is no answer of the instance", () => {
    // What is no answer of the instance tells the Page nothing about the interface.
    expect(frameCallFailure(new TypeError("fetch failed: secret-host"))).toEqual({
      code: "failed",
      message: "The call could not be made."
    });
  });
});

// DAILY-WINS 9: an App's call that waits for an approval is said over the frame, with the way
// to the request, until the request is decided or the person closes the notice.
describe("the notice over a frame whose call waits", () => {
  const API = "https://api.example.test";
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const held = (status: ApprovalRequestView["status"], runId = "opr_held") =>
    item({
      id: "apr_held",
      kind: "operation_call",
      status,
      preview: {
        runId,
        operation: "app.action",
        effect: "changing",
        actor: { kind: "user", id: "user-anna", label: "Anna Beispiel" },
        origin: { kind: "user" },
        inputs: []
      }
    });

  /** The page's side: it holds the wait as the frame does and lets it end. */
  function Page({ onEnd }: { onEnd(): void }) {
    const [waiting, setWaiting] = useState(true);
    const end = useCallback(() => {
      setWaiting(false);
      onEnd();
    }, [onEnd]);
    return waiting ? createElement(FrameApprovalWait, { runId: "opr_held", onEnd: end }) : null;
  }

  const shell = (client: QueryClient, node: ReturnType<typeof createElement>) =>
    createElement(
      UiRoot,
      { mode: "light", labels: uiLabelsEn },
      createElement(
        TranslationProvider,
        { locale: "en", children: null },
        createElement(
          QueryClientProvider,
          { client },
          createElement(WorkspaceApiClientProvider, { apiBaseUrl: API, children: null }, node)
        )
      )
    );

  async function show(requests: ApprovalRequestView[]) {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } }
    });
    client.setQueryData(createQueryKeys(API).approvalRequests.inbox("mine"), requests);
    const onEnd = vi.fn();
    const openRoute = vi.fn();
    await act(async () =>
      root.render(
        shell(
          client,
          createElement(
            ApprovalRevisionHostProvider,
            {
              value: {
                currentUserId: "user-anna",
                personalWorkspaceAgentName: () => undefined,
                startRevision: () => undefined,
                agentDisplayName: () => undefined,
                openConversation: () => undefined,
                openRoute
              }
            },
            createElement(Page, { onEnd })
          )
        )
      )
    );
    return { client, onEnd, openRoute };
  }

  const overlay = () => host.querySelector('[data-testid="frame-approval-wait"]');
  const inboxLink = () => overlay()?.querySelector("a");

  it("leads to its request in the Inbox, or to the Inbox while the list does not name it", async () => {
    const { openRoute } = await show([held("pending")]);
    expect(inboxLink()?.getAttribute("href")).toContain("apr_held");
    await act(async () => inboxLink()?.click());
    expect(openRoute).toHaveBeenCalledWith({ kind: "inbox-item", itemId: "apr_held" });

    await act(async () => root.unmount());
    root = createRoot(host);
    await show([held("pending", "opr_other")]);
    expect(inboxLink()?.getAttribute("href")).not.toContain("apr_held");
  });

  it("goes once the request is decided", async () => {
    const decided = await show([held("pending")]);
    expect(overlay()).not.toBeNull();
    await act(async () => {
      decided.client.setQueryData(createQueryKeys(API).approvalRequests.inbox("mine"), [
        held("rejected")
      ]);
      // The query tells its readers on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(overlay()).toBeNull();
    expect(decided.onEnd).toHaveBeenCalledTimes(1);
  });

  it("the mounted preview turns a held action into an overlay, blocks its iframe, and restores access on Close", async () => {
    const fetch = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve(Response.json({ runId: "opr_held", status: "pending_approval" }))
    );
    vi.stubGlobal("fetch", fetch);
    const queries = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } }
    });
    queries.setQueryData(createQueryKeys(API).approvalRequests.inbox("mine"), []);
    // The signed-in person is cached, so the only call the page makes is its action.
    const anna: ApiUser = {
      id: "anna",
      externalUserId: "external_anna",
      displayLabel: "Anna",
      roles: [],
      permissionRefs: [],
      permissions: [],
      clientInstanceId: "client_1",
      authSource: "test"
    };
    queries.setQueryData(createQueryKeys(API).me(), anna);
    await act(async () =>
      root.render(
        shell(
          queries,
          createElement(
            PageHostProvider,
            {
              viewer: { kind: "member", id: "anna", displayName: "Anna" },
              workspace: null,
              theme: context.theme,
              mode: "light",
              conversationId: undefined,
              children: null
            },
            createElement(LivePagePreview, {
              title: "Preview",
              pageId: "app-one",
              number: 1,
              session: "session-one",
              url: "about:blank",
              address: {
                url: `${API}/content/files-one/token/`,
                fileSetId: "files-one",
                pageSessionId: "session-one"
              }
            })
          )
        )
      )
    );
    const iframe = host.querySelector("iframe");
    expect(iframe?.parentElement?.hasAttribute("inert")).toBe(false);
    const page = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", {
      configurable: true,
      value: { length: 1, 0: page }
    });
    const message = new MessageEvent("message", {
      origin: "null",
      data: {
        [APP_BRIDGE_MARK]: APP_BRIDGE_VERSION,
        type: "action",
        session: "session-one",
        requestId: "r1",
        name: "send",
        input: {}
      }
    });
    Object.defineProperty(message, "source", { value: page });
    await act(async () => {
      window.dispatchEvent(message);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // The preview also reports itself once it is mounted (PREVIEW-STATUS-1); one call was made.
    expect(fetch.mock.calls.filter(([url]) => !String(url).endsWith("/report"))).toHaveLength(1);
    expect(overlay()).not.toBeNull();
    expect(iframe?.parentElement?.hasAttribute("inert")).toBe(true);
    expect(iframe?.isConnected).toBe(true);
    const close = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Close"
    );
    await act(async () => close?.click());
    expect(overlay()).toBeNull();
    expect(iframe?.parentElement?.hasAttribute("inert")).toBe(false);
  });

  it("keeps the preview's reporter when the chat beside it opens and reports to that conversation at once", async () => {
    const fetch = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve(Response.json({ stored: true }))
    );
    vi.stubGlobal("fetch", fetch);
    const queries = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } }
    });
    const sentSchema = z.object({
      conversationId: z.string().optional(),
      report: z.object({ loaded: z.boolean() })
    });
    const reports = () =>
      fetch.mock.calls
        .filter(([url]) => String(url).endsWith("/report"))
        .map(([, init]) => sentSchema.parse(JSON.parse(String(init?.body))));
    // The draft of an App stays mounted while the chat in the dock beside it opens.
    const draft = (conversationId: string | undefined) =>
      shell(
        queries,
        createElement(
          PageHostProvider,
          {
            viewer: { kind: "member", id: "anna", displayName: "Anna" },
            workspace: null,
            theme: context.theme,
            mode: "light",
            conversationId,
            children: null
          },
          createElement(LivePagePreview, {
            title: "Draft",
            pageId: "app-one",
            number: 1,
            session: "session-one",
            url: "about:blank",
            address: {
              url: `${API}/content/files-one/token/`,
              fileSetId: "files-one",
              pageSessionId: "session-one"
            }
          })
        )
      );
    await act(async () => root.render(draft(undefined)));
    const iframe = host.querySelector("iframe");
    await act(async () => {
      iframe?.dispatchEvent(new Event("load"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(reports().map((sent) => sent.conversationId)).toEqual([undefined]);
    await act(async () => {
      root.render(draft("conv_about_app"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // The same reporter sends what it saw so far, now for the conversation that is open.
    const last = reports().at(-1);
    expect(last?.conversationId).toBe("conv_about_app");
    expect(last?.report.loaded).toBe(true);
    expect(host.querySelector("iframe")).toBe(iframe);
  });
});
