/**
 * How a dialog in an agent tab is answered: by the answer the agent queued,
 * or else by the default, which never leaves a page waiting. Pure, so it can
 * be tested on its own.
 */
import type { DialogKind } from "@quickbrownfox/protocol";

/** An answer `dialog accept [text]` or `dialog dismiss` queued. */
export interface QueuedAnswer {
  accept: boolean;
  /** A prompt's answer; the prompt's own default text if left out. */
  text?: string;
}

/** What the page's call returns, and how it was answered. */
export interface DialogOutcome {
  /** `alert` returns nothing, `confirm` true or false, `prompt` its text or null. */
  value: undefined | boolean | string | null;
  accepted: boolean;
  /** The queued answer was used. */
  queued: boolean;
}

/**
 * Answers a dialog: with `queued` if given, else an alert is accepted and a
 * confirm or prompt dismissed. `defaultText` is a prompt's own default.
 */
export function answerDialog(kind: DialogKind, defaultText: string, queued?: QueuedAnswer): DialogOutcome {
  const accepted = queued?.accept ?? kind === "alert";
  const value = kind === "alert" ? undefined : kind === "confirm" ? accepted : accepted ? (queued?.text ?? defaultText) : null;
  return { value, accepted, queued: queued !== undefined };
}
