/**
 * One frame's side of the page hooks: the shared part that each hook (dialogs,
 * console and popups) builds on. It runs at document_start, before any page
 * script, so a hook can replace what the page sees (`alert`, `console.log`)
 * before the page first uses it.
 *
 * The frame does not know at first whether it is in an agent tab: it asks the
 * background, and the answer comes a moment later. It asks again when the page
 * is restored from the back-forward cache. Until then its role is
 * "unknown". Events hooks report are sent in an agent tab and, so that a step
 * that loads the page can report them, while the role is unknown; the
 * background drops those from user tabs. Once the role is "user", hooks report nothing.
 */
import { HOOKS_MESSAGE, isHooksMessage, type FrameRole, type FrameState, type HooksRequest } from "./messages.ts";

/**
 * Firefox's way for a content script to give the page a function: the page
 * calls it as its own, and it runs here, with the content script's rights.
 */
declare function exportFunction(fn: (...args: never[]) => unknown, target: object, options?: { defineAs?: string }): unknown;

/** How long a frame waits to hear its role: with no answer, it is in a user tab. */
const HELLO_WAIT_MS = 3_000;

/** What a hook works with, in one frame. */
export interface HookFrame {
  /** The page's own window, as page scripts see it (Xray vision waived). */
  readonly page: Record<string, unknown>;
  /** "agent" in an agent tab, "user" in any other tab, "unknown" until the background has said. */
  role(): FrameRole | "unknown";
  /** Calls `listener` each time the role becomes known or changes. */
  onRole(listener: (role: FrameRole) => void): void;
  /** What the background last said this hook needs to know in this frame, if anything. */
  state<T>(hook: string): T | undefined;
  /** Forgets the hook's state here, as when it is used up; the background is told by the hook's event. */
  clearState(hook: string): void;
  /** Tells the background what happened in the page; nothing in a user tab. */
  report(hook: string, event: unknown): void;
  /** Gives the page `fn` as `target[name]`, in place of what was there. */
  replace(target: object, name: string, fn: (...args: never[]) => unknown): void;
}

/** Starts this frame's side: asks the background for the frame's role and the hooks' state. */
export function startFrame(): HookFrame {
  let role: FrameRole | "unknown" = "unknown";
  let hooks: Record<string, unknown> = {};
  const listeners: ((role: FrameRole) => void)[] = [];

  const send = (request: HooksRequest) => browser.runtime.sendMessage(request).catch(() => {});
  const apply = (state: FrameState) => {
    const changed = state.role !== role;
    role = state.role;
    hooks = state.hooks ?? {};
    if (changed) for (const listener of listeners) listener(role);
  };

  browser.runtime.onMessage.addListener((message: unknown) => {
    if (isHooksMessage(message) && message.kind === "update") apply(message);
  });
  const fallback = setTimeout(() => {
    if (role === "unknown") apply({ role: "user", hooks: {} });
  }, HELLO_WAIT_MS);
  const hello = () =>
    browser.runtime
      .sendMessage({ type: HOOKS_MESSAGE, kind: "hello" } satisfies HooksRequest)
      .then((state: FrameState | undefined) => apply(state?.role === "agent" ? state : { role: "user", hooks: {} }))
      .catch(() => apply({ role: "user", hooks: {} }));
  void hello().finally(() => clearTimeout(fallback));
  // No update reaches a page in the back-forward cache: once restored, what it knew, such as a queued
  // answer, may have been taken back. This runs before the page's own listeners.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    hooks = {};
    void hello();
  });

  return {
    page: (window as unknown as { wrappedJSObject: Record<string, unknown> }).wrappedJSObject,
    role: () => role,
    onRole: (listener) => void listeners.push(listener),
    state: <T>(hook: string) => hooks[hook] as T | undefined,
    clearState: (hook) => void delete hooks[hook],
    report(hook, event) {
      if (role !== "user") void send({ type: HOOKS_MESSAGE, kind: "event", hook, event });
    },
    replace(target, name, fn) {
      exportFunction(fn, target, { defineAs: name });
    },
  };
}
