import { describe, expect, it } from "vitest";
import {
  agentAvailabilityFormsEqual,
  agentAvailabilitySummary,
  agentAvailabilityToForm,
  agentConfigToForm,
  agentFormToConfig,
  agentMissingTranslations,
  agentModelRows,
  countChangedFields,
  editedAgentConfig,
  emptyAgentForm,
  localizedToPair,
  offeredPersonalConnections,
  pairToLocalized,
  personalConnectionChoices,
  personalConnectionsMode,
  selectAgentModelBinding,
  setAgentModelReasoningEffort,
  setAgentModelUserSelectable,
  skillConfigToForm,
  skillFormToConfig,
  startedAgentForm,
  startedSkillForm,
  togglePersonalConnection,
  withPersonalConnectionsMode
} from "@work-shape/catalyst-chat-ui/build-area";
import {
  assetPreviewSurfaceAfterRunCalls,
  previewedDraftOfCall
} from "@work-shape/catalyst-chat-ui/pages";

describe("asset form model", () => {
  it("round-trips a full agent config through the form state", () => {
    const config = {
      name: "workflow_assistant",
      displayName: { de: "Workflow-Assistent", en: "Workflow Assistant" },
      description: { de: "Hilfe beim Workflow.", en: "Help with the workflow." },
      welcomeMessage: { de: "Wie kann ich helfen?", en: "How can I help?" },
      instructions: "Help the user.\nBe concise.",
      modelProviderId: "openai",
      maxSteps: 32,
      toolNames: ["read_skill", "show_view"],
      skillNames: ["generic_workflow_review"],
      initialPrompts: [
        {
          title: { de: "Wetter", en: "Weather" },
          prompt: { de: "Prüfe das Wetter.", en: "Check the weather." }
        },
        {
          title: { de: "Woche", en: "Week" },
          prompt: { de: "Plane die Woche.", en: "Plan the week." },
          icon: "calendar"
        }
      ]
    };

    expect(agentFormToConfig(agentConfigToForm(config))).toEqual(config);
  });

  it("reads a starter icon nobody draws as no icon, so the agent can be saved", () => {
    const form = agentConfigToForm({
      name: "weather",
      displayName: "Weather",
      instructions: "x",
      toolNames: [],
      skillNames: [],
      initialPrompts: [{ title: "Weather", prompt: "Check the weather.", icon: "rocket" }]
    });

    expect(form.initialPrompts[0]).not.toHaveProperty("icon");
    expect(agentFormToConfig(form).initialPrompts).toEqual([
      { title: "Weather", prompt: "Check the weather." }
    ]);
  });

  it("lets the person's own MCP servers in unless the agent says `ownServers: false`", () => {
    const stored = {
      name: "a",
      displayName: "Agent",
      instructions: "x",
      toolNames: [],
      skillNames: [],
      initialPrompts: []
    };
    const form = agentConfigToForm(stored);
    expect(form.ownServers).toBe(true);
    expect(emptyAgentForm().ownServers).toBe(true);
    expect(agentFormToConfig(form)).not.toHaveProperty("ownServers");

    const off = agentConfigToForm({ ...stored, ownServers: false });
    expect(off.ownServers).toBe(false);
    expect(agentFormToConfig(off).ownServers).toBe(false);
    // Switched on again, the saved config leaves the field out.
    expect(
      editedAgentConfig({ ...off, ownServers: true }, { ...stored, ownServers: false }, [])
    ).not.toHaveProperty("ownServers");
  });

  it("maps the setting Personal connections to the agent field: all left out, none, or the names", () => {
    const stored = {
      name: "a",
      displayName: "Agent",
      instructions: "x",
      toolNames: [],
      skillNames: [],
      initialPrompts: []
    };
    const offered = offeredPersonalConnections(
      {
        status: "ready",
        connections: [
          { name: "files", title: "Files", personal: true, tools: [] },
          { name: "crm", title: "CRM", tools: [] },
          { name: "mail", title: " ", personal: true, tools: [] },
          { name: "own-a1", title: "Own", personal: true, tools: [] }
        ]
      },
      new Set(["own-a1"])
    );
    // Shared Connections and the reader's own servers are not on offer.
    expect(offered).toEqual([
      { name: "files", title: "Files" },
      { name: "mail", title: "mail" }
    ]);

    const all = agentConfigToForm(stored);
    expect(personalConnectionsMode(all.personalConnections)).toBe("all");
    expect(agentFormToConfig(all)).not.toHaveProperty("personalConnections");

    const none = withPersonalConnectionsMode(all.personalConnections, "none", offered);
    expect(agentFormToConfig({ ...all, personalConnections: none }).personalConnections).toBe(
      "none"
    );
    // Ausgewählte starts from what was let in before, and saves the names that stay ticked.
    expect(withPersonalConnectionsMode(none, "selected", offered)).toEqual([]);
    const selected = withPersonalConnectionsMode("all", "selected", offered);
    expect(selected).toEqual(["files", "mail"]);
    const one = togglePersonalConnection(selected, "mail", false);
    expect(agentFormToConfig({ ...all, personalConnections: one }).personalConnections).toEqual([
      "files"
    ]);

    // A stored list reads back as Ausgewählte; a name no longer on offer stays until removed.
    const read = agentConfigToForm({ ...stored, personalConnections: ["files", "gone"] });
    expect(personalConnectionsMode(read.personalConnections)).toBe("selected");
    expect(personalConnectionChoices(read.personalConnections, offered)).toEqual([
      { name: "files", title: "Files", checked: true, missing: false },
      { name: "mail", title: "mail", checked: false, missing: false },
      { name: "gone", title: "gone", checked: true, missing: true }
    ]);
    expect(withPersonalConnectionsMode(read.personalConnections, "all", offered)).toBe("all");
  });

  it("maps a model binding selection to modelBindingId only", () => {
    const form = agentConfigToForm({
      name: "a",
      displayName: "Agent",
      instructions: "x",
      toolNames: [],
      skillNames: [],
      initialPrompts: []
    });
    form.modelBindingId = "fast";
    form.reasoningEffort = "xhigh";

    const config = agentFormToConfig(form);
    expect(config.modelBindingId).toBe("fast");
    expect(config.reasoningEffort).toBe("xhigh");
    expect(config).not.toHaveProperty("modelProviderId");
  });

  it("round-trips fast mode and clears it when the selected binding does not support it", () => {
    const config = {
      name: "a",
      displayName: "Agent",
      instructions: "x",
      modelBindingId: "fast",
      fastMode: true,
      toolNames: [],
      skillNames: [],
      initialPrompts: []
    };
    const form = agentConfigToForm(config);

    expect(agentFormToConfig(form)).toEqual(config);
    expect(agentFormToConfig({ ...form, fastMode: false })).not.toHaveProperty("fastMode");
    const modelBindingIds = ["fast", "alsoFast", "plain"];
    expect(
      selectAgentModelBinding(form, "alsoFast", {
        fastModeModelBindingIds: ["fast", "alsoFast"],
        modelBindingIds
      })
    ).toMatchObject({ modelBindingId: "alsoFast", fastMode: true });
    expect(
      selectAgentModelBinding(form, "plain", { fastModeModelBindingIds: ["fast"], modelBindingIds })
    ).toMatchObject({ modelBindingId: "plain", fastMode: false });
  });

  describe("agent model list", () => {
    const modelBindings = [
      { id: "sol", model: "gpt-5.6-sol" },
      { id: "terra", model: "gpt-5.6-terra" },
      { id: "luna", model: "gpt-5.6-luna" }
    ];
    const references = {
      fastModeModelBindingIds: [],
      modelBindingIds: modelBindings.map((binding) => binding.id)
    };
    const formFor = (modelBindingId: string, userSelectableModelBindingIds: string[]) =>
      agentConfigToForm({
        name: "assistant",
        displayName: "Assistant",
        instructions: "Help the user.",
        ...(modelBindingId ? { modelBindingId } : {}),
        userSelectableModelBindingIds
      });
    const state = (form: ReturnType<typeof formFor>) =>
      agentModelRows(form, modelBindings).map((row) => [
        row.bindingId,
        row.isDefault ? "default" : "",
        row.userSelectable ? "offered" : ""
      ]);

    it("lists every binding with the default always offered", () => {
      expect(state(formFor("sol", ["terra"]))).toEqual([
        ["sol", "default", "offered"],
        ["terra", "", "offered"],
        ["luna", "", ""]
      ]);
      // On the instance default no binding is the default.
      expect(state(formFor("", ["luna"]))).toEqual([
        ["sol", "", ""],
        ["terra", "", ""],
        ["luna", "", "offered"]
      ]);
      // A default that is no longer a usable binding keeps a row.
      expect(state(formFor("retired", []))).toContainEqual(["retired", "default", "offered"]);
    });

    it("keeps the other models' state when the default changes", () => {
      const moved = selectAgentModelBinding(formFor("sol", ["terra"]), "luna", references);
      // The previous default was only offered implicitly, so it is no longer offered.
      expect(state(moved)).toEqual([
        ["sol", "", ""],
        ["terra", "", "offered"],
        ["luna", "default", "offered"]
      ]);
      expect(agentFormToConfig(moved)).toMatchObject({
        modelBindingId: "luna",
        userSelectableModelBindingIds: ["terra"]
      });

      // A listed model that becomes the default is not stored in the list, and is offered
      // again when the default moves on.
      const promoted = selectAgentModelBinding(formFor("sol", ["terra"]), "terra", references);
      expect(agentFormToConfig(promoted)).not.toHaveProperty("userSelectableModelBindingIds");
      expect(state(selectAgentModelBinding(promoted, "sol", references))).toEqual(
        state(formFor("sol", ["terra"]))
      );
    });

    it("keeps each model's reasoning effort with its row when the default changes", () => {
      const form = agentConfigToForm({
        name: "assistant",
        displayName: "Assistant",
        instructions: "Help the user.",
        modelBindingId: "sol",
        reasoningEffort: "high",
        userSelectableModelBindingIds: ["terra"],
        modelReasoningEfforts: { terra: "low" }
      });
      const efforts = (state: typeof form) =>
        Object.fromEntries(
          agentModelRows(state, modelBindings).map((row) => [row.bindingId, row.reasoningEffort])
        );
      expect(efforts(form)).toEqual({ sol: "high", terra: "low", luna: "" });

      // Terra becomes the default: its effort is the agent's, Sol's leaves with Sol.
      const toTerra = selectAgentModelBinding(form, "terra", references);
      expect(efforts(toTerra)).toEqual(efforts(form));
      expect(agentFormToConfig(toTerra)).toMatchObject({
        modelBindingId: "terra",
        reasoningEffort: "low"
      });
      // Sol was only offered implicitly, so nothing of it is saved until it is ticked.
      expect(agentFormToConfig(toTerra)).not.toHaveProperty("modelReasoningEfforts");
      expect(
        agentFormToConfig(
          setAgentModelUserSelectable(toTerra, "sol", true, references.modelBindingIds)
        )
      ).toMatchObject({
        userSelectableModelBindingIds: ["sol"],
        modelReasoningEfforts: { sol: "high" }
      });
      // Moving back restores the loaded config exactly.
      expect(agentFormToConfig(selectAgentModelBinding(toTerra, "sol", references))).toEqual(
        agentFormToConfig(form)
      );
      // A default without an effort of its own leaves `reasoningEffort` unset.
      expect(
        agentFormToConfig(selectAgentModelBinding(form, "luna", references))
      ).not.toHaveProperty("reasoningEffort");
      // The instance default has an effort like any other default.
      const toInstance = selectAgentModelBinding(form, "", references);
      expect(
        agentFormToConfig(setAgentModelReasoningEffort(toInstance, "", "medium"))
      ).toMatchObject({ reasoningEffort: "medium", modelReasoningEfforts: { terra: "low" } });
    });

    it("sets an effort per row and saves it only for offered models", () => {
      const form = formFor("sol", ["terra"]);
      const edited = setAgentModelReasoningEffort(
        setAgentModelReasoningEffort(
          setAgentModelReasoningEffort(form, "sol", "high"),
          "terra",
          "low"
        ),
        "luna",
        "xhigh"
      );
      expect(agentFormToConfig(edited)).toMatchObject({
        reasoningEffort: "high",
        modelReasoningEfforts: { terra: "low" }
      });
      // Unticking drops the effort on save; re-ticking within the edit restores it.
      const unticked = setAgentModelUserSelectable(
        edited,
        "terra",
        false,
        references.modelBindingIds
      );
      expect(agentFormToConfig(unticked)).not.toHaveProperty("modelReasoningEfforts");
      expect(
        agentFormToConfig(
          setAgentModelUserSelectable(unticked, "terra", true, references.modelBindingIds)
        )
      ).toMatchObject({ modelReasoningEfforts: { terra: "low" } });
      // "Model default" removes the entry.
      expect(
        agentFormToConfig(setAgentModelReasoningEffort(edited, "terra", ""))
      ).not.toHaveProperty("modelReasoningEfforts");
    });

    it("ticks and unticks a model and drops ids of bindings that no longer exist", () => {
      const form = formFor("sol", ["terra", "retired"]);
      const ticked = setAgentModelUserSelectable(form, "luna", true, references.modelBindingIds);
      expect(ticked.userSelectableModelBindingIds).toEqual(["terra", "luna"]);
      expect(
        setAgentModelUserSelectable(ticked, "terra", false, references.modelBindingIds)
          .userSelectableModelBindingIds
      ).toEqual(["luna"]);
      expect(
        selectAgentModelBinding(form, "luna", references).userSelectableModelBindingIds
      ).toEqual(["terra"]);
    });
  });

  it("keeps the stored value of every field the form left untouched", () => {
    // Shapes the form would normalise: equal locales, surrounding whitespace, an empty prompt.
    const stored = {
      name: "assistant",
      displayName: { de: "FIONA", en: "FIONA" },
      description: { de: "Assistentin. ", en: "Assistant." },
      welcomeMessage: { de: "Wie kann ich helfen?", en: "How can I help?" },
      instructions: "Help the user.",
      modelBindingId: "sol",
      toolNames: [],
      skillNames: [],
      initialPrompts: [
        { prompt: { de: "Prüfe.", en: "Check." }, title: "Check" },
        { title: "", prompt: "" }
      ]
    };
    const form = agentConfigToForm(stored);

    expect(
      editedAgentConfig({ ...form, userSelectableModelBindingIds: ["terra"] }, stored, [])
    ).toEqual({ ...stored, userSelectableModelBindingIds: ["terra"] });
    // An edited field is saved in the form's shape; a new agent has nothing to keep.
    expect(
      editedAgentConfig({ ...form, description: { en: "New", de: "New" } }, stored, [])
    ).toEqual({
      ...stored,
      description: "New"
    });
    expect(editedAgentConfig(form, undefined, [])).toEqual(agentFormToConfig(form));
  });

  it("collapses identical locales to a plain string and drops empty localized fields", () => {
    expect(pairToLocalized({ en: "Same", de: "Same" })).toBe("Same");
    expect(pairToLocalized({ en: "Only English", de: "" })).toEqual({ en: "Only English" });
    expect(pairToLocalized({ en: " ", de: "" })).toBeUndefined();
    expect(localizedToPair("Plain")).toEqual({ en: "Plain", de: "Plain" });
  });

  it("drops fully empty initial prompts on save", () => {
    const form = agentConfigToForm({
      name: "a",
      displayName: "Agent",
      instructions: "x",
      toolNames: [],
      skillNames: [],
      initialPrompts: []
    });
    form.initialPrompts = [
      { title: { en: "", de: "" }, prompt: { en: "", de: "" } },
      { title: { en: "Keep", de: "" }, prompt: { en: "Do it", de: "" } }
    ];

    const config = agentFormToConfig(form);
    expect(config.initialPrompts).toEqual([{ title: { en: "Keep" }, prompt: { en: "Do it" } }]);
  });

  it("round-trips a skill config", () => {
    const config = {
      name: "review",
      title: "Review",
      description: "How to review",
      content: "# Steps\n1. Read.",
      resources: [
        {
          path: "references/checks.md",
          mediaType: "text/markdown",
          content: "# Checks"
        }
      ]
    };
    expect(skillFormToConfig(skillConfigToForm(config))).toEqual(config);
  });
});

