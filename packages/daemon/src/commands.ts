/**
 * The command registry. Each command is described and implemented in one
 * place: its shape (for the parser), its help text, and what it does.
 * To add a command, write a `CommandSpec` and add it to `COMMANDS`.
 */
import {
  ACTION_LOAD_WAIT_MS,
  CONSENT_WAIT_MS,
  ErrorCodes,
  ExtensionMethods,
  MAX_CALL_MS,
  MAX_FIND_QUERY_CHARS,
  MAX_SELECT_OPTIONS,
  MAX_SCROLL_PIXELS,
  DEFAULT_WAIT_MS,
  MAX_WAIT_MS,
  MAX_TYPED_CHARS,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_FILES,
  KEY_NAMES_HELP,
  parseKey,
  RpcError,
  type ScrollResult,
  type ScreenshotResult,
  MAX_SCREENSHOT_SIDE,
  MIN_SCREENSHOT_SCALE,
  type WaitResult,
  type HistoryAction,
  type ListedTab,
  type RpcPeer,
  type FindResult,
  type AmbiguousTargetData,
  type ActionResult,
  type BlockedPopup,
  type DialogReport,
  type CountResult,
  type TabInfo,
  type SnapshotResult,
  type TabListResult,
  type TextPart,
  describeLink,
  REDACTED,
  MAX_LINK_URL_CHARS,
  type LinksResult,
  type MarkdownResult,
  type ValueResult,
  DEFAULT_DOWNLOAD_MS,
  DOWNLOAD_START_MS,
  isDownloadMs,
  MAX_DOWNLOAD_MS,
  type DownloadResult,
  MAX_EVAL_SCRIPT_CHARS,
  MAX_EVAL_WAIT_MS,
  MAX_EVAL_RESULT_CHARS,
  type EvalResult,
  type ConsentWaitParams,
  WAITS_FOR_CONSENT,
} from "@quickbrownfox/protocol";
import { howToConnect, RUN_DOCTOR } from "./advice.ts";
import { checkVersions, describeMismatch, missingMethod } from "./compatibility.ts";
import { ParseError, unknownCommand, type CommandShape, type FlagSpec, type ParsedCommand } from "./parse.ts";
import type { Session } from "./session.ts";
import { checkTarget, SEE_TARGETS, TARGETS_HELP, toTarget } from "./target.ts";
import { describeSize, readUploadFiles } from "./upload-files.ts";
import { ALLOW_FOLDER_HELP } from "./upload-policy.ts";
import { VERSION } from "./version.ts";
import { describePart, OFFSET_FLAG, offsetOf, type Part } from "./read-on.ts";
import { requests } from "./requests.ts";
import { consoleCommand } from "./console-messages.ts";

export interface EngineContext {
  /**
   * The connected, paired extension, or undefined when none is connected.
   * Throws, with what to tell the user, when it is connected but not paired, or was refused.
   */
  extension(): RpcPeer | undefined;
  /** The port the extension connects to, which messages name. */
  extensionPort: number;
  /** The Session making the call. */
  session: Session;
  /** When the call's steps stop waiting for the user's consent (ADR 0011). Unset: they never wait. */
  consentDeadline?: number;
}

export interface RunContext {
  engine: EngineContext;
  commands: Registry;
}

export interface CommandSpec extends CommandShape {
  /** One line for the `help` list. */
  summary: string;
  /** More detail for `help <command>`, if the usage line and flags aren't enough. */
  details?: string;
  /** Does the step. Returns its output, if any, maybe with more than text. Throws to fail the step. */
  run(context: RunContext, command: ParsedCommand): Promise<string | void | StepOutput>;
}

/** The most images one `browser` call sends: a step's image past these is left out, and its output says so. */
export const MAX_CALL_IMAGES = 5;

/** An image a step gives, base64-encoded, sent to the App after the text. */
export interface StepImage {
  data: string;
  mimeType: string;
}

/** A step's output when it is more than text: its text lines, with an image or a way to read on. */
export interface StepOutput {
  text?: string;
  image?: StepImage;
  /**
   * For a part of a longer read: how to read on if only the first `shown`
   * characters of `text` are shown, such as `` `get text --offset 20000` ``, or
   * undefined if they hold all there is.
   */
  readOn?(shown: number): string | undefined;
}

export type Registry = ReadonlyMap<string, CommandSpec>;

export function createRegistry(commands: readonly CommandSpec[]): Registry {
  const registry = new Map<string, CommandSpec>();
  for (const command of [...commands, help]) {
    if (registry.has(command.name)) throw new Error(`command ${command.name} registered twice`);
    registry.set(command.name, command);
  }
  return registry;
}

/** The usage line, such as `fill <target> <text> [--submit]`. */
export function usage(command: CommandShape): string {
  const args = (command.args ?? []).map((a) => {
    const name = `<${a.name}>${a.rest ? "..." : ""}`;
    return a.required ? name : `[${name}]`;
  });
  const flags = (command.flags ?? []).map((f) => `[${flagUsage(f)}]`);
  return [command.name, ...args, ...flags].join(" ");
}

/** A flag as written in usage, such as `--depth <n>`. */
function flagUsage(flag: FlagSpec): string {
  return `--${flag.name}${flag.value ? ` ${flag.value}` : ""}`;
}

/**
 * A parsed step as one command line, for its `✓` line. Secret arguments
 * (typed text) are left out, and a secret flag shows by its name alone, so
 * not even the text's length shows: `fill e5 "x" --submit` is `fill e5 --submit`.
 */
export function describeStep(command: ParsedCommand, spec: CommandShape): string {
  const words = [command.name];
  command.args.forEach((arg, index) => {
    if (!argSpecAt(spec, index)?.secret) words.push(quote(arg));
  });
  for (const [name, value] of Object.entries(command.flags)) {
    const flagSpec = spec.flags?.find((f) => f.name === name);
    words.push(value === true || flagSpec?.secret ? `--${name}` : `--${name} ${quote(value)}`);
  }
  return words.join(" ");
}

/** The spec of the `index`th argument. Words past the last argument belong to it: it is a rest argument. */
function argSpecAt(spec: CommandShape, index: number) {
  const argSpecs = spec.args ?? [];
  return argSpecs[Math.min(index, argSpecs.length - 1)];
}

/** The step's typed text: the values of its secret arguments and flags. */
export function secretsOf(command: ParsedCommand, spec: CommandShape): string[] {
  const secrets = command.args.filter((_, index) => argSpecAt(spec, index)?.secret);
  for (const [name, value] of Object.entries(command.flags)) {
    if (value !== true && spec.flags?.find((f) => f.name === name)?.secret) secrets.push(value);
  }
  return secrets;
}


function quote(word: string): string {
  if (word !== "" && !/[\s"'\\]/.test(word)) return word;
  // A locator reads back as one word as it is: see `tokenize`.
  if (/^getBy\w*\(.*\)$/s.test(word) && !/[\r\n]/.test(word)) return word;
  return `"${word.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/** What happens to dialogs in agent tabs: in the help of `dialog`, `goto` and every action. */
const DIALOGS_HELP =
  "A dialog the page opens in an agent tab (alert, confirm, prompt) never waits for a person: an alert is\n" +
  "accepted, and a confirm or prompt dismissed, unless `dialog accept` or `dialog dismiss` queued an answer\n" +
  'first. The step that set it off reports each one, such as `dialog: confirm "Delete it?" — dismissed`.';

const OVERVIEW = [
  "Send one command per line. Steps run in order, and the call stops at the first error.",
  `A call starts no new step after ${MAX_CALL_MS / 60_000} minutes: send long work in several calls.`,
  `On a Site the user has not allowed, a step waits up to ${CONSENT_WAIT_MS / 1000} s for their answer in the QuickBrownFox popup.`,
  'Quote arguments that contain spaces: "a b". Flags look like --name or -x.',
  "Run `help <command>` for a command's usage, and `help targets` for the ways to name an element.",
];

/** Help topics that are not commands. */
const TOPICS: Record<string, string> = { targets: TARGETS_HELP };

const help: CommandSpec = {
  name: "help",
  summary: "List the commands, or show how to use one.",
  args: [{ name: "command" }],
  check({ args: [name] }, lookup) {
    if (name !== undefined && !lookup(name) && !Object.hasOwn(TOPICS, name)) throw unknownCommand(name);
  },
  async run({ commands }, { args: [name] }) {
    if (name === undefined) {
      const width = Math.max(...[...commands.keys()].map((n) => n.length));
      const list = [...commands.values()].map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`);
      return [...OVERVIEW, "", "Commands:", ...list].join("\n");
    }
    if (Object.hasOwn(TOPICS, name) && !commands.has(name)) return TOPICS[name];
    const command = commands.get(name);
    if (!command) throw unknownCommand(name);
    const lines = [`Usage: ${usage(command)}`, "", command.summary];
    if (command.details) lines.push("", command.details);
    if (command.flags?.length) {
      lines.push("", "Flags:");
      for (const flag of command.flags) {
        const short = flag.short ? `-${flag.short}, ` : "";
        lines.push(`  ${short}${flagUsage(flag)}  ${flag.summary}`);
      }
    }
    return lines.join("\n");
  },
};

