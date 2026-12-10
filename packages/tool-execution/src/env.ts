import { DEFAULT_WORKSPACE_COMMAND_PATH } from "./workspace-command-executor";

export function readToolExecutionEnv(): { path: string } {
  return { path: process.env.PATH ?? DEFAULT_WORKSPACE_COMMAND_PATH };
}

/**
 * Native tools inherit the whole environment of this process. Which variables a child may see
 * is a decision of its own; this module only keeps the read in one place.
 */
export function readDocumentExecutionEnv(): NodeJS.ProcessEnv {
  return process.env;
}

/**
 * The environment of the Docker client. Without an endpoint the client drives the engine of
 * this machine only: `DOCKER_HOST` and `DOCKER_CONTEXT` are dropped, so no variable points it
 * at an engine that config validation never saw. With one, `--host` names it.
 */
export function readDockerClientEnv(endpoint: string | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) =>
      value === undefined ||
      (endpoint === undefined && (key === "DOCKER_HOST" || key === "DOCKER_CONTEXT"))
        ? []
        : [[key, value]]
    )
  );
}