describe("agent availability model", () => {
  const selected = (personalWorkspaces: boolean, collaborationWorkspaceIds: string[]) => ({
    mode: "selected" as const,
    personalWorkspaces,
    collaborationWorkspaceIds
  });

  it("summarises availability for the agent list", () => {
    expect(
      agentAvailabilitySummary({
        mode: "all",
        personalWorkspaces: false,
        collaborationWorkspaceIds: []
      })
    ).toEqual({ kind: "all" });
    expect(agentAvailabilitySummary(selected(false, ["a", "b", "c"]))).toEqual({
      kind: "workspaces",
      count: 3,
      personalWorkspaces: false
    });
    expect(agentAvailabilitySummary(selected(true, []))).toEqual({ kind: "personal" });
    expect(agentAvailabilitySummary(selected(false, []))).toEqual({ kind: "hidden" });
    // An agent without stored availability is hidden.
    expect(agentAvailabilitySummary(undefined)).toEqual({ kind: "hidden" });
    expect(agentAvailabilityToForm(undefined)).toEqual(selected(false, []));
  });

  it("compares selections regardless of order and ignores them for all workspaces", () => {
    expect(
      agentAvailabilityFormsEqual(selected(true, ["a", "b"]), selected(true, ["b", "a"]))
    ).toBe(true);
    expect(agentAvailabilityFormsEqual(selected(true, ["a"]), selected(false, ["a"]))).toBe(false);
    expect(agentAvailabilityFormsEqual(selected(true, ["a"]), selected(true, ["b"]))).toBe(false);
    expect(
      agentAvailabilityFormsEqual(
        { mode: "all", personalWorkspaces: false, collaborationWorkspaceIds: [] },
        { mode: "all", personalWorkspaces: true, collaborationWorkspaceIds: ["a"] }
      )
    ).toBe(true);
  });
});

