/**
 * The console hook: in an agent tab, each `console` call, uncaught error and
 * unhandled promise rejection is recorded and reported to the background,
 * which keeps them for `console`. The page's console works as before: each
 * call still reaches it. In a user tab nothing is recorded.
 *
 * Messages are sent in batches, at most one batch per turn of the event loop,
 * so a page that logs in a tight loop sends few messages. Each batch names its
 * document. When an agent asks for the messages, the background asks the top
 * frame for its document and what it has queued (see `CONSOLE_QUERY`), so that it shows that page's
 * messages only, even before the page's first batch has arrived.
 */
import { MAX_CONSOLE_PER_TAB, type ConsoleLevel } from "@quickbrownfox/protocol";
import { formatArgs, sourceOf } from "./console-format.ts";
import type { HookFrame } from "./frame.ts";

/** The hook's name, for its events. */
export const CONSOLE_HOOK = "console";

/** A message as the frame reports it. */
export interface FrameEntry {
  level: ConsoleLevel;
  text: string;
  source?: string;
  /** When it was logged, in milliseconds since the epoch: frames' times compare. */
  at: number;
}

/** What the frame reports: a batch of messages from one document. */
export interface ConsoleEvent {
  /** This document's id, new each time the frame loads a page. */
  document: string;
  entries: FrameEntry[];
  /** How many messages the frame let go before sending, past its own cap. */
  dropped: number;
}

/**
 * The background's question to a tab's top frame: which document is it? The
 * frame answers with a batch of what it has queued, which names its document:
 * so the background has the newest messages, whatever is still on its way.
 */
export const CONSOLE_QUERY = "qbf-console-document";

/** The console methods recorded, and the level each logs at. */
const METHODS: readonly (readonly [string, ConsoleLevel])[] = [
  ["log", "log"],
  ["info", "info"],
  ["warn", "warn"],
  ["error", "error"],
  ["debug", "debug"],
  ["trace", "log"],
  ["dir", "log"],
];

export function hookConsole(frame: HookFrame): void {
  // Not randomUUID: it exists only in secure contexts, and a page may be plain http.
  const newDocument = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join("-");
  let document = newDocument();
  let queue: FrameEntry[] = [];
  let dropped = 0;
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    if (queue.length === 0 && dropped === 0) return;
    if (frame.role() !== "user") frame.report(CONSOLE_HOOK, { document, entries: queue, dropped } satisfies ConsoleEvent);
    queue = [];
    dropped = 0;
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(flush, 0);
  };
  const record = (level: ConsoleLevel, text: string, source: string | undefined) => {
    if (frame.role() === "user") return;
    if (queue.length >= MAX_CONSOLE_PER_TAB) {
      queue.shift();
      dropped++;
    }
    queue.push({ level, text, ...(source !== undefined ? { source } : {}), at: performance.timeOrigin + performance.now() });
    schedule();
  };

  const console = frame.page.console as Record<string, unknown> | undefined;
  if (typeof console === "object" && console !== null) {
    for (const [name, level] of METHODS) {
      const native = console[name];
      if (typeof native !== "function") continue;
      frame.replace(console, name, (...args: unknown[]) => {
        record(level, formatArgs(args), sourceOf(new Error().stack));
        // Passed one by one: the page's function can't read an array made here.
        return native.call(console, ...args);
      });
    }
    const nativeAssert = console.assert;
    if (typeof nativeAssert === "function") {
      frame.replace(console, "assert", (...args: unknown[]) => {
        if (!args[0]) {
          const message = formatArgs(args.slice(1));
          record("error", message === "" ? "Assertion failed" : `Assertion failed: ${message}`, sourceOf(new Error().stack));
        }
        return nativeAssert.call(console, ...args);
      });
    }
  }

  window.addEventListener("error", (event) => {
    // Only the page's uncaught errors: a resource's failed load doesn't bubble to the window.
    if (!(event instanceof ErrorEvent)) return;
    const message = String(event.message ?? "");
    const source = event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined;
    record("error", message.startsWith("Uncaught") ? message : `Uncaught ${message}`, source === undefined ? undefined : sourceOf(`@${source}`));
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason;
    const { fileName, lineNumber, columnNumber } = (typeof reason === "object" && reason !== null ? reason : {}) as Record<string, unknown>;
    const source = typeof fileName === "string" && fileName !== "" ? sourceOf(`@${fileName}:${Number(lineNumber)}:${Number(columnNumber)}`) : undefined;
    record("error", `Uncaught (in promise) ${formatArgs([reason])}`, source);
  });

  if (window === window.top) {
    browser.runtime.onMessage.addListener((message: unknown) => {
      if ((message as { type?: unknown } | null)?.type !== CONSOLE_QUERY) return undefined;
      const batch: ConsoleEvent = { document, entries: frame.role() === "user" ? [] : queue, dropped: frame.role() === "user" ? 0 : dropped };
      queue = [];
      dropped = 0;
      return Promise.resolve(batch);
    });
    // A page restored from the back-forward cache is shown anew: its messages start afresh, as on a load.
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) document = newDocument();
    });
  }
}