const status: CommandSpec = {
  name: "status",
  summary: "Check that the QuickBrownFox add-on is connected, and show its version and the Daemon's.",
  async run({ engine }) {
    const extension = engine.extension();
    if (!extension) throw notConnected(engine);
    try {
      const { extensionVersion, browserVersion, older } = await checkVersions(extension);
      const connected = `extension connected (QuickBrownFox ${extensionVersion}, browser ${browserVersion}), Daemon ${VERSION} on port ${engine.extensionPort}`;
      return older ? `${connected}\nSome commands won't work. ${describeMismatch(older, extensionVersion)}` : connected;
    } catch (error) {
      throw orNotConnected(engine, error);
    }
  },
};

const goto: CommandSpec = {
  name: "goto",
  summary: "Open a URL in this Session's agent tab and wait for it to load.",
  details:
    "The first goto opens a background tab in this Session's agent tab group; later ones reuse it.\n" +
    "A URL without a scheme gets https:// (http:// for localhost). about: pages, extension pages\n" +
    "and the add-ons store are refused, and so are Sites the user blocked: don't ask the user about those.\n\n" +
    DIALOGS_HELP,
  args: [{ name: "url", required: true }],
  async run({ engine }, { args: [url] }) {
    const page = await callTab<TabInfo>(engine, ExtensionMethods.navigate, {
      ...(engine.session.currentTab !== undefined ? { tabId: engine.session.currentTab } : {}),
      url: normalizeUrl(url!),
    });
    engine.session.currentTab = page.tabId;
    return describePage(page);
  },
};

const historyCommand = (action: HistoryAction, summary: string): CommandSpec => ({
  name: action,
  summary,
  async run({ engine }) {
    const page = await callTab<TabInfo>(engine, ExtensionMethods.history, { tabId: engine.session.requireTab(), action });
    return describePage(page);
  },
});

const GET_WHAT = ["url", "title", "text", "markdown", "links", "value", "count"] as const;
/** What `--offset` counts, for each kind of `get` that takes it. */
const GET_OFFSET_UNITS: Readonly<Partial<Record<(typeof GET_WHAT)[number], string>>> = {
  text: "characters",
  markdown: "characters",
  links: "links",
  value: "characters or chosen options",
};

/** The `--offset` of a `get`, if it has one. Throws a `ParseError` if it can't be. */
function getOffset(command: ParsedCommand): number | undefined {
  const what = command.args[0] as (typeof GET_WHAT)[number];
  return offsetOf(command, `get ${what}`, GET_OFFSET_UNITS[what]);
}

const get: CommandSpec = {
  name: "get",
  summary: "Read the current tab's url or title, the text, Markdown or links of the page or one element, a field's value, or count elements.",
  details:
    "get url             the current tab's URL\n" +
    "get title           the current tab's title\n" +
    "get text            the page's visible text\n" +
    "get text <target>   that element's visible text\n" +
    "get markdown        the page's main part as Markdown: headings, lists, links, tables, quotes, code, and\n" +
    "                    images as ![their alternative text]. The main part is the page's one <main>, or\n" +
    "                    else its one <article>. If it marks none, or several, the whole page is read. The\n" +
    "                    first line says which. `get text` always reads the whole page.\n" +
    "                    Not shown: bold and italics, form fields, audio and video, images without a text,\n" +
    "                    and the links, images and buttons in a code block. A link that get links leaves\n" +
    "                    out is its text alone, and secrets in URLs are hidden as they are there. A frame\n" +
    "                    is the line [iframe \"name\"].\n" +
    "                    A \\ before a sign means that the sign is the page's own text. Outside of code, a\n" +
    "                    line in [ ] without a \\ is a note of this tool, never the page's.\n" +
    "get markdown <target>  that element as Markdown\n" +
    "get links           the links the page shows, one line each, in page order: `text — URL`, or the URL\n" +
    "                    alone for a link with no name. Open one with `goto <URL>`.\n" +
    "                    The same link twice in a row is one line. Links that only run a script, jump\n" +
    "                    within the page, aren't http(s), or have a broken or very long URL are left out:\n" +
    "                    the last line counts them.\n" +
    "                    A sign-in token or code, or a signed URL's signature, shows as [redacted]. goto\n" +
    "                    can't open such a URL: `click` the link itself instead, in an agent tab.\n" +
    "get links <target>  the links in that element, or that link itself\n" +
    "get value <target>  a form field's current value: a textbox's or textarea's text, a select's chosen\n" +
    "                    options, checked or unchecked for a checkbox or radio. A password, card number,\n" +
    "                    card security code or one-time code is never read.\n" +
    "get count <target>  how many elements the target matches, 0 included. The one place where a target\n" +
    "                    may match several elements.\n" +
    "Text, Markdown, links and values are cut at 20,000 characters, links always between two. The note\n" +
    "under a cut gives the command for the next part, such as `get text --offset 20000`: run it as it is,\n" +
    "one part per call. --offset counts characters, or links for get links, or chosen options for a select.\n" +
    "A part of Markdown that starts inside a code block or a table says so, and repeats the line that opens\n" +
    "the block, or the table's header. One that starts inside a list just goes on, at the item's indent.\n" +
    "The page can change between two reads: what moved may then be missing, or show twice.\n" +
    "Text, Markdown and links are the page's own: to read a frame's, name a target in that frame.\n" +
    "All but url and title need the user's Read consent for the page's Site. Without it the step waits a\n" +
    "while for the user to allow it. If they don't, it fails and says what to ask them.\n\n" +
    SEE_TARGETS,
  args: [{ name: "what", required: true }, { name: "target" }],
  flags: [OFFSET_FLAG],
  check(command) {
    const [what, target] = command.args;
    if (!(GET_WHAT as readonly string[]).includes(what!)) {
      throw new ParseError(`get: unknown value "${what}", expected one of: ${GET_WHAT.join(", ")}. Run \`help get\` for usage.`);
    }
    if ((what === "url" || what === "title") && target !== undefined) {
      throw new ParseError(`get ${what}: takes no target. Run \`help get\` for usage.`);
    }
    if ((what === "value" || what === "count") && target === undefined) {
      throw new ParseError(`get ${what}: missing <target>. Run \`help get\` for usage.`);
    }
    getOffset(command);
    if (target !== undefined) checkTarget("get", target);
  },
  async run({ engine }, command) {
    const [what, target] = command.args;
    const tabId = engine.session.requireTab();
    const targetParams = target === undefined ? {} : { target: toTarget(engine.session, tabId, target) };
    const offset = getOffset(command);
    const partParams = { tabId, ...targetParams, ...(offset === undefined ? {} : { offset }) };
    if (what === "text") {
      return describePart(command, get, textPart(await callTab<TextPart>(engine, ExtensionMethods.text, partParams), "text"));
    }
    if (what === "markdown") {
      return describePart(command, get, markdownPart(await callTab<MarkdownResult>(engine, ExtensionMethods.markdown, partParams)));
    }
    if (what === "links") {
      return describePart(command, get, linksPart(await callTab<LinksResult>(engine, ExtensionMethods.links, partParams)));
    }
    if (what === "value") {
      const value = await callTab<ValueResult>(engine, ExtensionMethods.value, partParams);
      if (value.kind === "checked") return value.checked ? "checked" : "unchecked";
      if (value.kind === "options") {
        return describePart(command, get, {
          offset: value.offset,
          content: value.selected,
          left: value.cut,
          empty: "(nothing selected)",
          cutNote: `${counted(value.cut, "more chosen option")} not shown`,
          describeWhole: (total) => `${counted(total, "option")} ${total === 1 ? "is" : "are"} chosen`,
        });
      }
      return describePart(command, get, { ...textPart(value, "value"), empty: "(empty)" });
    }
    if (what === "count") {
      const { count } = await callTab<CountResult>(engine, ExtensionMethods.count, { tabId, ...targetParams });
      return String(count);
    }
    const page = await callTab<TabInfo>(engine, ExtensionMethods.tabInfo, { tabId, what });
    return what === "url" ? page.url : page.title;
  },
};

/** A page's or an element's text, or a field's, as a part. */
function textPart({ text, cut, offset }: TextPart, what: string): Part {
  return {
    offset,
    content: text,
    left: cut,
    cutNote: `${what} cut at ${text.length.toLocaleString("en-US")} characters: ${cut.toLocaleString("en-US")} more not shown`,
    describeWhole: (total) => `the ${what} is ${counted(total, "character")} long`,
  };
}

/** The Markdown, with lines above it that say what was read, and which code block or table the part starts inside of. */
function markdownPart(result: MarkdownResult): Part {
  const head: string[] = [];
  if (result.offset === 0 && result.read === "main") {
    head.push("[only the page's main part was read: `get text` reads the whole page]");
  } else if (result.offset === 0 && result.read === "page") {
    const marks = result.mainParts ? counted(result.mainParts, "main part") : "no main part that has content";
    head.push(`[this page marks ${marks}: the whole page was read]`);
  }
  if (result.inside !== undefined) {
    const { kind, opening } = result.inside;
    const [what, line] = kind === "code" ? ["a code block", "opening line"] : ["a table", "header"];
    head.push(`[this part starts inside ${what}${opening === undefined ? "" : `: its ${line} is repeated here`}]`);
    if (opening !== undefined) head.push(opening);
  }
  return { ...textPart(result, "markdown"), head, empty: "(no content)" };
}

