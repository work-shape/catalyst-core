// @vitest-environment happy-dom

import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  createApiClient,
  type ExecutionProfileReleaseView,
  type ExecutionProfileView
} from "@work-shape/catalyst-api-client";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { administration } from "@work-shape/catalyst-chat-ui/admin";
import {
  ExecutionProfilesPage,
  createTranslationContext,
  emptyForm,
  formOfProfile,
  inputOfForm,
  limitAmount,
  limitInUnit,
  newRule,
  parseNumber,
  refusalErrors,
  settingsCatalog,
  visibleSettingsPages,
  type ExecutionProfileForm
} from "./support/chat-ui";
import type { SettingsViewer } from "./support/chat-ui/shared";
import { platformContext } from "./chat-ui-build-fixtures";
import {
  mountPage,
  personalWorkspace,
  SETTINGS_INSTANCE_URL,
  settingsPageContext,
  settingsUser,
  waitForText
} from "./chat-ui-settings-fixtures";

// Settings > Instance > Execution profiles (AW-5b): who sees the page, what the form sends for
// what a person types, and where a refusal of the server is shown.

const GIB = 1024 * 1024 * 1024;
const CEILINGS = {
  cpu: 1,
  memoryBytes: 4 * GIB,
  pids: 128,
  diskBytes: 2 * GIB,
  commandTimeoutSeconds: 900,
  lifetimeSeconds: 7200,
  idleTimeoutSeconds: 600
};
const RELEASE: ExecutionProfileReleaseView = {
  images: ["runner"],
  networkWithoutSandboxedRuntime: false
};

function profile(overrides: Partial<ExecutionProfileView> = {}): ExecutionProfileView {
  return {
    name: "python-packages",
    description: "Installs from PyPI",
    image: "runner",
    limits: { memoryBytes: 2 * GIB, commandTimeoutSeconds: 90 },
    network: {
      mode: "allowlist",
      allow: [
        { host: "files.pythonhosted.org", port: 443 },
        { host: "*.example.org", port: 8443 }
      ]
    },
    packages: { pypi: "https://pypi.org/simple" },
    fromRelease: false,
    revision: 3,
    hosts: ["files.pythonhosted.org:443", "*.example.org:8443", "pypi.org:443"],
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides
  };
}

const standard = profile({
  name: "standard",
  description: undefined,
  limits: CEILINGS,
  network: { mode: "none" },
  packages: {},
  fromRelease: true,
  revision: 1,
  hosts: [],
  updatedAt: undefined
});

const context = { creating: true, ceilings: CEILINGS, locale: "en" };

function form(overrides: Partial<ExecutionProfileForm> = {}): ExecutionProfileForm {
  return { ...emptyForm(RELEASE), name: "packages", ...overrides };
}

describe("who sees Execution profiles", () => {
  const catalog = settingsCatalog(administration);
  const viewer = (input: { module: boolean; actions: string[] }): SettingsViewer => ({
    user: settingsUser({ roles: ["user", "admin"] }),
    workspaces: [personalWorkspace()],
    platform: { ...platformContext(), instanceActions: input.actions },
    modules: input.module ? { agentWorkspaces: { enabled: true } } : {}
  });
  const sees = (of: SettingsViewer) =>
    visibleSettingsPages(catalog, of).some(
      (page) => page.group === "instance" && page.id === "execution-profiles"
    );

  it("is a holder of execution_profiles.manage where the module is on, and nobody else", () => {
    expect(sees(viewer({ module: true, actions: ["execution_profiles.manage"] }))).toBe(true);
    expect(sees(viewer({ module: false, actions: ["execution_profiles.manage"] }))).toBe(false);
    expect(sees(viewer({ module: true, actions: ["policy.manage", "system.view"] }))).toBe(false);
    // Before the instance said what the viewer holds, and before its modules are read.
    expect(
      sees({
        user: settingsUser(),
        workspaces: [],
        modules: { agentWorkspaces: { enabled: true } }
      })
    ).toBe(false);
    expect(
      sees({
        user: settingsUser(),
        workspaces: [],
        platform: { ...platformContext(), instanceActions: ["execution_profiles.manage"] }
      })
    ).toBe(false);
  });
});

