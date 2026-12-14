/**
 * The dialog hook: in an agent tab, `alert`, `confirm` and `prompt` never
 * wait for a person. Each is answered at once, by the answer the agent queued
 * with `dialog`, or else by the default (see `answerDialog`), and reported to
 * the background. In a user tab they are the page's own, untouched.
 *
 * While the frame's role is still unknown, just after it starts, an `alert`
 * is answered at once too: if the tab turns out to be the user's, the alert
 * is shown to them then. A `confirm` or `prompt` is the page's own until the
 * role is known, since its answer can't be taken back.
 */
import type { DialogKind } from "@quickbrownfox/protocol";
import { answerDialog, type QueuedAnswer } from "./dialog-answer.ts";
import type { HookFrame } from "./frame.ts";

/** The hook's name, for its state and events. */
export const DIALOG_HOOK = "dialog";

/** What the frame tells the background about a dialog it answered. */
export interface DialogEvent {
  kind: DialogKind;
  message: string;
  accepted: boolean;
  queued: boolean;
}

const KINDS: readonly DialogKind[] = ["alert", "confirm", "prompt"];

export function hookDialogs(frame: HookFrame): void {
  const { page } = frame;
  const nativeAlert = page.alert as ((message?: unknown) => void) | undefined;
  /** Alerts answered before the role was known: the user sees them if the tab is theirs. */
  const early: string[] = [];

  for (const kind of KINDS) {
    const native = page[kind] as ((...args: unknown[]) => unknown) | undefined;
    if (typeof native !== "function") continue;
    frame.replace(page, kind, (...args: unknown[]) => {
      const role = frame.role();
      // Passed one by one: the page's function can't read an array made here.
      if (role === "user" || (role === "unknown" && kind !== "alert")) return native.call(page, ...args);
      const message = args.length === 0 ? "" : text(args[0]);
      const queued = role === "agent" ? frame.state<QueuedAnswer>(DIALOG_HOOK) : undefined;
      const outcome = answerDialog(kind, kind === "prompt" && args[1] !== undefined ? text(args[1]) : "", queued);
      if (outcome.queued) frame.clearState(DIALOG_HOOK);
      if (role === "unknown") early.push(message);
      frame.report(DIALOG_HOOK, { kind, message, accepted: outcome.accepted, queued: outcome.queued } satisfies DialogEvent);
      return outcome.value;
    });
  }

  frame.onRole((role) => {
    const shown = early.splice(0);
    if (role === "user" && typeof nativeAlert === "function") for (const message of shown) nativeAlert.call(page, message);
  });
}

/** What a dialog shows for a value the page passed, as the page's own dialog would. */
function text(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "";
  }
}