/** The links, one per line, with a note each on those past the cap, those with a secret, and those left out. */
function linksPart({ links, total, leftOut, offset }: LinksResult): Part {
  const lines = links.map(describeLink);
  const left = total - (offset ?? 0) - links.length;
  const notes: string[] = [];
  const secret = links.filter((link) => link.url.includes(REDACTED)).length;
  if (secret > 0) {
    notes.push(`[${counted(secret, "link")} with a secret in the URL, shown as ${REDACTED}: goto can't open such a URL, but \`click\` can open the link, in an agent tab]`);
  }
  if (leftOut > 0) {
    notes.push(`[${counted(leftOut, "link")} left out: a script, a jump within the page, not http(s), or a URL that is broken or over ${MAX_LINK_URL_CHARS.toLocaleString("en-US")} characters]`);
  }
  return {
    offset,
    content: lines,
    left,
    empty: "(no links)",
    cutNote: `links cut at ${lines.join("\n").length.toLocaleString("en-US")} characters: ${counted(left, "more link")} not shown`,
    describeWhole: (count) => `there ${count === 1 ? "is" : "are"} ${counted(count, "link")}`,
    notes,
  };
}

/** Such as `1 link` or `1,200 links`. */
function counted(count: number, noun: string): string {
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

const snapshot: CommandSpec = {
  name: "snapshot",
  summary: "Show the page's structure as an outline, with a Ref (such as e12) on each element you can act on.",
  details:
    'Each line is `- role "name" [state] [ref=eN]: value`, indented under its parent. An element\n' +
    "keeps its Ref across snapshots until the tab goes to another page. Needs the user's Read consent\n" +
    "for the page's Site. The outline is cut at 20,000 characters: use -i or --depth to see less.\n" +
    "An iframe is a line, `- iframe \"name\"`, with the frame's own outline under it; its Refs start\n" +
    "with the frame, such as f1e3. A frame not loaded yet is its line alone. A frame from another Site\n" +
    "needs that Site's own Read consent: without it, its line ends `[no consent for site]` and the user\n" +
    "is asked; a frame from a Blocked site ends `[blocked: site]`. Neither stops the snapshot.\n" +
    "Shadow roots, open and closed, show where the page renders them, with Refs like any other.\n\n" +
    "snapshot <target>   only that element's part of the page: its own line first, then what it holds.\n" +
    "                    --depth counts from it, so --depth 1 is its line alone. With -i its own line\n" +
    "                    stays, interactive or not. Its Refs are the page's own, the same as a full\n" +
    "                    snapshot's. The target fails as in any command: a gone or unknown Ref, no\n" +
    "                    match, or several matches. Example: snapshot getByRole('form')\n\n" +
    SEE_TARGETS,
  args: [{ name: "target" }],
  flags: [
    { name: "interactive", short: "i", summary: "only interactive elements and their labelled ancestors" },
    { name: "depth", value: "<n>", summary: "show at most n levels of nesting" },
  ],
  check({ args: [target], flags: { depth } }) {
    if (target !== undefined) checkTarget("snapshot", target);
    if (depth !== undefined && !(typeof depth === "string" && /^[1-9]\d*$/.test(depth))) {
      throw new ParseError(`snapshot: --depth takes a whole number of levels, 1 or more. Run \`help snapshot\` for usage.`);
    }
  },
  async run({ engine }, { args: [target], flags }) {
    const interactive = flags.interactive === true;
    const tabId = engine.session.requireTab();
    const { text, cut, document, frames } = await callTab<SnapshotResult>(engine, ExtensionMethods.snapshot, {
      tabId,
      interactive,
      ...(typeof flags.depth === "string" ? { depth: Number(flags.depth) } : {}),
      ...(target === undefined ? {} : { target: toTarget(engine.session, tabId, target) }),
    });
    if (target === undefined) {
      engine.session.tookSnapshot(tabId, document, frames);
      if (text === "") return interactive ? "(nothing interactive on the page)" : "(the page is empty)";
    } else {
      // A scoped Snapshot shows part of the page: the Refs the Session has from the rest stay good.
      engine.session.gotRefs(tabId, document, frames);
      // The target's own line always shows, unless it is hidden.
      if (text === "") return `(${target} is hidden)`;
    }
    if (cut === 0) return text;
    return (
      `${text}\n[snapshot cut at ${text.length.toLocaleString("en-US")} characters: ` +
      `${cut.toLocaleString("en-US")} more not shown. Use -i or --depth to see less]`
    );
  },
};

const find: CommandSpec = {
  name: "find",
  summary: "Find the visible elements whose name or text contains some text, with their Refs, without a full snapshot.",
  details:
    'find "sign in"  each visible element whose accessible name or text contains "sign in", ignoring case\n' +
    "                and runs of white space, as its snapshot line with a Ref, in page order.\n" +
    "Only the innermost element holding the text is shown: a heading, not the section around it. Text\n" +
    "loose in a container shows as a generic element. Long text is cut short. The Refs are the page's\n" +
    "own: the same ones snapshot gives, good in any later step such as `get text e12`. No match prints\n" +
    "\"nothing found\" and the call goes on. At most 100 matches are shown: the rest are counted. Needs\n" +
    "the user's Read consent for the page's Site. Frames are searched too, each only with its own\n" +
    "Site's Read consent. Shadow roots, open and closed, are searched too.",
  args: [{ name: "text", required: true, rest: true }],
  check({ args }) {
    const query = args.join(" ");
    if (query.trim() === "") throw new ParseError("find: give some text to look for. Run `help find` for usage.");
    if (query.length > MAX_FIND_QUERY_CHARS) {
      throw new ParseError(
        `find: the text is longer than ${MAX_FIND_QUERY_CHARS.toLocaleString("en-US")} characters. Run \`help find\` for usage.`,
      );
    }
  },
  async run({ engine }, { args }) {
    const tabId = engine.session.requireTab();
    const { lines, total, document, frames } = await callTab<FindResult>(engine, ExtensionMethods.find, { tabId, query: args.join(" ") });
    // find hands out Refs, as a Snapshot does: later targets name these documents. They join
    // the frames the Session already knows in the same top document.
    engine.session.gotRefs(tabId, document, frames ?? {});
    if (total === 0) return "nothing found";
    const left = total - lines.length;
    if (left === 0) return lines.join("\n");
    return [
      ...lines,
      `[${total.toLocaleString("en-US")} matches: ${left.toLocaleString("en-US")} more not shown. Find a longer text to see fewer]`,
    ].join("\n");
  },
};

/** What every action's help says about what happens after it. */
const AFTER_ACTION_HELP =
  `If the action starts a navigation, the step waits up to ${ACTION_LOAD_WAIT_MS / 1000} s for the new page to load, so the next\n` +
  "step sees it, and says `navigated to <url>`. If the page has not loaded by then it adds \"page still\n" +
  "loading\": take a snapshot in a moment. Refs from the old page are gone after a navigation. A tab\n" +
  "the page opens (a link with a target, window.open, a sign-in popup) joins this Session's agent tab\n" +
  "group. One opened at once shows as `opened tab <id>`; `tab select <id>` makes it the current tab.\n" +
  "One opened later shows in `tab list`. A page that moves on only after a delay, such as a sign-in form\n" +
  "that checks the details first, may do so after the step ends, more so as Firefox slows timers in\n" +
  'background tabs: then the step says nothing of it, so use `wait --text "..."` or `wait <target>` for\n' +
  "the page you expect.\n\n" +
  "Firefox blocks the windows a synthetic action asks for, so QuickBrownFox opens a tab itself for a link,\n" +
  "a GET form or a window.open with noopener: one for each action, and its page has no window.opener. Any\n" +
  "other window stays closed, and the step says `popup blocked`, or the next action's step if the page\n" +
  "asked for it later. Sign-in popups need window.opener: ask the user to allow pop-ups for the site in\n" +
  "Firefox, then run the step again and look in `tab list`. To only see the page, goto its URL.\n\n" +
  DIALOGS_HELP;

/** For the actions that don't check what covers their element: a modal dialog still stops them. */
const UNDER_MODAL =
  "Even so, an element under an open modal dialog, which makes the rest of the page inert, fails with COVERED.";

/** What every pointer action checks before it acts, and how long it waits: in each one's help. */
const ACTION_CHECKS =
  "Before it acts, it scrolls the element into the middle of the view and checks that a user could do the\n" +
  "same: the element is attached, visible, enabled and not covered, so that what is at its centre is the\n" +
  "element itself. While one of these fails, or a locator matches nothing yet, it tries again for up to\n" +
  "3 s, then fails with NOT_VISIBLE, DISABLED, COVERED or NO_MATCH. A COVERED error names what covers the\n" +
  'element, such as `covered by div "Cookie banner"`: close that first, then try again.';

/** How a step that acts fails once the user has turned Interaction off, or made the Site read-only: in the help of every command that acts. */
const ACTING_RULED_OUT_HELP =
  "While the user has interaction turned off in the popup, the step fails at once with INTERACTION_OFF, on\n" +
  "every Site. On a Site they made read-only, and in a frame that shows one, it fails at once with READ_ONLY.\n" +
  "Either way, don't retry until they say so.";

/** Where an action may act, and what it needs from the user: in each one's help. */
const ACTION_RULES =
  "Works only in this Session's own agent tabs (the ones goto opened): a tab the user opened can be read\n" +
  "but never acted on. Needs the user's Interact consent for the page's Site, which Read consent and\n" +
  "Read any site do not give. Without it the step waits a while for the user to allow it in the\n" +
  "QuickBrownFox popup, for this session or always. If they don't, it fails and says what to ask them.\n" +
  "An element in a frame from another Site needs that Site's own Interact consent. The target must\n" +
  "name exactly one element, and may be in a frame or a shadow root. The events are synthetic: a page\n" +
  "that insists on trusted input may ignore them.\n" +
  ACTING_RULED_OUT_HELP;

/** A command that does a pointer action on one element: `click`, `dblclick` or `hover`. */
const pointerAction = (name: "click" | "dblclick" | "hover", method: string, summary: string, what: string): CommandSpec => ({
  name,
  summary,
  details: `${what}\n\n${ACTION_CHECKS}\n\n${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
  args: [{ name: "target", required: true }],
  check({ args: [target] }) {
    checkTarget(name, target!);
  },
  async run({ engine }, { args: [target] }) {
    const tabId = engine.session.requireTab();
    const result = await callTab<ActionResult>(engine, method, { tabId, target: toTarget(engine.session, tabId, target!) });
    return describeSideEffects(result);
  },
});

const click = pointerAction(
  "click",
  ExtensionMethods.click,
  "Click an element: scroll it into view, check a user could click it, then press and release the mouse on it.",
  "click e12   clicks the element's centre with the events a mouse makes: pointer and mouse over and\n" +
    "            move, down, focus, up, then click. A checkbox or radio that is hidden or covered, as a\n" +
    "            custom-styled one is, is clicked through its label instead.",
);

const dblclick = pointerAction(
  "dblclick",
  ExtensionMethods.dblclick,
  "Double-click an element, with the same checks as click.",
  "dblclick e12   double-clicks the element's centre: the pointer moves onto it, then two presses and\n" +
    "               releases, each with its click, then dblclick.",
);

const hover = pointerAction(
  "hover",
  ExtensionMethods.hover,
  "Move the pointer onto an element, as to open a hover menu, with the same checks as click.",
  "hover e12   moves the pointer onto the element's centre: out of and leaving the element it was on,\n" +
    "            then over, entering and moving on this one. Menus that open on these events open; a menu\n" +
    "            styled with CSS :hover alone does not, since synthetic events don't set :hover. The\n" +
    "            element need not be enabled.",
);

const drag: CommandSpec = {
  name: "drag",
  summary: "Drag one element onto another, for drag-and-drop UIs such as boards and sortable lists.",
  details:
    "drag e3 e9   presses the mouse on e3, moves it onto e9 and lets go there, as a user's drag would.\n" +
    "             If e3 or an element around it is draggable (HTML drag and drop), the page gets\n" +
    "             dragstart, drag, dragenter and dragover on e9, drop if it accepts the drop, then dragend,\n" +
    "             all sharing one DataTransfer. Otherwise the pointer and mouse move in steps from e3 to\n" +
    "             e9 and are released there, for lists sorted with pointer events. Both ends must be in\n" +
    "             the same frame.\n\n" +
    "Both ends get the checks a click makes, and the drop target is scrolled into view while the button\n" +
    "is held. While either is hidden, disabled or covered, it tries again for up to 3 s, then fails with\n" +
    "NOT_VISIBLE, DISABLED or COVERED, naming the end at fault.\n\n" +
    "The events are synthetic: UIs that need trusted input, or that read the pointer's position some\n" +
    "other way, won't respond. Check the page afterwards with `snapshot`.\n\n" +
    `${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
  args: [
    { name: "source", required: true },
    { name: "target", required: true },
  ],
  check({ args: [source, target] }) {
    checkTarget("drag", source!);
    checkTarget("drag", target!);
  },
  async run({ engine }, { args: [source, target] }) {
    const tabId = engine.session.requireTab();
    const params = { tabId, target: toTarget(engine.session, tabId, source!), to: toTarget(engine.session, tabId, target!) };
    return describeSideEffects(await callTab<ActionResult>(engine, ExtensionMethods.drag, params));
  },
};

/** The lines an action's step adds for what it set off: a navigation, and tabs the page opened. */
function describeSideEffects({ navigation, opened, blockedPopups, dialogs }: ActionResult): string {
  const lines: string[] = [];
  switch (navigation?.state) {
    case "loaded":
      lines.push(`navigated to ${navigation.url}`);
      break;
    case "loading":
      lines.push(`navigated to ${navigation.url}: page still loading. Take a snapshot in a moment to see it.`);
      break;
    case "failed":
      lines.push(`navigated to ${navigation.url}, but the page failed to load (${navigation.error}).`);
      break;
    case "hidden":
      lines.push(navigation.site === undefined ? "navigated to a page QuickBrownFox never reads." : `navigated to a page on ${navigation.site}, which QuickBrownFox may not show.`);
      break;
  }
  for (const tab of opened) lines.push(`opened ${describeTab(tab)}`);
  lines.push(...describeBlockedPopups(blockedPopups));
  lines.push(...describeDialogs(dialogs));
  return lines.join("\n");
}

/** What the user does so that a page's own windows open: only they can, in Firefox itself. */
const ALLOW_POPUPS =
  "If the task needs that window, as a sign-in popup is, ask the user to allow pop-ups for this site in Firefox: in this tab, " +
  "they press Preferences (Options on Windows) in the bar that says Firefox prevented a pop-up, and choose to allow them. " +
  "Then run the step again. If it reports no new tab, look in `tab list`: Firefox may have opened the window as the user allowed it.";

/** One line per new tab or window the page asked for and did not get, and, once, what can be done about it. */
function describeBlockedPopups(popups: BlockedPopup[] | undefined): string[] {
  const lines = (popups ?? []).map(({ url, refused, late }) => {
    const when = late ? " after the last action" : "";
    if (refused !== undefined) return `popup not opened${when}: ${refused}`;
    return `popup blocked${when}: the page asked for a new window${url === undefined ? "" : ` for ${url}`}, and Firefox's popup blocker stopped it.`;
  });
  if (popups?.some((p) => p.refused === undefined)) lines.push(ALLOW_POPUPS);
  return lines;
}

/** One line per dialog the page opened, with its message if the agent may read it; never a prompt's answer. */
function describeDialogs(dialogs: DialogReport[] | undefined): string[] {
  return (dialogs ?? []).map(({ kind, message, site, answer, queued }) => {
    const what =
      message !== undefined
        ? `${kind} ${JSON.stringify(message)}`
        : `${kind}${site === undefined ? "" : ` on ${site}`}, whose text QuickBrownFox may not show`;
    const how =
      queued ? `${answer}, as queued`
      : kind !== "alert" && answer === "dismissed" ? `${answer}, by default. Queue \`dialog accept\` before the step to accept it.`
      : answer;
    return `dialog: ${what} — ${how}`;
  });
}

const DIALOG_ANSWERS = ["accept", "dismiss"] as const;

const dialog: CommandSpec = {
  name: "dialog",
  summary: "Queue the answer for the next dialog (alert, confirm, prompt) in the current tab.",
  details:
    "dialog accept         the next dialog is accepted: a confirm returns true, a prompt its default text.\n" +
    'dialog accept "text"  the same, and a prompt returns this text.\n' +
    "dialog dismiss        the next dialog is dismissed: a confirm returns false, a prompt null.\n" +
    "Queue the answer before the step that opens the dialog. It is used for one dialog only, the next one in\n" +
    "the tab, in a page loaded later too; a later `dialog` replaces it. An answer is never given to a frame\n" +
    "from a Site without the user's Interact consent, nor to one inside it: their dialogs get the defaults.\n\n" +
    "The text is never echoed: not in the step's line, which shows `✓ dialog accept`, not in any error, and\n" +
    "not in the user's audit log, nor in the reports of the dialogs it answers.\n\n" +
    `${DIALOGS_HELP}\n\n` +
    "Works only in this Session's own agent tabs, under the user's Interact consent for the page's Site.\n" +
    "In the user's own tabs, dialogs show as usual, for the user to answer. A dialog that opens as a page\n" +
    "starts loading may show as usual too: a confirm or prompt then waits for a person.\n" +
    `${ACTING_RULED_OUT_HELP} Turning interaction off, making the\nSite read-only, blocking it or revoking consent there also takes back an answer queued before.`,
  args: [{ name: "answer", required: true }, { name: "text", secret: true }],
  check({ args: [answer, text] }) {
    if (!(DIALOG_ANSWERS as readonly string[]).includes(answer!)) {
      throw new ParseError(`dialog: unknown answer "${answer}", expected accept or dismiss. Run \`help dialog\` for usage.`);
    }
    if (answer === "dismiss" && text !== undefined) throw new ParseError("dialog dismiss: takes no text. Run `help dialog` for usage.");
    if (text !== undefined) checkTyped("dialog", text);
  },
  async run({ engine }, { args: [answer, text] }) {
    const tabId = engine.session.requireTab();
    const accept = answer === "accept";
    await callTab(engine, ExtensionMethods.dialog, { tabId, accept, ...(text !== undefined ? { text } : {}) });
    const how = !accept ? "dismissed" : text === undefined ? "accepted" : "accepted, a prompt with the given text";
    return `the next dialog in tab ${tabId} will be ${how}.`;
  },
};

const evaluate: CommandSpec = {
  name: "eval",
  summary: "Run a script in the current tab's page and show its result as JSON. Off until the user turns it on.",
  details:
    'eval "document.title"                      the value of an expression.\n' +
    'eval "const n = items.length; n * 2"       statements: the value of the last one.\n' +
    "eval \"fetch('/api/me').then(r => r.json())\"  a promise: its value once it settles.\n" +
    "The script runs in the page's own context, in its top frame: it sees the page's own variables and can\n" +
    "do anything the page's own scripts can. Write it on one line, quoted; to use await, wrap it in\n" +
    "`(async () => { ... })()`. The result shows as JSON. A value JSON can't hold, such as undefined, a\n" +
    "function, an element or an object that refers to itself, is described instead. A promise is waited for,\n" +
    `up to ${MAX_EVAL_WAIT_MS / 1000} s. An error the script throws, or a promise that rejects, fails the step with that error.\n` +
    `A result longer than ${MAX_EVAL_RESULT_CHARS.toLocaleString("en-US")} characters is cut. ` +
    `A script is at most ${MAX_EVAL_SCRIPT_CHARS.toLocaleString("en-US")} characters.\n` +
    "A page whose Content Security Policy forbids eval refuses it: use the other commands there.\n\n" +
    "eval is off until the user turns it on in the QuickBrownFox popup, and fails with EVAL_OFF until then:\n" +
    "ask the user, and use the other commands meanwhile. Prefer them anyway: they wait for elements and\n" +
    "check what they act on. Even when eval is on, it works only in this Session's own agent tabs, under\n" +
    "the user's Interact consent for the page's Site. Stop fails the step at once, but a script already\n" +
    "running in the page goes on. The user's audit log records a short hash of the script, never the\n" +
    `script itself, nor the text of an error it threw.\n${ACTING_RULED_OUT_HELP}`,
  args: [{ name: "script", required: true }],
  check({ args: [script] }) {
    if (script!.trim() === "") throw new ParseError("eval: the script is empty. Run `help eval` for usage.");
    if (script!.length > MAX_EVAL_SCRIPT_CHARS) {
      throw new ParseError(`eval: the script is longer than ${MAX_EVAL_SCRIPT_CHARS.toLocaleString("en-US")} characters. Run \`help eval\` for usage.`);
    }
  },
  async run({ engine }, { args: [script] }) {
    const tabId = engine.session.requireTab();
    const result = await callTab<EvalResult>(engine, ExtensionMethods.evaluate, { tabId, script });
    const shown = "json" in result ? result.json : result.described;
    const text = "json" in result ? shown : `[not JSON: ${shown}]`;
    if (result.cutFrom === undefined) return text;
    return `${text}\n[result cut at ${shown.length.toLocaleString("en-US")} of ${result.cutFrom.toLocaleString("en-US")} characters]`;
  },
};

const select: CommandSpec = {
  name: "select",
  summary: "Choose options in a <select>, by value or label.",
  details:
    'select e5 "Blue"            chooses the option whose value is Blue or, failing that, whose label is Blue,\n' +
    "                            then fires input and change, as a user's choice does.\n" +
    'select e6 "Cheese" "Ham"    a multi-select: chooses exactly these options, and unchooses the rest.\n' +
    "Several options fail on a single select. An option that doesn't exist, or is disabled, fails, and\n" +
    "the error lists the options. Works on a native <select> only: for a custom dropdown, click it open,\n" +
    "then click the option. `get value` shows what is chosen.\n\n" +
    "It checks the select is visible and enabled, waiting up to 3 s, but not that it is uncovered: a\n" +
    "styled select often hides behind its own drawing.\n" +
    `${UNDER_MODAL}\n\n` +
    `${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
  args: [
    { name: "target", required: true },
    { name: "option", required: true, rest: true },
  ],
  check({ args: [target, ...options] }) {
    checkTarget("select", target!);
    if (options.length > MAX_SELECT_OPTIONS) {
      throw new ParseError(`select: at most ${MAX_SELECT_OPTIONS} options at once. Run \`help select\` for usage.`);
    }
  },
  async run({ engine }, { args: [target, ...options] }) {
    const tabId = engine.session.requireTab();
    return describeSideEffects(await callTab<ActionResult>(engine, ExtensionMethods.select, { tabId, target: toTarget(engine.session, tabId, target!), options }));
  },
};