describe("the units of a limit", () => {
  it("reads bytes as GiB and seconds as minutes", () => {
    expect(limitInUnit("memoryBytes", 4 * GIB)).toBe(4);
    expect(limitInUnit("diskBytes", GIB / 2)).toBe(0.5);
    expect(limitInUnit("commandTimeoutSeconds", 900)).toBe(15);
    expect(limitInUnit("lifetimeSeconds", 90)).toBe(1.5);
    expect(limitInUnit("pids", 128)).toBe(128);
    expect(limitInUnit("cpu", 0.5)).toBe(0.5);
  });

  it("says an amount in the reader's language", () => {
    const en = createTranslationContext("en");
    const de = createTranslationContext("de");
    const words = (
      t: typeof en,
      locale: string,
      key: "diskBytes" | "idleTimeoutSeconds",
      n: number
    ) => {
      const amount = limitAmount(key, n, locale);
      return t.t(amount.key, amount.values);
    };
    expect(words(en, "en", "diskBytes", GIB * 1.5)).toBe("1.5 GiB");
    expect(words(de, "de", "diskBytes", GIB * 1.5)).toBe("1,5 GiB");
    expect(words(en, "en", "idleTimeoutSeconds", 600)).toBe("10 min");
  });

  it("takes a comma or a point and refuses what is no number", () => {
    expect(parseNumber(" 1,5 ")).toBe(1.5);
    expect(parseNumber("2.25")).toBe(2.25);
    expect(parseNumber("")).toBeUndefined();
    expect(parseNumber("-1")).toBeNull();
    expect(parseNumber("1e3")).toBeNull();
    expect(parseNumber("four")).toBeNull();
  });
});