describe("texts per language", () => {
  it("counts per language the texts that are written in the other one only", () => {
    const form = agentConfigToForm({
      name: "assistant",
      displayName: { de: "Assistent" },
      description: { en: "Help with the workflow.", de: "Hilfe beim Workflow." },
      welcomeMessage: { en: "How can I help?" },
      instructions: "Help the user.",
      toolNames: [],
      skillNames: [],
      initialPrompts: [
        { title: { en: "Weather" }, prompt: { en: "Check the weather.", de: "Prüfe das Wetter." } }
      ]
    });

    // English lacks the name; German lacks the welcome message and the prompt's title.
    expect(agentMissingTranslations(form)).toEqual({ en: 1, de: 2 });
  });

  it("does not count a text that is empty in both, only blank in one, or the same in both", () => {
    const form = emptyAgentForm();

    expect(agentMissingTranslations(form)).toEqual({ en: 0, de: 0 });
    expect(
      agentMissingTranslations({
        ...form,
        displayName: { en: "Assistant", de: "   " },
        welcomeSubtitle: { en: " ", de: "" },
        initialPrompts: [{ title: { en: "", de: "" }, prompt: { en: "", de: "Frage" } }]
      })
    ).toEqual({ en: 1, de: 1 });
    expect(
      agentMissingTranslations(agentConfigToForm({ name: "assistant", displayName: "Assistant" }))
    ).toEqual({ en: 0, de: 0 });
  });
});