/** `check` or `uncheck`: brings a checkbox, radio or switch to a state. */
const setChecked = (checked: boolean): CommandSpec => {
  const name = checked ? "check" : "uncheck";
  return {
    name,
    summary: checked
      ? "Check a checkbox, radio or switch, unless it is checked already."
      : "Uncheck a checkbox or switch, unless it is unchecked already.",
    details:
      `${name} e7   if the element is ${checked ? "unchecked" : "checked"}, clicks it, as click does, and checks that it is then ` +
      `${checked ? "checked" : "unchecked"}.\n` +
      `         If it is ${checked ? "checked" : "unchecked"} already, it does nothing and succeeds.\n` +
      "Works on a native checkbox or radio, and on an element with role checkbox, switch or radio. A\n" +
      "custom-styled checkbox whose input is hidden is clicked through its label." +
      (checked ? "" : " A radio can't be\nunchecked: check another option in its group.") +
      " `get value` shows the state.\n\n" +
      `${ACTION_CHECKS}\n\n${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
    args: [{ name: "target", required: true }],
    check({ args: [target] }) {
      checkTarget(name, target!);
    },
    async run({ engine }, { args: [target] }) {
      const tabId = engine.session.requireTab();
      return describeSideEffects(await callTab<ActionResult>(engine, ExtensionMethods.check, { tabId, target: toTarget(engine.session, tabId, target!), checked }));
    },
  };
};

/** What `help scroll` and `help wait` say about background tabs. */
const BACKGROUND_TABS_HELP =
  "Agent tabs are background tabs, and Firefox slows down timers, animation frames and the\n" +
  "IntersectionObserver in background tabs. Content a page loads as you scroll may take a second or more\n" +
  'to show there: after `scroll down`, use `wait --text "..."` or `wait <target>` for it, rather than a\n' +
  "snapshot at once.";

const DIRECTIONS = ["down", "up"] as const;
const isDirection = (word: string | undefined): word is (typeof DIRECTIONS)[number] => (DIRECTIONS as readonly string[]).includes(word ?? "");

/** A scroll's arguments, read from its words: a target, a direction, pixels, or some of them, and any word too many. */
function scrollArgs([first, second, third]: string[]): { target?: string; direction?: "up" | "down"; pixels?: string; extra?: string } {
  if (isDirection(first)) return { direction: first, pixels: second, extra: third };
  if (isDirection(second)) return { target: first, direction: second, pixels: third };
  return { target: first, pixels: second, extra: third };
}

const scroll: CommandSpec = {
  name: "scroll",
  summary: "Scroll the page or inside an element up or down, or scroll an element into view, as to load lazy content.",
  details:
    "scroll down              scroll the page down by a page: most of the view's height, so a few lines you\n" +
    "                         saw stay in view. scroll up goes back up.\n" +
    "scroll down 500          scroll the page down by 500 pixels.\n" +
    "scroll e12               scroll the element into the middle of the view.\n" +
    "scroll e12 down [500]    scroll inside the element, such as a list in its own scrolling box, by a page of\n" +
    "                         its height or by 500 pixels. An element that doesn't scroll itself scrolls the\n" +
    "                         nearest box around it that does.\n" +
    "Scrolling is at once, as a mouse wheel's, and the step says how far it moved and how far down it is,\n" +
    "such as `moved down 720 px: at 1,440 of 3,600 px`, or that it is already at the bottom. A page that\n" +
    "doesn't scroll itself, such as an app with its own scrolling panel, scrolls the box in the middle of\n" +
    "the view. Click, fill and the other actions scroll their element into view by themselves.\n\n" +
    BACKGROUND_TABS_HELP +
    "\n\nScrolling acts on the page: it works only in this Session's own agent tabs, and needs the user's\n" +
    "Interact consent for the page's Site, which Read consent and Read any site do not give. Without it\n" +
    "the step waits a while for the user to allow it. If they don't, it fails and says what to ask them.\n" +
    "A target must name exactly one element, and waits up to 3 s for it to show.\n" +
    `${ACTING_RULED_OUT_HELP}\n\n` +
    SEE_TARGETS,
  args: [{ name: "down|up|target", required: true }, { name: "down|up|pixels" }, { name: "pixels" }],
  check({ args }) {
    const { target, direction, pixels, extra } = scrollArgs(args);
    if (extra !== undefined) throw new ParseError(`scroll: too many arguments. Run \`help scroll\` for usage.`);
    if (target !== undefined) checkTarget("scroll", target);
    if (pixels !== undefined && direction === undefined) {
      throw new ParseError(`scroll: give a direction, down or up, before the pixels. Run \`help scroll\` for usage.`);
    }
    if (pixels !== undefined && !(/^[1-9]\d*$/.test(pixels) && Number(pixels) <= MAX_SCROLL_PIXELS)) {
      throw new ParseError(
        `scroll: "${pixels}" is not a number of pixels from 1 to ${MAX_SCROLL_PIXELS.toLocaleString("en-US")}. Run \`help scroll\` for usage.`,
      );
    }
  },
  async run({ engine }, { args }) {
    const { target, direction, pixels } = scrollArgs(args);
    const tabId = engine.session.requireTab();
    const result = await callTab<ScrollResult>(engine, ExtensionMethods.scroll, {
      tabId,
      ...(target !== undefined ? { target: toTarget(engine.session, tabId, target) } : {}),
      ...(direction !== undefined ? { direction } : {}),
      ...(pixels !== undefined ? { pixels: Number(pixels) } : {}),
    });
    return describeScroll(result, direction);
  },
};