describe("the form of a profile", () => {
  it("sends the contract's units for what a person typed", () => {
    const read = inputOfForm(
      form({
        description: "  Installs from PyPI ",
        limits: {
          cpu: "0,5",
          memoryBytes: "1.5",
          pids: "64",
          diskBytes: "",
          commandTimeoutSeconds: "10",
          lifetimeSeconds: "",
          idleTimeoutSeconds: "2,5"
        },
        network: "allowlist",
        rules: [
          newRule(" files.pythonhosted.org ", ""),
          newRule("*.example.org", "8443"),
          newRule("", "")
        ],
        mirrors: { pypi: " https://pypi.org/simple ", npm: "" }
      }),
      context
    );
    expect(read.errors).toBeUndefined();
    expect(read).toEqual({
      input: {
        description: "Installs from PyPI",
        image: "runner",
        limits: {
          cpu: 0.5,
          memoryBytes: 1.5 * GIB,
          pids: 64,
          commandTimeoutSeconds: 600,
          idleTimeoutSeconds: 150
        },
        network: {
          mode: "allowlist",
          allow: [
            { host: "files.pythonhosted.org", port: 443 },
            { host: "*.example.org", port: 8443 }
          ]
        },
        packages: { pypi: "https://pypi.org/simple" }
      }
    });
  });

  it("sends no limit for an empty field, and no rule or mirror without network", () => {
    const read = inputOfForm(
      form({
        rules: [newRule("pypi.org", "")],
        mirrors: { pypi: "https://pypi.org/simple", npm: "" }
      }),
      context
    );
    expect(read).toEqual({
      input: { image: "runner", limits: {}, network: { mode: "none" }, packages: {} }
    });
  });

  it("comes back from a stored profile as it was typed", () => {
    const stored = formOfProfile(profile(), "de");
    expect(stored.limits).toMatchObject({
      memoryBytes: "2",
      commandTimeoutSeconds: "1,5",
      cpu: ""
    });
    expect(stored.rules.map(({ host, port }) => ({ host, port }))).toEqual([
      { host: "files.pythonhosted.org", port: "" },
      { host: "*.example.org", port: "8443" }
    ]);
    expect(stored.mirrors).toEqual({ pypi: "https://pypi.org/simple", npm: "" });
    const again = inputOfForm(stored, { creating: false, ceilings: CEILINGS, locale: "de" });
    expect(again).toEqual({
      input: {
        description: "Installs from PyPI",
        image: "runner",
        limits: { memoryBytes: 2 * GIB, commandTimeoutSeconds: 90 },
        network: profile().network,
        packages: { pypi: "https://pypi.org/simple" }
      }
    });
  });

  it("says at the field what it can tell before sending", () => {
    const bad = newRule("pypi.org", "70000");
    const hostless = newRule("", "8443");
    const read = inputOfForm(
      form({
        name: "Packages_1",
        limits: { ...emptyForm(RELEASE).limits, memoryBytes: "8", pids: "1.5", cpu: "none" },
        network: "allowlist",
        rules: [bad, hostless]
      }),
      context
    );
    expect(read.errors).toEqual({
      name: { key: "executionProfiles.error.name" },
      "limit.memoryBytes": {
        key: "executionProfiles.error.aboveCeiling",
        values: { ceiling: "4" }
      },
      "limit.pids": { key: "executionProfiles.error.whole" },
      "limit.cpu": { key: "executionProfiles.error.number" },
      [`rule.${bad.id}.port`]: { key: "executionProfiles.error.port" },
      [`rule.${hostless.id}.host`]: { key: "executionProfiles.error.hostMissing" }
    });
    expect(inputOfForm(form({ name: "standard" }), context).errors).toEqual({
      name: { key: "executionProfiles.error.releaseProfile" }
    });
    // An edited profile keeps its name, whatever it is.
    expect(inputOfForm(form({ name: "" }), { ...context, creating: false }).errors).toBeUndefined();
  });

  it("never replaces a listed profile from New profile", () => {
    expect(
      inputOfForm(form({ name: "python" }), { ...context, existingNames: ["standard", "python"] })
        .errors
    ).toEqual({ name: { key: "executionProfiles.error.nameTaken" } });
  });

  it("keeps a stored limit the field shows rounded, and takes the shown ceiling as the ceiling", () => {
    const original = { memoryBytes: 300 * 1024 * 1024 };
    const stored = formOfProfile(
      {
        name: "small",
        image: "runner",
        limits: original,
        network: { mode: "none" },
        packages: {},
        fromRelease: false,
        revision: 1,
        hosts: []
      },
      "en"
    );
    const kept = inputOfForm(stored, { ...context, creating: false, original });
    expect(kept.errors).toBeUndefined();
    expect("input" in kept && kept.input.limits?.memoryBytes).toBe(300 * 1024 * 1024);

    const ceilings = { ...context.ceilings, memoryBytes: 3_000_000_000 };
    const shown = limitInUnit("memoryBytes", 3_000_000_000);
    const atCeiling = inputOfForm(
      form({ limits: { ...emptyForm(RELEASE).limits, memoryBytes: String(shown) } }),
      { ...context, ceilings }
    );
    expect(atCeiling.errors).toBeUndefined();
    expect("input" in atCeiling && atCeiling.input.limits?.memoryBytes).toBe(3_000_000_000);
  });

  it("refuses a separator in a count, which one reader takes for thousands", () => {
    expect(parseNumber("1.000", true)).toBeNull();
    expect(parseNumber("1,000", true)).toBeNull();
    expect(parseNumber("1000", true)).toBe(1000);
    const port = newRule("pypi.org", "1.000");
    expect(
      inputOfForm(form({ name: "ports", network: "allowlist", rules: [port] }), context).errors
    ).toEqual({ [`rule.${port.id}.port`]: { key: "executionProfiles.error.port" } });
  });

  it("does not keep a stored limit above a ceiling the release has since lowered", () => {
    const ceilings = { ...context.ceilings, memoryBytes: 4 * GIB };
    const original = { memoryBytes: 4 * GIB + 1 };
    const read = inputOfForm(form({ limits: { ...emptyForm(RELEASE).limits, memoryBytes: "4" } }), {
      ...context,
      creating: false,
      ceilings,
      original
    });
    expect("input" in read && read.input.limits?.memoryBytes).toBe(4 * GIB);
  });

  it("says an allowlist without a host or a mirror is empty before sending", () => {
    expect(
      inputOfForm(form({ name: "open", network: "allowlist", rules: [newRule()] }), context).errors
    ).toEqual({ allowlist: { key: "executionProfiles.error.allowlistEmpty" } });
  });
});

