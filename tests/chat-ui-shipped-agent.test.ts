// @vitest-environment happy-dom

import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { AgentEditor, agentConfigToForm } from "@work-shape/catalyst-chat-ui/build-area";
import { UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import { renderToStaticMarkup, TranslationProvider } from "./chat-ui-render-harness";
import { headMenuItems } from "./support/head-menu";

// The page of an agent that ships with the platform (SA-1): the line under its name says so,
// each field the instance changed says it is the instance's own version, and the head's "…"
// menu resets them to what the platform ships. Fails without the change: the page showed a
// shipped agent like any other.

const noop = () => undefined;

const render = (node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(TranslationProvider, { children: null, locale: "en" }, node));

function page(config: Record<string, unknown>, editable: string[]): string {
  return render(editor(config, editable));
}

/** The items of the head's "…" menu, on the page mounted. */
const menuOf = (config: Record<string, unknown>, editable: string[]) =>
  headMenuItems(editor(config, editable));

function editor(config: Record<string, unknown>, editable: string[]) {
  return createElement(AgentEditor, {
    frame: {
      page: { ref: createRef<HTMLDivElement>(), above: null, shown: noop },
      asset: {
        id: "asset_agent",
        kind: "agent",
        name: String(config.name),
        scope: { kind: "instance" },
        revision: 2,
        config,
        updatedAt: "2026-10-21T10:00:00.000Z"
      },
      start: undefined,
      canWrite: true,
      instanceWrite: true,
      back: null,
      actions: {},
      notice: null,
      onUnsavedChange: noop,
      save: async () => ({ ok: true as const })
    },
    initialForm: agentConfigToForm(config),
    isDefault: false,
    references: {
      modelProviderIds: [],
      modelBindingIds: [],
      modelBindings: [],
      fastModeModelBindingIds: [],
      reasoningEfforts: [],
      enabledToolNames: []
    },
    editableAgentFields: editable,
    canManageAgentModels: false,
    skillChoice: { options: [], onSearch: noop }
  });
}

const shippedFields = {
  displayName: { en: "Workshaper", de: "Workshaper" },
  instructions: "As shipped.",
  toolNames: ["platform.context", "read_skill"],
  skillNames: [],
  initialPrompts: []
};

describe("the page of an agent that ships with the platform", () => {
  it("marks the fields the instance changed and offers their reset to who may change them", async () => {
    const config = {
      name: "workshaper",
      ...shippedFields,
      instructions: "Our own.",
      // The same tools in another order are as shipped.
      toolNames: ["read_skill", "platform.context"],
      shipped: shippedFields
    };
    const markup = page(config, ["instructions", "toolNames"]);
    // The field's one line says it is the instance's own; the same tools in another order and
    // an unchanged name say nothing.
    expect(markup.match(/Own version instead of the shipped one/gu)).toHaveLength(1);
    expect(markup).not.toContain("Reset to shipped");
    // The reset stands in the head's "…" menu, for who may change the field.
    expect(await menuOf(config, ["instructions", "toolNames"])).toContain("Reset to shipped");
    expect(await menuOf(config, [])).not.toContain("Reset to shipped");
  });

  it("keeps the platform's instructions closed and takes the instance's own as additions", () => {
    const markup = page(
      {
        name: "workshaper",
        ...shippedFields,
        additionalInstructions: "Answer in short sentences.",
        shipped: shippedFields
      },
      ["instructions"]
    );
    expect(markup).toMatch(/<textarea[^>]*readOnly=""[^>]*>As shipped\.<\/textarea>/u);
    expect(markup).toMatch(
      /<textarea[^>]*data-additional-instructions=""[^>]*>Answer in short sentences\.<\/textarea>/u
    );
    expect(markup).not.toMatch(/data-additional-instructions=""[^>]*readOnly/u);
  });

  it("offers a release's new version of a field the instance changed, to take or keep", () => {
    const config = {
      name: "workshaper",
      ...shippedFields,
      instructions: "Our own.",
      shipped: { ...shippedFields, instructions: "The new release's text." },
      shippedNewer: ["instructions"]
    };
    const markup = page(config, ["instructions"]);
    expect(markup).toContain('data-shipped-newer="instructions"');
    expect(markup).toContain("The new release&#x27;s text.");
    expect(markup).toContain("Keep mine");
    expect(markup).not.toContain("Reset to shipped");
    // Who may not change the field reads both versions and decides nothing.
    expect(page(config, [])).not.toContain("Keep mine");
  });

  // Fails without the change: taking the new version also counted the closed notice, so the save
  // row read "2 changes" for one field.
  it("counts a decision on a release's new version as one change", async () => {
    const config = {
      name: "workshaper",
      ...shippedFields,
      instructions: "Our own.",
      displayName: { en: "Our name", de: "Unser Name" },
      shipped: {
        ...shippedFields,
        instructions: "The new release's text.",
        displayName: { en: "New name", de: "Neuer Name" }
      },
      shippedNewer: ["instructions", "displayName"]
    };
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(
          UiRoot,
          { mode: "light", labels: uiLabelsEn },
          createElement(
            TranslationProvider,
            { children: null, locale: "en" },
            editor(config, ["instructions", "displayName"])
          )
        )
      );
    });
    const decide = async (field: string, label: string) => {
      const button = [
        ...host.querySelectorAll<HTMLButtonElement>(`[data-shipped-newer="${field}"] button`)
      ].find((each) => each.textContent?.trim() === label);
      expect(button).toBeDefined();
      await act(async () => button?.click());
    };
    const counted = () => host.textContent?.match(/\d+\s+changes?/u)?.[0].replace(/\s+/u, " ");
    await decide("instructions", "Take new version");
    expect(counted()).toBe("1 change");
    // Keeping the instance's own changes no field, and is still a decision to save.
    await decide("displayName", "Keep mine");
    expect(counted()).toBe("2 changes");
    await act(async () => root.unmount());
    host.remove();
  });

  it("shows any other agent as before", () => {
    const markup = page({ name: "assistant", ...shippedFields }, ["instructions"]);
    expect(markup).not.toContain("data-shipped-group");
    expect(markup).not.toContain("data-additional-instructions");
  });
});