/** Where a scroll left the page or element, for its step's output. */
function describeScroll(result: ScrollResult, direction: "up" | "down" | undefined): string {
  if (result.kind === "into-view") return "";
  const px = (n: number) => `${n.toLocaleString("en-US")} px`;
  if (result.max === 0) return "nothing to scroll: it all fits in view.";
  const end = result.top >= result.max ? "the bottom" : result.top === 0 ? "the top" : undefined;
  if (result.moved === 0) {
    const up = direction === "up";
    if (up ? result.top === 0 : result.top >= result.max) return `already at the ${up ? "top" : "bottom"}: ${px(result.max)} in all.`;
    return `didn't move: the page held it at ${result.top.toLocaleString("en-US")} of ${px(result.max)}.`;
  }
  return `moved ${direction ?? "down"} ${px(result.moved)}: at ${result.top.toLocaleString("en-US")} of ${px(result.max)}${end ? `, ${end}` : ""}.`;
}

const wait: CommandSpec = {
  name: "wait",
  summary: "Wait a time, or until some text or an element shows on the page.",
  details:
    "wait 500                 wait 500 milliseconds.\n" +
    'wait --text "Saved"      wait until the page\'s visible text contains "Saved", ignoring case and runs\n' +
    "                         of white space, as find does.\n" +
    "wait e12                 wait until the element shows: a locator such as getByRole('dialog') waits\n" +
    "                         until it matches a visible element (several are fine); a Ref until its\n" +
    "                         element is visible. A Ref whose element is gone fails at once.\n" +
    `Waiting for text or an element returns as soon as it shows, and fails with TIMEOUT after the limit:\n` +
    `${DEFAULT_WAIT_MS / 1000} s, or --timeout <ms>. No wait lasts more than ${MAX_WAIT_MS / 1000} s. Prefer waiting for what you expect to a\n` +
    "fixed time. Frames count, each with its own Site's Read consent.\n\n" +
    BACKGROUND_TABS_HELP +
    "\n\nWaiting only reads: it needs the user's Read consent for the page's Site (a plain time needs none),\n" +
    "and works in any tab, not only agent tabs.\n\n" +
    SEE_TARGETS,
  args: [{ name: "ms|target" }],
  flags: [
    { name: "text", value: "<text>", summary: "wait until the page shows this text" },
    { name: "timeout", value: "<ms>", summary: `the longest to wait for text or an element: ${DEFAULT_WAIT_MS.toLocaleString("en-US")} ms unless given` },
  ],
  check({ args: [what], flags: { text, timeout } }) {
    const isMs = what !== undefined && /^\d+$/.test(what);
    if ((what === undefined) === (text === undefined)) {
      throw new ParseError("wait: give a time in milliseconds, a target, or --text, and only one. Run `help wait` for usage.");
    }
    const maxMs = `${MAX_WAIT_MS.toLocaleString("en-US")} ms`;
    if (isMs && Number(what) > MAX_WAIT_MS) throw new ParseError(`wait: at most ${maxMs}. Run \`help wait\` for usage.`);
    if (isMs && timeout !== undefined) throw new ParseError("wait: --timeout is for waiting on text or an element, not a time. Run `help wait` for usage.");
    if (what !== undefined && !isMs) checkTarget("wait", what);
    if (text !== undefined && (typeof text !== "string" || text.trim() === "" || text.length > MAX_FIND_QUERY_CHARS)) {
      throw new ParseError(`wait: --text takes some text, at most ${MAX_FIND_QUERY_CHARS.toLocaleString("en-US")} characters. Run \`help wait\` for usage.`);
    }
    if (timeout !== undefined && !(typeof timeout === "string" && /^\d+$/.test(timeout) && Number(timeout) <= MAX_WAIT_MS)) {
      throw new ParseError(`wait: --timeout takes 0 to ${maxMs}. Run \`help wait\` for usage.`);
    }
  },
  async run({ engine }, { args: [what], flags: { text, timeout } }) {
    if (what !== undefined && /^\d+$/.test(what)) {
      await callTab<WaitResult>(engine, ExtensionMethods.wait, { ms: Number(what) });
      return;
    }
    const tabId = engine.session.requireTab();
    const limit = typeof timeout === "string" ? { timeoutMs: Number(timeout) } : {};
    const on = typeof text === "string" ? { text } : { target: toTarget(engine.session, tabId, what!) };
    const { waitedMs } = await callTab<WaitResult>(engine, ExtensionMethods.wait, { tabId, ...on, ...limit });
    return `showed after ${(waitedMs / 1000).toFixed(1)} s`;
  },
};