describe("where a refusal of the server is shown", () => {
  const address = newRule("10.0.0.1", "");
  const fine = newRule("pypi.org", "");
  const rules = { rules: [fine, address] };
  const at = (reason: string | undefined, details: Record<string, unknown> = {}) =>
    refusalErrors({ reason, details: { reason, ...details } }, rules, "en");

  it("is the row of the host it names", () => {
    expect(at("host_is_address", { host: "10.0.0.1" })).toEqual({
      [`rule.${address.id}.host`]: { key: "executionProfiles.error.hostIsAddress" }
    });
    expect(at("host_is_range", { host: "10.0.0.1" })).toEqual({
      [`rule.${address.id}.host`]: { key: "executionProfiles.error.hostIsRange" }
    });
    expect(at("host_not_a_name", { host: "pypi.org" })).toEqual({
      [`rule.${fine.id}.host`]: { key: "executionProfiles.error.hostNotAName" }
    });
    expect(at("port", { host: "pypi.org" })).toEqual({
      [`rule.${fine.id}.port`]: { key: "executionProfiles.error.port" }
    });
    // A host no row holds any more: the list says it.
    expect(at("host_is_address", { host: "192.0.2.1" })).toEqual({
      allowlist: { key: "executionProfiles.error.hostIsAddress" }
    });
  });

  it("is the limit, the mirror, the image, the network or the name it names", () => {
    expect(at("above_ceiling", { limit: "memoryBytes", ceiling: 4 * GIB })).toEqual({
      "limit.memoryBytes": { key: "executionProfiles.error.aboveCeiling", values: { ceiling: "4" } }
    });
    expect(at("mirror_not_https", { mirror: "npm" })).toEqual({
      "mirror.npm": { key: "executionProfiles.error.mirrorNotHttps" }
    });
    expect(at("mirror_credentials", { mirror: "pypi" })).toEqual({
      "mirror.pypi": { key: "executionProfiles.error.mirrorCredentials" }
    });
    expect(at("image_not_in_release", { image: "agent-workspace" })).toEqual({
      image: { key: "executionProfiles.error.image" }
    });
    expect(at("separate_host_required")).toEqual({
      network: { key: "executionProfiles.networkRefused" }
    });
    expect(at("mirror_needs_network")).toEqual({
      network: { key: "executionProfiles.error.mirrorNeedsNetwork" }
    });
    expect(at("allowlist_empty")).toEqual({
      allowlist: { key: "executionProfiles.error.allowlistEmpty" }
    });
    expect(at("profile_name")).toEqual({ name: { key: "executionProfiles.error.name" } });
    expect(at("release_profile")).toEqual({
      name: { key: "executionProfiles.error.releaseProfile" }
    });
  });

  it("is the form itself for a reason this screen does not know", () => {
    const whole = { form: { key: "executionProfiles.error.saveFailed" } };
    expect(at("a_reason_of_a_later_release")).toEqual(whole);
    expect(at(undefined)).toEqual(whole);
    expect(at("above_ceiling", { limit: "gpu", ceiling: 1 })).toEqual(whole);
    expect(at("no_boxes")).toEqual({ form: { key: "executionProfiles.error.noBoxes" } });
  });

  it("has words in both languages for every message", () => {
    for (const locale of ["en", "de"] as const) {
      const { t } = createTranslationContext(locale);
      for (const found of [
        at("host_is_address", { host: "10.0.0.1" }),
        at("mirror_query", { mirror: "npm" }),
        at("above_ceiling", { limit: "diskBytes", ceiling: 2 * GIB }),
        at("separate_host_required"),
        at(undefined)
      ])
        for (const message of Object.values(found)) {
          const text = t(message.key, message.values);
          expect(text).not.toBe(message.key);
          expect(text).not.toMatch(/\{\w+\}/u);
        }
    }
  });
});

