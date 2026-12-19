/**
 * The messages between the page-hooks content script and the background
 * page. A frame says `hello` once it starts; the background answers with the
 * frame's role and each hook's state, and sends an `update` when they change.
 * A hook reports what happened in the page as an `event`.
 */

/** Marks every page-hooks message, so other messages pass by. */
export const HOOKS_MESSAGE = "qbf-page-hooks";

/** Whether the frame is in an agent tab, where hooks act; in a user tab they leave the page alone. */
export type FrameRole = "agent" | "user";

/** The frame's role, and what each hook needs to know there, by hook name. */
export interface FrameState {
  role: FrameRole;
  hooks: Record<string, unknown>;
}

/** Content script to background. */
export type HooksRequest =
  | { type: typeof HOOKS_MESSAGE; kind: "hello" }
  | { type: typeof HOOKS_MESSAGE; kind: "event"; hook: string; event: unknown };

/** Background to content script, when the role or a hook's state changes. */
export interface HooksUpdate extends FrameState {
  type: typeof HOOKS_MESSAGE;
  kind: "update";
}

export function isHooksMessage(message: unknown): message is HooksRequest | HooksUpdate {
  return typeof message === "object" && message !== null && (message as { type?: unknown }).type === HOOKS_MESSAGE;
}