const screenshot: CommandSpec = {
  name: "screenshot",
  summary: "Take an image of what the tab shows, of one element, or of the whole page, sent with the reply.",
  details:
    "screenshot             the visible part of the current tab.\n" +
    "screenshot e12         just that element, wherever it is on the page.\n" +
    "screenshot --full      the whole page, as far as it scrolls.\n" +
    "The image follows the reply's text, after a line such as `image of the whole page: 1,280×3,000 px, PNG`.\n" +
    "The tab stays where it is, in the background or not, and nothing scrolls: a part of the page out of\n" +
    "view is drawn as it is laid out, so content a page loads only as you scroll to it may be missing.\n" +
    `An image is at most ${MAX_SCREENSHOT_SIDE.toLocaleString("en-US")} px on its longest side: a larger one is scaled down, to no less than ` +
    `${MIN_SCREENSHOT_SCALE * 100}%,\n` +
    "and a page too tall even then is cut at the bottom. An image too large to send is sent as JPEG,\n" +
    "then scaled down further. The output says when it scaled or cut. One call sends at most " +
    `${MAX_CALL_IMAGES} images.\n` +
    "An element must be in the top frame: for one in a frame, take a screenshot of its iframe element.\n\n" +
    "A screenshot only reads: it needs the user's Read consent for the page's Site, and works in any tab,\n" +
    "not only agent tabs. The audit log records it, but never the image.\n\n" +
    SEE_TARGETS,
  args: [{ name: "target" }],
  flags: [{ name: "full", summary: "the whole page, not only the visible part" }],
  check({ args: [target], flags: { full } }) {
    if (target !== undefined && full !== undefined) {
      throw new ParseError("screenshot: --full takes no target: it draws the whole page. Run `help screenshot` for usage.");
    }
    if (target !== undefined) checkTarget("screenshot", target);
  },
  async run({ engine }, { args: [target], flags }) {
    const tabId = engine.session.requireTab();
    const shot = await callTab<ScreenshotResult>(engine, ExtensionMethods.screenshot, {
      tabId,
      ...(target !== undefined ? { target: toTarget(engine.session, tabId, target) } : {}),
      ...(flags.full === true ? { full: true } : {}),
    });
    const what = target !== undefined ? target : flags.full === true ? "the whole page" : "the visible part of the tab";
    const px = (n: number) => n.toLocaleString("en-US");
    const lines = [`image of ${what}: ${px(shot.width)}×${px(shot.height)} px, ${shot.mimeType === "image/png" ? "PNG" : "JPEG"}`];
    if (shot.cutAt !== undefined) {
      lines.push(
        `[cut to fit the size cap: shows the top ${px(shot.cutAt)} of ${px(shot.asked.height)} px. ` +
          "Scroll down and take a screenshot, or take one of an element, to see the rest]",
      );
    }
    if (shot.scale < 1) {
      const whole = target !== undefined ? "the element" : flags.full === true ? "the page" : "the view";
      lines.push(`[scaled to ${Math.round(shot.scale * 100)}% to fit the size cap: ${whole} is ${px(shot.asked.width)}×${px(shot.asked.height)} px]`);
    }
    return { text: lines.join("\n"), image: { data: shot.data, mimeType: shot.mimeType } };
  },
};

/** What every command that types text says about it in its help. */
const typedTextHelp = (name: string) =>
  `The text is never echoed: not in the step's line, which shows \`✓ ${name} e5\`, not in any error, and not\n` +
  "in the user's audit log. Where it would show, such as in a URL a form sent with GET, it shows as ***.\n" +
  `Quote text with spaces or a leading "-". At most ${MAX_TYPED_CHARS.toLocaleString("en-US")} characters.`;

