/**
 * Console capture: the console messages and uncaught errors of an agent tab's
 * page, as `page.console` returns them. Capture runs in agent tabs only, from
 * the start of each page, through the page hooks.
 */
import type { TabParams } from "./methods.ts";

/** A message's level. Uncaught errors and unhandled promise rejections are errors. */
export const CONSOLE_LEVELS = ["log", "info", "warn", "error", "debug"] as const;
export type ConsoleLevel = (typeof CONSOLE_LEVELS)[number];

export interface ConsoleParams extends TabParams {
  /** Only errors: console.error, uncaught errors and unhandled rejections. */
  errors?: boolean;
  /** Empty the tab's buffer and list nothing. */
  clear?: boolean;
}

/** One console message, as the list shows it. */
export interface ConsoleEntry {
  level: ConsoleLevel;
  /** The message, cut at MAX_CONSOLE_TEXT_CHARS. */
  text: string;
  /** Where it came from, such as `http://site/app.js:12:5`, if known. */
  source?: string;
}

export type ConsoleResult =
  | {
      kind: "list";
      /** The newest messages that match, oldest first, at most MAX_CONSOLE_LISTED. */
      entries: ConsoleEntry[];
      /** How many messages match, those listed included. */
      matched: number;
      /** How many older messages of this page were let go, past MAX_CONSOLE_PER_TAB. */
      dropped: number;
      /** How many messages came from frames of other Sites the agent may not read. */
      hidden: number;
    }
  | { kind: "cleared"; cleared: number };

/** The most messages a tab keeps for its current page: the oldest go first. */
export const MAX_CONSOLE_PER_TAB = 1_000;
/** The most messages one `console` lists: the newest. */
export const MAX_CONSOLE_LISTED = 100;
/** The longest message text kept. */
export const MAX_CONSOLE_TEXT_CHARS = 1_000;
/** The longest source location kept. */
export const MAX_CONSOLE_SOURCE_CHARS = 300;
