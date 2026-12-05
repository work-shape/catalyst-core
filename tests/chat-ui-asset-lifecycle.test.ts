// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@work-shape/catalyst-api-client";
import {
  PendingApprovalError,
  useAssetLifecycle,
  type AssetLifecycle,
  type LifecycleReload
} from "@work-shape/catalyst-chat-ui/asset-lifecycle";
import { required } from "./support/assertions";

// The one lifecycle of an asset page: each step is made, held for an approver, in conflict with
// somebody's newer revision, or refused, and the page keeps what is held and what blocks it.

const conflictWith = (conflict: Record<string, unknown>, reason = "revision_conflict") =>
  new ApiError(412, "Not at the revision the call names", {
    error: { code: "REVISION_CONFLICT", message: "x", details: { reason, conflicts: [conflict] } }
  });

function mount(input: Parameters<typeof useAssetLifecycle>[0] = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const seen: { lifecycle: AssetLifecycle | undefined } = { lifecycle: undefined };
  function Probe() {
    seen.lifecycle = useAssetLifecycle(input);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
  return {
    now: () => required(seen.lifecycle),
    step: <Made>(run: (lifecycle: AssetLifecycle) => Promise<Made>) =>
      act(() => run(required(seen.lifecycle)))
  };
}

describe("the lifecycle of an asset page", () => {
  it("answers a step that was made with what it made, and blocks nothing", async () => {
    const page = mount();
    const sent = await page.step((lifecycle) =>
      lifecycle.run("save", async () => ({ revision: 4 }))
    );
    expect(sent).toEqual({ status: "done", made: { revision: 4 } });
    expect(page.now()).toMatchObject({ busy: undefined, block: undefined });
    expect(page.now().held.size).toBe(0);
  });

  it("keeps a held step until the page asks again", async () => {
    const page = mount();
    const sent = await page.step((lifecycle) =>
      lifecycle.run("publish", async () => {
        throw new PendingApprovalError(["Kai Lehmann"]);
      })
    );
    expect(sent.status).toBe("held");
    expect([...page.now().held]).toEqual(["publish"]);
    await page.step(async (lifecycle) => lifecycle.forgetHeld());
    expect(page.now().held.size).toBe(0);
  });

  it("blocks the page on a save over a newer revision, and says a delete once the asset is gone", async () => {
    const exists = vi.fn(async (): Promise<boolean | undefined> => true);
    const page = mount({ exists });
    const changed = { changedBy: "Kai Lehmann", changedAt: "2026-10-12T09:30:00.000Z" };
    const save = () =>
      page.step((lifecycle) =>
        lifecycle.run("save", async () => {
          throw conflictWith({ currentRevision: 4, ...changed });
        })
      );
    expect((await save()).status).toBe("conflict");
    expect(page.now().block).toEqual({
      with: "saved",
      by: { name: "Kai Lehmann", at: changed.changedAt }
    });
    // The conflict named a save; the instance now says the asset is gone, and nobody said who.
    exists.mockResolvedValue(false);
    await save();
    expect(page.now().block).toEqual({ with: "deleted" });
  });

  it("blocks nothing on a draft somebody else wrote, on a publish, or on any other refusal", async () => {
    const page = mount();
    const refuse = (step: "save" | "publish", error: unknown) =>
      page.step((lifecycle) =>
        lifecycle.run(step, async () => {
          throw error;
        })
      );
    expect(await refuse("save", conflictWith({}, "draft_changed"))).toMatchObject({
      status: "conflict",
      conflict: { draft: true }
    });
    expect((await refuse("publish", conflictWith({ currentRevision: 4 }))).status).toBe("conflict");
    expect((await refuse("save", new Error("offline"))).status).toBe("refused");
    expect(page.now().block).toBeUndefined();
  });

  it("loads the newer version, and blocks the page where the asset is gone", async () => {
    const answers: LifecycleReload[] = ["loaded", "missing"];
    const page = mount({ reload: async () => required(answers.shift()) });
    expect(await page.step((lifecycle) => lifecycle.loadNewer())).toBe("loaded");
    expect(page.now().block).toBeUndefined();
    expect(await page.step((lifecycle) => lifecycle.loadNewer())).toBe("missing");
    expect(page.now().block).toEqual({ with: "deleted" });
  });
});