function typeInto(field: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function choose(field: HTMLSelectElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  set?.call(field, value);
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

/** A release whose `agent-workspace` allows more processes than `runner`, as Chromium needs. */
const IMAGE_RELEASE: ExecutionProfileReleaseView = {
  images: ["runner", "agent-workspace"],
  networkWithoutSandboxedRuntime: false,
  imageCeilings: { runner: CEILINGS, "agent-workspace": { ...CEILINGS, pids: 512 } }
};

/** The operations that write the profile of the fixtures, `python-packages`. */
const WRITES = ["execution_profiles.put", "execution_profiles.delete"] as const;

/** The page against a fetch that answers the list and records what is written. */
async function openPage(input: {
  locale?: "en" | "de";
  items?: ExecutionProfileView[];
  release?: ExecutionProfileReleaseView;
  answerWrite?: () => Response;
}) {
  const writes: { operation: string | undefined; body: unknown }[] = [];
  const fetchImpl: typeof fetch = async (request, init) => {
    const sent = new Request(request, init);
    if (sent.method !== apiOperations["execution_profiles.list"].method) {
      const path = new URL(sent.url).pathname;
      writes.push({
        operation: WRITES.find(
          (name) =>
            apiOperations[name].method === sent.method &&
            apiOperations[name].path.replace(":name", "python-packages") === path
        ),
        body: sent.method === "PUT" ? await sent.json() : undefined
      });
      return input.answerWrite?.() ?? Response.json(profile());
    }
    return Response.json({
      items: input.items ?? [standard, profile()],
      release: input.release ?? RELEASE
    });
  };
  const mounted = await mountPage(
    settingsPageContext(createApiClient({ baseUrl: SETTINGS_INSTANCE_URL, fetchImpl })),
    input.locale ?? "en",
    createElement(ExecutionProfilesPage)
  );
  // The row of `standard`: the page's description names the profile before the list is read.
  await waitForText(mounted.container, "Revision 1");
  return { ...mounted, writes };
}

const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
};

const dialogForm = () => {
  const found = document.querySelector<HTMLFormElement>('[data-testid="execution-profile-form"]');
  if (!found) throw new Error("The form is not open");
  return found;
};

describe("Settings > Instance > Execution profiles", () => {
  it("lists the release's profile as the release's, and the instance's with their hosts", async () => {
    const page = await openPage({});
    try {
      const rows = [...page.container.querySelectorAll('[data-testid="execution-profile"]')];
      expect(rows.map((row) => row.getAttribute("data-name"))).toEqual([
        "standard",
        "python-packages"
      ]);
      expect(rows[0]?.textContent).toContain("From the release");
      expect(rows[0]?.textContent).toContain("No network");
      expect(rows[0]?.querySelector('button[aria-label^="Edit"]')).toBeNull();
      expect(rows[0]?.querySelector('button[aria-label^="Remove"]')).toBeNull();
      expect(rows[1]?.textContent).toContain("runner · 3 hosts · Revision 3");
      expect(rows[1]?.querySelector('button[aria-label="Edit python-packages"]')).not.toBeNull();
      // Nothing warns of a development switch that is off.
      expect(
        page.container.querySelector('[data-testid="execution-profiles-unsandboxed"]')
      ).toBeNull();
      expect(
        page.container.querySelector('[data-testid="execution-profile-unsandboxed"]')
      ).toBeNull();
    } finally {
      await page.unmount();
    }
  });

  it("warns of the development switch and says where no profile can have network", async () => {
    const page = await openPage({
      locale: "de",
      items: [standard],
      release: {
        images: ["runner"],
        networkWithoutSandboxedRuntime: true,
        networkRefusal: "separate_host_required"
      }
    });
    try {
      expect(page.container.textContent).toContain(
        "Boxen mit Netzwerk laufen ohne die abgeschottete Laufzeit"
      );
      expect(page.container.textContent).toContain(
        "Kein Profil dieser Instanz kann Netzwerk haben"
      );
      expect(page.container.textContent).toContain("Noch keine eigenen Profile");
      await act(async () => button("Neues Profil").click());
      const allowlist = [...dialogForm().querySelectorAll<HTMLButtonElement>('[role="radio"]')][1];
      expect(allowlist?.disabled).toBe(true);
      expect(dialogForm().textContent).toContain("Auf dieser Instanz nicht verfügbar");
    } finally {
      await page.unmount();
    }
  });

  it("says beside the allowlist what it bounds, and shows a refused host at its row", async () => {
    const page = await openPage({
      release: { images: ["runner"], networkWithoutSandboxedRuntime: true },
      answerWrite: () =>
        Response.json(
          {
            error: {
              code: "VALIDATION_FAILED",
              message: "'10.0.0.1' is no rule",
              details: { reason: "host_is_address", host: "10.0.0.1" }
            }
          },
          { status: 422 }
        )
    });
    try {
      // Every profile with network says so in the list; `standard` has none.
      const marked = [
        ...page.container.querySelectorAll('[data-testid="execution-profile-unsandboxed"]')
      ];
      expect(marked.map((badge) => badge.textContent)).toEqual(["No sandboxed runtime"]);
      expect(
        marked[0]?.closest('[data-testid="execution-profile"]')?.getAttribute("data-name")
      ).toBe("python-packages");
      await act(async () => button("Edit python-packages").click());
      const opened = dialogForm();
      expect(opened.textContent).toContain(
        "An allowlist bounds where a box can reach, not what it can say there"
      );
      expect(opened.textContent).toContain("domain fronting");
      expect(opened.textContent).toContain("only after it is published again");
      expect(opened.querySelector('[data-testid="execution-profiles-unsandboxed"]')).not.toBeNull();
      // The ceiling of each limit stands at its field.
      expect(opened.querySelector('[data-limit="memoryBytes"]')?.textContent).toContain(
        "At most 4 GiB"
      );

      const rows = [...opened.querySelectorAll('[data-testid="execution-profile-rule"]')];
      const host = rows[1]?.querySelector<HTMLInputElement>("input");
      if (!host) throw new Error("No second rule");
      await act(async () => typeInto(host, "10.0.0.1"));
      await act(async () => opened.requestSubmit());
      await waitForText(document.body, "An address is not allowed");
      expect(rows[1]?.textContent).toContain("An address is not allowed");
      expect(rows[0]?.textContent).not.toContain("An address is not allowed");
      expect(host.getAttribute("aria-invalid")).toBe("true");
      expect(document.body.textContent).toContain("Check the marked fields.");
      expect(page.writes).toEqual([
        {
          operation: "execution_profiles.put",
          body: {
            description: "Installs from PyPI",
            image: "runner",
            limits: { memoryBytes: 2 * GIB, commandTimeoutSeconds: 90 },
            network: {
              mode: "allowlist",
              allow: [
                { host: "files.pythonhosted.org", port: 443 },
                { host: "10.0.0.1", port: 8443 }
              ]
            },
            packages: { pypi: "https://pypi.org/simple" }
          }
        }
      ]);
      // Typing in the row takes the message back.
      await act(async () => typeInto(host, "example.org"));
      expect(rows[1]?.textContent).not.toContain("An address is not allowed");
    } finally {
      await page.unmount();
    }
  });

  it("lists a limit a profile leaves empty as its image's, and as standard's for an older server", async () => {
    const browser = profile({
      name: "browser",
      image: "agent-workspace",
      limits: {},
      network: { mode: "none" },
      packages: {},
      hosts: []
    });
    const detailsOf = async (container: HTMLElement) => {
      const row = container.querySelector('[data-name="browser"]');
      const open = row?.querySelector<HTMLButtonElement>("button[aria-expanded]");
      await act(async () => open?.click());
      return row?.textContent ?? "";
    };
    const current = await openPage({ items: [standard, browser], release: IMAGE_RELEASE });
    try {
      expect(await detailsOf(current.container)).toContain("Processes512 (the release's)");
    } finally {
      await current.unmount();
    }
    const older = await openPage({ items: [standard, browser] });
    try {
      expect(await detailsOf(older.container)).toContain("Processes128 (the release's)");
    } finally {
      await older.unmount();
    }
  });

  it("bounds the limits by the chosen image, and again when it is switched", async () => {
    const browser = profile({ image: "agent-workspace", limits: { pids: 512 } });
    const page = await openPage({ items: [standard, browser], release: IMAGE_RELEASE });
    try {
      await act(async () => button("Edit python-packages").click());
      const opened = dialogForm();
      const field = () => {
        const element = opened.querySelector<HTMLElement>('[data-limit="pids"]');
        if (!element) throw new Error("Missing process limit");
        return element;
      };
      const pids = field().querySelector<HTMLInputElement>("input");
      const image = opened.querySelector<HTMLSelectElement>("select");
      if (!pids || !image) throw new Error("No processes or image field");
      expect(pids.value).toBe("512");
      expect(field().textContent).toContain("At most 512");

      await act(async () => typeInto(pids, "513"));
      await act(async () => opened.requestSubmit());
      await waitForText(field(), "At most 512, the release's limit.");
      expect(page.writes).toEqual([]);

      // `runner` allows fewer: the saved 512 is above its ceiling, not kept.
      await act(async () => typeInto(pids, "512"));
      await act(async () => choose(image, "runner"));
      expect(field().textContent).toContain("At most 128");
      await act(async () => opened.requestSubmit());
      await waitForText(field(), "At most 128, the release's limit.");
      await act(async () => typeInto(pids, "129"));
      await act(async () => opened.requestSubmit());
      await waitForText(field(), "At most 128, the release's limit.");
      expect(page.writes).toEqual([]);

      // Back on `agent-workspace` the message of `runner`'s ceiling goes, and 512 is sent.
      await act(async () => choose(image, "agent-workspace"));
      expect(field().textContent).not.toContain("the release's limit");
      expect(field().textContent).toContain("At most 512");
      await act(async () => typeInto(pids, "512"));
      await act(async () => opened.requestSubmit());
      await vi.waitFor(() => expect(page.writes).toHaveLength(1));
      expect(page.writes[0]?.body).toMatchObject({
        image: "agent-workspace",
        limits: { pids: 512 }
      });
    } finally {
      await page.unmount();
    }
  });

  it("asks before removing and says what then fails", async () => {
    const page = await openPage({});
    try {
      await act(async () => button("Remove python-packages").click());
      expect(document.body.textContent).toContain("Remove python-packages?");
      expect(document.body.textContent).toContain("fails at its next box start");
      expect(page.writes).toEqual([]);
      await act(async () => button("Remove").click());
      await vi.waitFor(() => expect(page.writes).toHaveLength(1));
      expect(page.writes).toEqual([
        {
          operation: "execution_profiles.delete",
          body: undefined
        }
      ]);
    } finally {
      await page.unmount();
    }
  });
});