describe("changed fields", () => {
  const loaded = agentConfigToForm({
    name: "assistant",
    displayName: { en: "Assistant", de: "Assistent" },
    instructions: "Help the user.",
    toolNames: ["read_skill"],
    skillNames: [],
    initialPrompts: [{ title: "Weather", prompt: "Check the weather." }]
  });

  it("counts no change on a form as loaded, on a copy of it, or after a change back", () => {
    expect(countChangedFields(loaded, loaded)).toBe(0);
    expect(countChangedFields(agentConfigToForm(agentFormToConfig(loaded)), loaded)).toBe(0);
    const edited = { ...loaded, toolNames: [...loaded.toolNames, "show_view"] };
    const back = { ...edited, toolNames: edited.toolNames.filter((name) => name !== "show_view") };
    expect(countChangedFields(edited, loaded)).toBe(1);
    expect(countChangedFields(back, loaded)).toBe(0);
  });

  it("counts each field that differs once, however much of it changed", () => {
    expect(
      countChangedFields(
        { ...loaded, displayName: { en: "Helper", de: "Helfer" }, instructions: "Be brief." },
        loaded
      )
    ).toBe(2);
    expect(
      countChangedFields(
        {
          ...loaded,
          toolNames: ["read_skill", "show_view"],
          initialPrompts: [...loaded.initialPrompts, ...loaded.initialPrompts]
        },
        loaded
      )
    ).toBe(2);
    expect(countChangedFields({ ...loaded, fastMode: true }, loaded)).toBe(1);
  });

  it("counts the fields of a skill the same way", () => {
    const skill = skillConfigToForm({ name: "review", title: "Review", content: "# Steps" });

    expect(countChangedFields(skill, skill)).toBe(0);
    expect(
      countChangedFields(
        {
          ...skill,
          content: "# Steps\n1. Read.",
          files: [{ path: "references/a.md", bytes: 0, text: "" }]
        },
        skill
      )
    ).toBe(2);
  });
});

