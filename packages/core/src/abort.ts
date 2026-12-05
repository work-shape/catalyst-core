// Small pieces for work that has a time limit or a caller who may stop it. Each one lets go of
// its timer and its listeners as soon as it is over, so a long-lived signal collects nothing.

/** A time limit joined to the caller's signal. */
export interface Deadline {
  /** Ends when the time is up or the caller's signal ends, whichever is first. */
  readonly signal: AbortSignal;
  /**
   * Whether the time is up. It reads the clock, so it is true inside work that gives the
   * timer no turn, such as a long synchronous loop, before the signal could end.
   */
  timedOut(): boolean;
  /**
   * Lets go of the timer and of the caller's signal. It does not end `signal`: whatever was
   * handed it, such as a context that outlives the wait, keeps working.
   */
  dispose(): void;
}

/**
 * A deadline of `ms` milliseconds from now, which also ends with `outer`. Once it ends either
 * way it has let go of its timer and its listener, so a deadline nobody disposes costs nothing
 * after its time.
 */
export function withDeadline(outer: AbortSignal | undefined, ms: number): Deadline {
  const controller = new AbortController();
  const endsAt = performance.now() + ms;
  // The signal ends with the caller's own reason, or with a timeout as `AbortSignal.timeout`.
  const onOuterAbort = () => end(outer?.reason);
  const timer = setTimeout(
    () => end(new DOMException("The operation timed out.", "TimeoutError")),
    ms
  );
  function release() {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
  function end(reason: unknown) {
    release();
    controller.abort(reason);
  }
  if (outer?.aborted) end(outer.reason);
  else outer?.addEventListener("abort", onOuterAbort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => performance.now() >= endsAt,
    dispose: release
  };
}

/**
 * The answer of `work`, unless `signal` ends first: then it rejects with `toError()` at once,
 * so work that ignores the signal does not hold its caller. A later failure of `work` is
 * dropped. Without a signal it is `work` itself.
 */
export function raceSignal<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  toError: () => unknown
): Promise<T> {
  if (!signal) return work;
  // The race may be over before `work` fails.
  work.catch(() => undefined);
  if (signal.aborted) return Promise.reject(toError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(toError());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Waits `ms` milliseconds, or less where `signal` ends first. Answers whether the whole time
 * passed; it never rejects.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
