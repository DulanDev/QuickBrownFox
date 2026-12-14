/**
 * `console`: the console messages and uncaught errors of the current tab's
 * page, newest last. The extension captures them in agent tabs; this checks
 * the command line and writes the output.
 */
import { ExtensionMethods, MAX_CONSOLE_LISTED, MAX_CONSOLE_PER_TAB, type ConsoleEntry, type ConsoleResult } from "@quickbrownfox/protocol";
import { callTab, type CommandSpec } from "./commands.ts";
import { ParseError } from "./parse.ts";

/**
 * The most characters the listed messages take: under the call's output cap,
 * which cuts from the end, so the newest messages are never the ones cut.
 */
const MAX_LISTED_CHARS = 20_000;

export const consoleCommand: CommandSpec = {
  name: "console",
  summary: "Show the current tab's console messages and uncaught errors, newest last.",
  details:
    "console           the page's messages, oldest first: [level] text (source), the source where it is known.\n" +
    "                  Levels are log, info, warn, error and debug. Uncaught errors and unhandled promise\n" +
    `                  rejections are errors. At most the newest ${MAX_CONSOLE_LISTED} are listed, and fewer if they are long.\n` +
    "console --errors  only the errors.\n" +
    "console --clear   empties the list, so a later `console` shows only what comes after.\n\n" +
    "Messages are kept from the start of each page, for the current page only: loading another page\n" +
    `starts the list afresh. The page's newest ${MAX_CONSOLE_PER_TAB.toLocaleString("en-US")} are kept, and the output says how many were left out.\n` +
    "Works in agent tabs only: QuickBrownFox never hooks the user's own pages, so `console` there fails.\n" +
    "Needs the user's Read consent for the page's Site. Messages from a frame of another Site show only\n" +
    "under that Site's own Read consent; the rest are counted.",
  flags: [
    { name: "errors", summary: "only errors, uncaught errors and unhandled rejections" },
    { name: "clear", summary: "empty the list instead of showing it" },
  ],
  check({ flags }) {
    if (flags.errors !== undefined && flags.clear !== undefined) {
      throw new ParseError("console: --errors and --clear don't go together. Run `help console` for usage.");
    }
  },
  async run({ engine }, { flags }) {
    const tabId = engine.session.requireTab();
    const errors = flags.errors !== undefined;
    const clear = flags.clear !== undefined;
    const result = await callTab<ConsoleResult>(engine, ExtensionMethods.console, {
      tabId,
      ...(errors ? { errors } : {}),
      ...(clear ? { clear } : {}),
    });
    if (result.kind === "cleared") return `cleared ${count(result.cleared)} console message${result.cleared === 1 ? "" : "s"}.`;
    return describeList(result, errors);
  },
};

function describeList(result: Extract<ConsoleResult, { kind: "list" }>, errors: boolean): string {
  // The newest lines that fit, newest last.
  const lines: string[] = [];
  let chars = 0;
  for (let i = result.entries.length - 1; i >= 0; i--) {
    const line = describeEntry(result.entries[i]!);
    if (chars + line.length + 1 > MAX_LISTED_CHARS) break;
    lines.unshift(line);
    chars += line.length + 1;
  }
  const notes: string[] = [];
  const left = result.matched - lines.length;
  if (left > 0) {
    notes.push(
      `[${count(left)} older ${errors ? "errors" : "messages"} not shown: only the newest ${count(lines.length)} listed.` +
        `${errors ? "" : " Use --errors to see errors only"}]`,
    );
  }
  if (result.dropped > 0) {
    notes.push(`[${count(result.dropped)} older messages of this page were let go: at most the newest ${count(MAX_CONSOLE_PER_TAB)} are kept]`);
  }
  if (result.hidden > 0) {
    notes.push(`[${count(result.hidden)} messages from frames of other Sites not shown: they need those Sites' own Read consent]`);
  }
  if (lines.length === 0 && result.matched === 0) {
    lines.push(errors ? "no errors on this page" : "no console messages on this page yet");
  }
  return [...notes, ...lines].join("\n");
}

/** `[level] text (source)`, on one line. */
function describeEntry({ level, text, source }: ConsoleEntry): string {
  const oneLine = text.replace(/\r?\n/g, "\\n");
  return `[${level}] ${oneLine}${source ? ` (${source})` : ""}`;
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}
