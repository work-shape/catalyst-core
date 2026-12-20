import { WorkspaceFilePathTakenError } from "@work-shape/catalyst-core";

// Keep local saves in order so their room checks include earlier saves and they avoid
// uploading competing objects. The store enforces free names across workers.
const savesOfWorkspace = new Map<string, Promise<void>>();
/** Each lost race lists again and takes the next free name; a save that keeps losing fails. */
const SAVE_ATTEMPTS = 5;

export function oneSaveAtATime<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const before = savesOfWorkspace.get(workspaceId) ?? Promise.resolve();
  const done = before.then(async () => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        // Another worker took the path. List again to check the next name and remaining room.
        if (!(error instanceof WorkspaceFilePathTakenError) || attempt >= SAVE_ATTEMPTS)
          throw error;
      }
    }
  });
  const forget = () => {
    if (savesOfWorkspace.get(workspaceId) === settled) savesOfWorkspace.delete(workspaceId);
  };
  const settled: Promise<void> = done.then(forget, forget);
  savesOfWorkspace.set(workspaceId, settled);
  return done;
}