const fill: CommandSpec = {
  name: "fill",
  summary: "Replace a text field's text, so that the page's framework sees it, and optionally submit its form.",
  details:
    'fill e5 "Jane Doe"            focuses the field, replaces its text with this, and fires input and change,\n' +
    "                              as a user's typing would: React, Vue and other frameworks see the new value.\n" +
    'fill e5 ""                    empties the field.\n' +
    'fill e5 "cats" --submit       then submits the field\'s form, as pressing Enter in it would: the page gets\n' +
    "                              the Enter key's events and, unless it handles them itself, the form's\n" +
    "                              submit button is clicked or, without one, the form is submitted. In a\n" +
    "                              textarea or editor, --submit sends the Enter key but adds no new line.\n" +
    "Works on text inputs (text, search, email, url, tel, password, number, and the date and time kinds,\n" +
    "with values such as 2024-12-31 or 13:45), textareas and contenteditable editors. A field that is not\n" +
    "one of these, is read-only, or rejects the text (a number field given words) fails with WRONG_ELEMENT.\n" +
    "For a key-by-key typist such as an autocomplete, use `type`.\n\n" +
    `${typedTextHelp("fill")}\n\n` +
    "It checks the field is visible and enabled, waiting up to 3 s, but not that it is uncovered: a\n" +
    "styled field often sits under its own floating label.\n" +
    `${UNDER_MODAL}\n\n` +
    `${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
  args: [
    { name: "target", required: true },
    { name: "text", required: true, secret: true },
  ],
  flags: [{ name: "submit", summary: "then submit the field's form, as pressing Enter would" }],
  check({ args: [target, text] }) {
    checkTarget("fill", target!);
    checkTyped("fill", text!);
  },
  async run({ engine }, { args: [target, text], flags }) {
    const tabId = engine.session.requireTab();
    const params = { tabId, target: toTarget(engine.session, tabId, target!), text, ...(flags.submit === true ? { submit: true } : {}) };
    return describeSideEffects(await callTab<ActionResult>(engine, ExtensionMethods.fill, params));
  },
};

const type: CommandSpec = {
  name: "type",
  summary: "Type text into a field key by key, as a user would, so that autocompletes and keyboard widgets react.",
  details:
    'type e5 "new y"   focuses the field and types each character at the end of what it holds: for each one\n' +
    "                  keydown, keypress, beforeinput, input and keyup, then change once at the end. An\n" +
    "                  autocomplete shows its suggestions as it would for a user. To replace the text\n" +
    "                  instead, use `fill`, which is quicker; `fill e5 \"\"` empties a field first.\n" +
    "Works on text inputs (text, search, email, url, tel, password), textareas and contenteditable editors.\n" +
    "A number or date field takes its value whole: use `fill` for those. Use `press` for Enter, Tab and\n" +
    "other keys that aren't text.\n\n" +
    `${typedTextHelp("type")}\n\n` +
    "It checks the field is visible and enabled, waiting up to 3 s, but not that it is uncovered.\n" +
    `${UNDER_MODAL}\n\n` +
    `${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
  args: [
    { name: "target", required: true },
    { name: "text", required: true, secret: true },
  ],
  check({ args: [target, text] }) {
    checkTarget("type", target!);
    checkTyped("type", text!);
  },
  async run({ engine }, { args: [target, text] }) {
    const tabId = engine.session.requireTab();
    return describeSideEffects(await callTab<ActionResult>(engine, ExtensionMethods.type, { tabId, target: toTarget(engine.session, tabId, target!), text }));
  },
};

const press: CommandSpec = {
  name: "press",
  summary: "Press a key, or a key with modifiers, on an element or on the focused one.",
  details:
    "press Enter        presses Enter on the element that has focus (the page itself if none has).\n" +
    "press e5 Tab       focuses e5 first, then presses Tab.\n" +
    "press Control+a    a key with modifiers held.\n" +
    "The page gets keydown, keypress (for a key that types) and keyup. Since these are synthetic, the\n" +
    "browser does not act on them itself, so QuickBrownFox does what the key would do, unless the page\n" +
    "cancels the keydown: Enter submits a text field's form (as fill --submit does), adds a line in a\n" +
    "textarea or editor, and activates a focused link or button; Space activates a button, checkbox or\n" +
    "radio; Tab and Shift+Tab move focus in the page's tab order, tabindex included, skipping disabled\n" +
    "and hidden fields, and wrapping at the ends; Backspace and Delete delete in a field; ArrowLeft,\n" +
    "ArrowRight, Home and End move the caret in a field; Control+a (or Meta+a) selects a field's text;\n" +
    "a character key types it. Other keys, such as Escape and the arrows elsewhere, only send their\n" +
    "events: menus and listboxes that listen for them react. Without a target, focus inside a frame\n" +
    "can't be followed: name the element in the frame instead.\n\n" +
    "With a target, it checks the element is visible and enabled, waiting up to 3 s, but not that it is\n" +
    `uncovered. ${UNDER_MODAL}\n\n` +
    `${KEY_NAMES_HELP}\n\n` +
    "An unknown key name fails before any step of the call runs. The key shows in the step's line and the\n" +
    "user's audit log: type text with `type`, which never echoes it.\n\n" +
    `${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
  args: [{ name: "target or key", required: true }, { name: "key" }],
  check({ args }) {
    const [target, key] = args.length === 2 ? args : [undefined, args[0]];
    if (target !== undefined) checkTarget("press", target);
    if (parseKey(key!) === undefined) {
      throw new ParseError(`press: unknown key "${key}". Run \`help press\` for the key names.`);
    }
  },
  async run({ engine }, { args }) {
    const [target, key] = args.length === 2 ? args : [undefined, args[0]];
    const tabId = engine.session.requireTab();
    const params = { tabId, key, ...(target === undefined ? {} : { target: toTarget(engine.session, tabId, target) }) };
    return describeSideEffects(await callTab<ActionResult>(engine, ExtensionMethods.press, params));
  },
};

/** A word `download` reads as a URL rather than a target: anything that starts with a scheme and `//`. */
const isUrlWord = (word: string) => /^[a-z][a-z\d+.-]*:\/\//i.test(word);

const download: CommandSpec = {
  name: "download",
  summary: "Download a file, by clicking a link or button that starts one or from its URL, and say where it went.",
  details:
    "download e12              clicks the element, as click does, and catches the download the click starts.\n" +
    "download https://x/a.pdf downloads the URL, with the cookies the agent tab's own requests would send.\n" +
    "                         A URL needs http:// or https://; any other word is a target.\n" +
    "Either waits for the download to finish and prints where Firefox saved it, its size and type:\n" +
    "`saved /Users/me/Downloads/a.pdf: 52,113 bytes, application/pdf, from https://x/a.pdf`.\n" +
    `A click has ${DOWNLOAD_START_MS / 1000} s to start a download, or fails with TIMEOUT: a link to a page opens the page instead.\n` +
    `A download that has not finished after ${DEFAULT_DOWNLOAD_MS / 1000} s, or --timeout <ms> (at most ${MAX_DOWNLOAD_MS / 1000} s), is cancelled and\n` +
    "fails with TIMEOUT. One that fails, or that the user cancels, fails with DOWNLOAD_FAILED and says why.\n\n" +
    "Files go to Firefox's downloads folder. Firefox never replaces a file there: if one of that name\n" +
    "exists, it saves the new one under a new name, such as a(1).pdf, so read the path it prints. If the\n" +
    "user has Firefox always ask where to save files, Firefox's save dialog asks them, and the step\n" +
    "waits for their answer within the limit.\n\n" +
    "Downloading acts for the user: it works only from this Session's own agent tabs (the current tab\n" +
    "must be one: run goto first), and needs the user's Interact consent, for the page's Site when it\n" +
    "clicks, for the URL's Site when it downloads a URL. Read consent and Read any site do not give it.\n" +
    "The user's audit log records each download with its URL and the path of the file.\n" +
    `${ACTING_RULED_OUT_HELP}\n\n` +
    SEE_TARGETS,
  args: [{ name: "url|target", required: true }],
  flags: [
    {
      name: "timeout",
      value: "<ms>",
      summary: `the longest to wait for the download to finish: ${DEFAULT_DOWNLOAD_MS.toLocaleString("en-US")} ms unless given`,
    },
  ],
  check({ args: [what], flags: { timeout } }) {
    if (isUrlWord(what!)) {
      if (!/^https?:\/\//i.test(what!)) throw new ParseError("download: QuickBrownFox downloads only http:// and https:// URLs. Run `help download` for usage.");
    } else {
      checkTarget("download", what!);
    }
    if (timeout !== undefined && !(typeof timeout === "string" && /^\d+$/.test(timeout) && isDownloadMs(Number(timeout)))) {
      throw new ParseError(`download: --timeout takes 1 to ${MAX_DOWNLOAD_MS.toLocaleString("en-US")} ms. Run \`help download\` for usage.`);
    }
  },
  async run({ engine }, { args: [what], flags: { timeout } }) {
    const tabId = engine.session.requireTab();
    const params = {
      tabId,
      ...(isUrlWord(what!) ? { url: what! } : { target: toTarget(engine.session, tabId, what!) }),
      ...(typeof timeout === "string" ? { timeoutMs: Number(timeout) } : {}),
    };
    const saved = await callTab<DownloadResult>(engine, ExtensionMethods.download, params);
    const size = `${saved.bytes.toLocaleString("en-US")} byte${saved.bytes === 1 ? "" : "s"}`;
    return `saved ${saved.path}: ${size}${saved.mime ? `, ${saved.mime}` : ""}, from ${saved.url}`;
  },
};

const upload: CommandSpec = {
  name: "upload",
  summary: "Attach files to a file input, as a user choosing them would: only from folders the user allowed.",
  details:
    "upload e9 ~/uploads/cv.pdf            sets the file input's files to this one, then fires input and\n" +
    "                                      change, as choosing it in the file picker does.\n" +
    "upload e9 ~/uploads/a.png ~/b/c.png   several files, for an input that takes multiple.\n" +
    "Paths are absolute, or start with ~/ for the user's home. The target is an <input type=file>, or a\n" +
    "label for one. A styled upload button often hides its input, which no target then matches: name\n" +
    "the <label> it is drawn with instead, such as getByText('Upload photo'). The page gets the\n" +
    "files when its form is submitted, as it would from a user.\n\n" +
    "upload reads only from folders the user allowed, and none are allowed until they allow one. It\n" +
    "always refuses a file or folder whose name starts with a dot (.env, .ssh), a path with .. in it, and a\n" +
    "symbolic link that leads out of the allowed folders: don't ask the user to change these.\n" +
    `${ALLOW_FOLDER_HELP}\n\n` +
    `At most ${MAX_UPLOAD_FILES} files and ${describeSize(MAX_UPLOAD_BYTES)} at once. The user's audit log records the files' names,\n` +
    "never their content.\n\n" +
    "It checks the input is enabled, waiting up to 3 s, but not that it is visible or uncovered.\n" +
    `${UNDER_MODAL}\n\n` +
    `${ACTION_RULES}\n\n${AFTER_ACTION_HELP}\n\n${SEE_TARGETS}`,
  args: [
    { name: "target", required: true },
    { name: "path", required: true, rest: true },
  ],
  check({ args: [target, ...paths] }) {
    checkTarget("upload", target!);
    if (paths.length > MAX_UPLOAD_FILES) {
      throw new ParseError(`upload: at most ${MAX_UPLOAD_FILES} files at once. Run \`help upload\` for usage.`);
    }
  },
  async run({ engine }, { args: [target, ...paths] }) {
    const tabId = engine.session.requireTab();
    const files = await readUploadFiles(paths);
    const result = await callTab<ActionResult>(engine, ExtensionMethods.upload, { tabId, target: toTarget(engine.session, tabId, target!), files });
    const attached = files.map((f) => `${f.name} (${describeSize(Buffer.byteLength(f.data, "base64"))})`).join(", ");
    return [`attached ${attached}`, describeSideEffects(result)].filter((line) => line !== "").join("\n");
  },
};

/** Rejects typed text that is too long, without repeating it. */
function checkTyped(command: string, text: string): void {
  if (text.length > MAX_TYPED_CHARS) {
    throw new ParseError(`${command}: the text is longer than ${MAX_TYPED_CHARS.toLocaleString("en-US")} characters. Run \`help ${command}\` for usage.`);
  }
}

const TAB_ACTIONS = ["list", "select", "close"] as const;

const tab: CommandSpec = {
  name: "tab",
  summary: "List the tabs, select the one later commands act on, or close an agent tab.",
  details:
    "tab list         every tab, with its id. * marks the current tab, (agent) this Session's agent tabs,\n" +
    "                 (in front) the tab the user is looking at. A user tab shows its title and URL only\n" +
    "                 if its Site has the user's Read consent; otherwise \"(no consent)\" and its Site.\n" +
    "                 Tabs on pages QuickBrownFox never reads, such as about: pages, are left out.\n" +
    "tab select <id>  make that tab the current one. It is not brought to the front. A user tab can be\n" +
    "                 read under Read consent but never acted on: goto then opens a new agent tab.\n" +
    "                 A tab the user moves out of the agent tab group is theirs again: acting on it\n" +
    "                 fails as \"taken over by the user\".\n" +
    "tab close [id]   close one of this Session's agent tabs: the current tab, or the one with that id.\n" +
    "                 A user tab is never closed. After closing the current tab, run goto to open a new one.\n\n" +
    "When your task is done, close the agent tabs you opened, unless the user still needs them: nothing else\n" +
    "closes them. Those you leave stay open after this Session ends, until the user closes them.",
  args: [{ name: "action", required: true }, { name: "id" }],
  check({ args: [action, id] }) {
    if (!(TAB_ACTIONS as readonly string[]).includes(action!)) {
      throw new ParseError(`tab: unknown action "${action}", expected one of: ${TAB_ACTIONS.join(", ")}. Run \`help tab\` for usage.`);
    }
    if (action === "list" && id !== undefined) throw new ParseError("tab list: takes no argument. Run `help tab` for usage.");
    if (action === "select" && id === undefined) throw new ParseError("tab select: missing <id>. Run `tab list` for the ids.");
    if (action === "select" && !/^\d+$/.test(id!)) throw new ParseError(`tab select: "${id}" is not a tab id. Run \`tab list\` for the ids.`);
    if (action === "close" && id !== undefined && !/^\d+$/.test(id)) throw new ParseError(`tab close: "${id}" is not a tab id. Run \`tab list\` for the ids.`);
  },
  async run({ engine }, { args: [action, id] }) {
    if (action === "list") {
      const { tabs } = await callTab<TabListResult>(engine, ExtensionMethods.tabList, {});
      if (tabs.length === 0) return "no tabs";
      return tabs.map((t) => `${t.tabId === engine.session.currentTab ? "* " : "  "}${describeTab(t)}`).join("\n");
    }
    if (action === "close") {
      const tabId = id === undefined ? engine.session.requireTab() : Number(id);
      await callTab(engine, ExtensionMethods.tabClose, { tabId });
      if (tabId === engine.session.currentTab) engine.session.currentTab = undefined;
      engine.session.forgetTab(tabId);
      return `closed tab ${tabId}`;
    }
    const tabId = Number(id);
    const { tabs } = await callTab<TabListResult>(engine, ExtensionMethods.tabList, { tabId });
    const [selected] = tabs;
    if (!selected) {
      throw new Error(`there is no tab ${tabId}, or it is on a page QuickBrownFox never reads. Run \`tab list\` to see the tabs.`);
    }
    engine.session.currentTab = tabId;
    return describeTab(selected);
  },
};

/** One tab as `tab list` shows it. */
function describeTab(tab: ListedTab): string {
  if (tab.kind === "site") return `tab ${tab.tabId}: (no consent) ${tab.site}`;
  const marks = [...(tab.agent ? ["agent"] : []), ...(tab.inFront ? ["in front"] : [])];
  return `tab ${tab.tabId}${marks.length ? ` (${marks.join(", ")})` : ""}: ${tab.title || "(no title)"} — ${tab.url}`;
}

/** The page after a navigation: its title, then its URL, then the dialogs it opened while it loaded. */
function describePage(page: TabInfo): string {
  return [`${page.title || "(no title)"}`, page.url, ...describeDialogs(page.dialogs)].join("\n");
}

/** Call a method on the extension that acts on a tab or page, on behalf of the Session. */
export async function callTab<T>(engine: EngineContext, method: string, params: Record<string, unknown>): Promise<T> {
  const extension = engine.extension();
  if (!extension) throw notConnected(engine);
  const { consentDeadline } = engine;
  const wait: ConsentWaitParams =
    consentDeadline !== undefined && WAITS_FOR_CONSENT.has(method) ? { consentWaitMs: Math.max(0, consentDeadline - Date.now()) } : {};
  try {
    return await extension.call<T>(method, { session: engine.session.ref, ...wait, ...params });
  } catch (error) {
    if (error instanceof RpcError && error.code === "UNKNOWN_METHOD") {
      throw await missingMethod(extension).catch((failure: unknown) => orNotConnected(engine, failure));
    }
    // The current tab is gone: the next goto opens a new one. A tab that is not an agent tab stays
    // selected, to be read; goto declines to reuse it by itself. Another tab being gone changes nothing.
    if (error instanceof RpcError && error.code === ErrorCodes.tabClosed && params.tabId === engine.session.currentTab) {
      engine.session.currentTab = undefined;
    }
    // The error lists the matches with their Refs: they are the Session's now, as if from a Snapshot.
    if (error instanceof RpcError && error.code === ErrorCodes.ambiguousTarget && typeof params.tabId === "number") {
      const data = error.data as Partial<AmbiguousTargetData> | undefined;
      if (typeof data?.document === "string") engine.session.gotRefs(params.tabId, data.document, data.frames ?? {});
    }
    throw orNotConnected(engine, error);
  }
}

/** Adds a scheme to a URL typed without one: https://, or http:// for loopback hosts. */
export function normalizeUrl(url: string): string {
  // A scheme, but not a host:port such as localhost:3000.
  if (/^[a-z][a-z\d+.-]*:(?!\d)/i.test(url)) return url;
  const host = url.split(/[/:?#]/, 1)[0]!.toLowerCase();
  const loopback = host === "localhost" || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host) || url.startsWith("[::1]");
  return `${loopback ? "http" : "https"}://${url}`;
}

/** The error to throw for a failed call: what to tell the user when the link dropped meanwhile, or else the failure itself. */
function orNotConnected(engine: EngineContext, error: unknown): unknown {
  return error instanceof RpcError && error.code === "NOT_CONNECTED" ? notConnected(engine) : error;
}

function notConnected(engine: EngineContext): Error {
  return new Error(`extension not connected. ${howToConnect(engine.extensionPort, "agent")} ${RUN_DOCTOR}`);
}

/** Every command the `browser` tool knows. `help` is added by `createRegistry`. */
export const COMMANDS: Registry = createRegistry([
  status,
  goto,
  historyCommand("back", "Go back in the current tab and wait for the page to load."),
  historyCommand("forward", "Go forward in the current tab and wait for the page to load."),
  historyCommand("reload", "Reload the current tab and wait for the page to load."),
  get,
  snapshot,
  find,
  click,
  dblclick,
  hover,
  drag,
  select,
  setChecked(true),
  setChecked(false),
  scroll,
  wait,
  fill,
  type,
  press,
  download,
  upload,
  dialog,
  screenshot,
  tab,
  requests,
  evaluate,
  consoleCommand,
]);
