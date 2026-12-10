import { afterEach, describe, expect, it, vi } from "vitest";
import { withDeadline } from "@work-shape/catalyst-core";

// Probe for the changed-only PR check; this pull request is not merged.

afterEach(() => {
  vi.useRealTimers();
});

describe("a deadline", () => {
  it("ends at its time or with the caller, and lets go of both once disposed", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

    const timed = withDeadline(undefined, 1_000);
    vi.advanceTimersByTime(999);
    expect([timed.signal.aborted, timed.timedOut()]).toEqual([false, false]);
    vi.advanceTimersByTime(1);
    expect([timed.signal.aborted, timed.timedOut()]).toEqual([true, true]);

    const caller = new AbortController();
    const stopped = withDeadline(caller.signal, 1_000);
    caller.abort();
    expect([stopped.signal.aborted, stopped.timedOut()]).toEqual([true, false]);
    expect(vi.getTimerCount()).toBe(0);

    const kept = new AbortController();
    const disposed = withDeadline(kept.signal, 1_000);
    disposed.dispose();
    kept.abort();
    vi.advanceTimersByTime(1_000);
    // Whatever was handed the signal keeps working: disposing does not end it.
    expect(disposed.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
