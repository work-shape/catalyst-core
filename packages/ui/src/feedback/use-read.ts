import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import type { Read } from "./read-view";

/** What was answered last, and for which key. */
type Answer<T> = { key: string } & ({ failed: true } | { failed: false; data: T });

/**
 * Reads what a screen shows, for `ReadView`, where the screen has no data library of its own.
 * It reads when it first shows and again whenever `key` changes, so `key` names everything `load`
 * depends on, such as the workspace, the record and the filters. What was read for one key never
 * shows under another, however late it arrives. The signal ends a read nobody waits for any more.
 *
 * The second value reads again, such as after a change. What was read stays in sight meanwhile,
 * and a failure takes its place.
 */
export function useRead<T>(
  key: readonly (string | number | boolean | null | undefined)[],
  load: (signal: AbortSignal) => Promise<T>
): [read: Read<T>, reload: () => void] {
  const id = JSON.stringify(key);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer<T>>();
  const start = useEffectEvent(load);
  useEffect(() => {
    const stop = new AbortController();
    const settle = (next: Answer<T>) => {
      if (!stop.signal.aborted) setAnswer(next);
    };
    const read = async () => start(stop.signal);
    read().then(
      (data) => settle({ key: id, failed: false, data }),
      () => settle({ key: id, failed: true })
    );
    return () => stop.abort();
  }, [id, attempt]);
  const reload = useCallback(() => {
    setAnswer((current) => (current?.failed ? undefined : current));
    setAttempt((count) => count + 1);
  }, []);
  const read = useMemo((): Read<T> => {
    if (answer?.key !== id) return { status: "loading" };
    return answer.failed
      ? { status: "error", retry: reload }
      : { status: "ready", data: answer.data };
  }, [answer, id, reload]);
  return [read, reload];
}
