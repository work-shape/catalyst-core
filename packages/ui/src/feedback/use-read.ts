import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState
} from "react";
import type { Read } from "./read-view";

type ReadKey = readonly (string | number | boolean | null | undefined)[];

const sameKey = (one: ReadKey, other: ReadKey) =>
  one.length === other.length && one.every((part, index) => Object.is(part, other[index]));

/** What was answered last, and for which key. */
type Answer<T> = { key: ReadKey } & ({ failed: true } | { failed: false; data: T });

const ReadAgainContext = createContext(0);

/** Every `useRead` below it reads again when `value` changes. The shell sets it for a page. */
export const ReadAgainProvider = ReadAgainContext.Provider;

/**
 * Reads what a screen shows, for `ReadView`, where the screen has no data library of its own.
 * It reads when it first shows and again whenever `key` changes, so `key` names everything `load`
 * depends on, such as the workspace, the record and the filters. What was read for one key never
 * shows under another, however late it arrives. The signal ends a read nobody waits for any more.
 *
 * The second value reads again, such as after a change. What was read stays in sight meanwhile,
 * and a failure takes its place. On a page of a business area it also reads again by itself
 * when an agent's run in the chat beside it ends. Nobody asked for that read, so while it runs
 * and when it fails the page keeps what it shows.
 */
export function useRead<T>(
  key: ReadKey,
  load: (signal: AbortSignal) => Promise<T>
): [read: Read<T>, reload: () => void] {
  // The caller writes a new array each time. This one stays while its parts do.
  const [current, setCurrent] = useState(key);
  if (!sameKey(current, key)) setCurrent(key);
  const [attempt, setAttempt] = useState(0);
  const again = useContext(ReadAgainContext);
  const [answer, setAnswer] = useState<Answer<T>>();
  const start = useEffectEvent(load);
  // The read the screen asked for last, and whether it still waits for its answer.
  const asked = useRef<{ key: ReadKey; attempt: number; waiting: boolean }>(undefined);
  useEffect(() => {
    const stop = new AbortController();
    const last = asked.current;
    // A read that starts by itself in the middle of one the screen waits for takes its place.
    const waiting = last?.key !== current || last.attempt !== attempt || last.waiting;
    asked.current = { key: current, attempt, waiting };
    const settle = (next: Answer<T>) => {
      if (stop.signal.aborted || (next.failed && !waiting)) return;
      asked.current = { key: current, attempt, waiting: false };
      setAnswer(next);
    };
    const read = async () => start(stop.signal);
    read().then(
      (data) => settle({ key: current, failed: false, data }),
      () => settle({ key: current, failed: true })
    );
    return () => stop.abort();
  }, [current, attempt, again]);
  const reload = useCallback(() => {
    setAnswer((last) => (last?.failed ? undefined : last));
    setAttempt((count) => count + 1);
  }, []);
  const read = useMemo((): Read<T> => {
    if (!answer || !sameKey(answer.key, current)) return { status: "loading" };
    return answer.failed
      ? { status: "error", retry: reload }
      : { status: "ready", data: answer.data };
  }, [answer, current, reload]);
  return [read, reload];
}