describe("a started asset", () => {
  const start = { name: "tax-assistant", title: "Steuer-Assistent" };

  it("starts an agent with its id and its name in the reader's language only", () => {
    expect(startedAgentForm(start, "de")).toEqual({
      ...emptyAgentForm(),
      name: "tax-assistant",
      displayName: { en: "", de: "Steuer-Assistent" }
    });
    expect(startedAgentForm(start, "en").displayName).toEqual({ en: "Steuer-Assistent", de: "" });
    // The other language is one text short until somebody writes it.
    expect(agentMissingTranslations(startedAgentForm(start, "de"))).toEqual({ en: 1, de: 0 });
    expect(agentFormToConfig(startedAgentForm(start, "de"))).toMatchObject({
      name: "tax-assistant",
      displayName: { de: "Steuer-Assistent" }
    });
  });

  it("starts a skill with its id and its title", () => {
    expect(
      skillFormToConfig(startedSkillForm({ name: "tax-review", title: "Tax review" }))
    ).toEqual({ name: "tax-review", title: "Tax review", description: "", content: "" });
  });
});

// The draft of an asset whose kind brings a preview, such as a form page, opens beside the
// chat when the agent saves it (EW-9c2): the answer of `platform.assets.put` says `preview`,
// and the run's newest such save opens the surface once.
describe("a save with a preview", () => {
  const created = {
    output: {
      saved: true,
      revision: 1,
      created: true,
      kind: "form_page",
      name: "firm-look",
      title: "Our forms",
      preview: true
    }
  };
  const savedAgain = {
    output: { saved: true, revision: 2, kind: "form_page", name: "firm-look", preview: true }
  };

  it("is read from the answer of platform.assets.put that says preview, and from no other", () => {
    expect(previewedDraftOfCall({ toolName: "platform.assets.put", result: created })).toEqual({
      kind: "form_page",
      name: "firm-look",
      title: "Our forms",
      revision: 1
    });
    // Without a title the card names the asset.
    expect(
      previewedDraftOfCall({ toolName: "platform.assets.put", result: savedAgain })?.title
    ).toBe("firm-look");
    const without = { output: { ...created.output, preview: undefined } };
    expect(previewedDraftOfCall({ toolName: "platform.assets.put", result: without })).toBe(
      undefined
    );
    expect(previewedDraftOfCall({ toolName: "workspace.open", result: created })).toBe(undefined);
    expect(
      previewedDraftOfCall({ toolName: "platform.assets.put", result: created, isError: true })
    ).toBe(undefined);
  });

  it("opens the newest save of a run beside the chat, once per call", () => {
    const call = (toolCallId: string, output: unknown, state = "output_available") => ({
      type: "tool_call",
      toolCallId,
      toolName: "platform.assets.put",
      state,
      output
    });
    const handled = new Set<string>();
    const ask = (parts: ReturnType<typeof call>[]) =>
      assetPreviewSurfaceAfterRunCalls({ conversationId: "conv-1", parts, handled });

    expect(ask([call("c-1", created, "input_available")])).toBeUndefined();
    expect(ask([call("c-1", created), call("c-2", savedAgain)])).toEqual({
      kind: "asset_preview",
      key: "asset-preview:form_page:firm-look:2",
      title: "firm-look",
      conversationId: "conv-1",
      assetKind: "form_page",
      name: "firm-look",
      revision: 2
    });
    expect(ask([call("c-1", created), call("c-2", savedAgain)])).toBeUndefined();
  });
});
