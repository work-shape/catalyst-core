import {
  apiOperations,
  executionProfileNameSchema,
  type ExecutionProfileView
} from "@work-shape/catalyst-api-contract";
import {
  AppError,
  STANDARD_EXECUTION_PROFILE,
  checkExecutionProfileDefinition,
  executionProfileCeilings,
  executionProfileHosts,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  standardExecutionProfile,
  type ExecutionProfile,
  type ExecutionProfileRelease
} from "@work-shape/catalyst-core";
import type { Route } from "../http/route";
import { requirePathParam } from "../routes/request-context";
import type { ChatServerOptions } from "../types";

// Execution profiles (agent-workspace.md, Execution profiles): four registered operations that
// require `execution_profiles.manage`, behind the module `agentWorkspaces`. A write is checked
// against the release (its images, its limits, no network on an instance with production data
// and no sandbox host) and recorded as `execution_profile.updated` with the name and the hosts.

/** Shown on every profile with network where boxes run without gVisor. */
const UNSANDBOXED_NETWORK_WARNING =
  "Boxes with network run without the sandboxed runtime on this instance ('allowNetworkWithoutSandboxedRuntime'): for development machines only.";

/** An allowlist bounds where a box connects, not what it says there: the proxy sees no content. */
const ALLOWLIST_SCOPE =
  "A host on a shared CDN can still carry data elsewhere by domain fronting: an allowlist bounds where a box connects, not what it sends there.";

/** The profile a path names: a name a profile may have, or a refusal before any store is read. */
function profileName(raw: string): string {
  const name = executionProfileNameSchema.safeParse(requirePathParam(raw, "Missing profile name"));
  if (!name.success)
    throw new AppError(
      "VALIDATION_FAILED",
      "A profile name is lowercase letters, digits and '-', starting with a letter, at most 63 characters.",
      { reason: "profile_name" }
    );
  return name.data;
}

export function registerExecutionProfileRoutes(route: Route, options: ChatServerOptions): void {
  const release = options.executionProfiles;
  const { clientInstanceId, stores } = options;
  const need = (): ExecutionProfileRelease => {
    if (!release)
      throw new AppError(
        "VALIDATION_FAILED",
        "This instance runs no boxes for agent steps: it has no sandbox that runs them.",
        { reason: "no_boxes" }
      );
    return release;
  };
  const view = (profile: ExecutionProfile): ExecutionProfileView => {
    const hosts = executionProfileHosts(profile);
    const warnings = [
      ...(hosts.length > 0 && release?.networkWithoutSandboxedRuntime
        ? [UNSANDBOXED_NETWORK_WARNING]
        : []),
      ...(hosts.length > 0 ? [ALLOWLIST_SCOPE] : [])
    ];
    return {
      name: profile.name,
      ...(profile.description === undefined ? {} : { description: profile.description }),
      image: profile.image,
      limits: profile.limits,
      network:
        profile.network.mode === "none"
          ? { mode: "none" }
          : { mode: "allowlist", allow: profile.network.allow.map((rule) => ({ ...rule })) },
      packages: profile.packages,
      fromRelease: profile.fromRelease,
      revision: profile.revision,
      hosts,
      ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
      ...(profile.updatedAt === undefined ? {} : { updatedAt: profile.updatedAt })
    };
  };
  const find = async (name: string): Promise<ExecutionProfile> => {
    if (name === STANDARD_EXECUTION_PROFILE) return standardExecutionProfile(need());
    const stored = await stores.executionProfiles.getExecutionProfile({ clientInstanceId, name });
    if (!stored) throw new AppError("NOT_FOUND", `There is no execution profile '${name}'.`);
    return stored;
  };

  route.operation(apiOperations["execution_profiles.list"], {
    execute: async () => {
      const current = need();
      return {
        items: [
          standardExecutionProfile(current),
          ...(await stores.executionProfiles.listExecutionProfiles({ clientInstanceId }))
        ].map(view),
        // What a screen says before a profile is written: the images to choose from, and
        // whether a profile with network is refused or runs without the sandboxed runtime.
        release: {
          images: [...current.images],
          imageCeilings: Object.fromEntries(
            current.images.map((image) => [image, executionProfileCeilings(current, image)])
          ),
          networkWithoutSandboxedRuntime: current.networkWithoutSandboxedRuntime === true,
          ...(current.networkRefusal ? { networkRefusal: current.networkRefusal } : {})
        }
      };
    }
  });

  route.operation(apiOperations["execution_profiles.get"], {
    execute: async (input) => view(await find(profileName(input.name)))
  });

  route.operation(apiOperations["execution_profiles.put"], {
    // A profile is put back as easily as it was changed.
    changeClass: "reversible",
    resource: (input) => ({ kind: "execution_profile", id: input.name }),
    execute: async (input, context) => {
      const name = profileName(input.name);
      const definition = checkExecutionProfileDefinition(
        name,
        {
          ...(input.description === undefined ? {} : { description: input.description }),
          image: input.image,
          limits: input.limits,
          network: input.network,
          packages: input.packages
        },
        need()
      );
      const { profile, previous } = await stores.executionProfiles.putExecutionProfile({
        clientInstanceId,
        name,
        definition,
        updatedBy: isAuthenticatedServicePrincipal(context.actor)
          ? context.actor.id
          : getSubjectUserId(context.actor),
        now: new Date().toISOString()
      });
      await context.audit.record("execution_profile.updated", {
        subject: name,
        payload: {
          name,
          removed: false,
          hosts: executionProfileHosts(profile),
          ...(previous ? { previousHosts: executionProfileHosts(previous) } : {})
        }
      });
      return view(profile);
    }
  });

  route.operation(apiOperations["execution_profiles.delete"], {
    changeClass: "reversible",
    resource: (input) => ({ kind: "execution_profile", id: input.name }),
    execute: async (input, context) => {
      const name = profileName(input.name);
      if (name === STANDARD_EXECUTION_PROFILE)
        throw new AppError(
          "VALIDATION_FAILED",
          "'standard' is the release's profile and is not changed or removed.",
          { reason: "release_profile" }
        );
      const removed = await stores.executionProfiles.deleteExecutionProfile({
        clientInstanceId,
        name
      });
      if (!removed) throw new AppError("NOT_FOUND", `There is no execution profile '${name}'.`);
      await context.audit.record("execution_profile.updated", {
        subject: name,
        payload: { name, removed: true, hosts: [], previousHosts: executionProfileHosts(removed) }
      });
      return view(removed);
    }
  });
}
