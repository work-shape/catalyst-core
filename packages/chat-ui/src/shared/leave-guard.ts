import { useEffect } from "react";

/**
 * The question a page with unsaved changes puts before the reader leaves it. It resolves with
 * `true` to leave. Every form with unsaved changes holds one, and they all ask the one question
 * `LeaveQuestion` shows.
 */
type LeaveGuard = () => Promise<boolean>;

const guards = new Set<LeaveGuard>();
const listeners = new Set<() => void>();
/** The one question that is open: every attempt to leave while it is waits for its answer. */
let question: { promise: Promise<boolean>; answer(leave: boolean): void } | undefined;
/** Set by an exit that needs no question. It ends with the page, or with the place it leads to. */
let unasked = false;

/** Holds the guard while a page has unsaved changes. The return value lets it go again. */
function holdLeaveGuard(): () => void {
  // Each hold is its own entry: two forms of a page let go one by one.
  const held: LeaveGuard = () => askToLeave();
  guards.add(held);
  notify();
  return () => {
    if (!guards.delete(held)) return;
    if (guards.size === 0) {
      // Nothing is unsaved any more: a question still open has its answer.
      unasked = false;
      answerLeaveQuestion(true);
    }
    notify();
  };
}

/** Whether a page asks before it is left. A shell with a router blocks navigation while it does. */
export function hasLeaveGuard(): boolean {
  return guards.size > 0;
}

export function subscribeLeaveGuard(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Asks the open page whether the reader may leave. Without a guard the answer is yes. */
export function mayLeave(): Promise<boolean> {
  const guard = [...guards].at(-1);
  return guard ? guard() : Promise.resolve(true);
}

/**
 * Holds the leave guard while `unsaved` is true: the reader is asked before the page is left,
 * and the browser asks before the tab closes or reloads.
 */
export function useLeaveGuard(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return;
    const release = holdLeaveGuard();
    // Closing or reloading the tab is the browser's own question.
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      release();
      window.removeEventListener("beforeunload", warn);
    };
  }, [unsaved]);
}

/**
 * The next way out of the page is taken without a question: a save that opens what it made, a
 * delete. Nothing where no page holds a guard.
 */
export function leaveUnasked(): void {
  if (guards.size > 0) unasked = true;
}

/** A new place is open: the next attempt to leave is asked about again. */
export function askBeforeLeavingAgain(): void {
  unasked = false;
}

/** Whether the question is open, for the dialog that shows it. */
export function leaveQuestionOpen(): boolean {
  return question !== undefined;
}

/** The reader's answer. "Leave" also lets the moves that follow it pass, such as a redirect. */
export function answerLeaveQuestion(leave: boolean): void {
  if (question === undefined) return;
  const { answer } = question;
  question = undefined;
  if (leave && guards.size > 0) unasked = true;
  answer(leave);
  notify();
}

function askToLeave(): Promise<boolean> {
  if (unasked) return Promise.resolve(true);
  if (question) return question.promise;
  let answer: (leave: boolean) => void = () => undefined;
  const promise = new Promise<boolean>((resolve) => {
    answer = resolve;
  });
  question = { promise, answer };
  notify();
  return promise;
}

function notify() {
  for (const listener of listeners) {
    listener();
  }
}
