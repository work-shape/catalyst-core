import { z } from "zod";
import { defineProvider } from "@work-shape/catalyst-core";
import { DEFAULT_BOX_SLOTS } from "../box/box-profile";
import { LocalBoxProvider } from "../box/local-box-provider";
import {
  LocalWorkspaceCommandProcessExecutor,
  type WorkspaceCommandProcessExecutor
} from "../workspace-command-executor";

/** Runs commands as processes of the worker itself. Config validation keeps it to development. */
export const localSandboxProvider = defineProvider({
  port: "sandbox",
  type: "local",
  configSchema: z.object({
    /** How many boxes of agent steps run at once: directories of the worker here. */
    boxSlots: z.number().int().positive().default(DEFAULT_BOX_SLOTS)
  }),
  external: false,
  create(config): WorkspaceCommandProcessExecutor {
    return new LocalWorkspaceCommandProcessExecutor({
      boxes: { provider: new LocalBoxProvider(), slots: config.boxSlots }
    });
  },
  // Commands run as processes of the worker itself: there is nothing to reach.
  async check() {
    return { ok: true };
  },
  describe(config) {
    return { boxSlots: config.boxSlots };
  }
});
