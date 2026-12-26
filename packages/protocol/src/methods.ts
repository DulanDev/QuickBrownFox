import type { PartParams, PartResult } from "./parts.ts";
import { DEFAULT_TIMEOUT_MS } from "./rpc.ts";
/** Methods the extension answers for the Daemon. */
export const ExtensionMethods = {
  /** Round trip that proves the extension is alive, and tells each half the other's version. */
  ping: "extension.ping",
  /** Load a URL in the Session's agent tab, opening one if needed, and wait for the page to load. */
  navigate: "tab.navigate",
  /** Go back, forward or reload in an agent tab, and wait for the page to load. */
  history: "tab.history",
  /** A tab's URL and title. */
  tabInfo: "tab.info",
  /** A page's visible text, or one element's, capped. Needs Read consent for its Site. */
  text: "page.text",
  /** The links a page shows, or one element's, with their URLs, capped. Needs Read consent for its Site. */
  links: "page.links",
  /** A page's main part, or one element, as Markdown, capped. Needs Read consent for its Site. */
  markdown: "page.markdown",
  /** A form field's current value, capped. Needs Read consent for its Site. */
  value: "page.value",
  /** How many elements a target matches. Needs Read consent for its Site. */
  count: "page.count",
  /** A Snapshot of the page, capped. Needs Read consent for its Site. */
  snapshot: "page.snapshot",
  /** The visible elements whose accessible name or text holds some text, as outline lines with Refs, capped. Needs Read consent for its Site. */
  find: "page.find",
  /**
   * Scroll an element into view and click it with synthetic pointer and mouse
   * events, once it is visible, enabled and not covered. Only in the Session's
   * agent tabs, and needs Interact consent for its Site. So do `dblclick` and `hover`.
   */
  click: "page.click",
  /** As `click`, with a double click. */
  dblclick: "page.dblclick",
  /** As `click`, but only moves the pointer onto the element; it need not be enabled. */
  hover: "page.hover",
  /** Drag one element onto another, in one frame, with pointer, mouse and HTML drag-and-drop events; both ends are checked and consented as for `click`. */
  drag: "page.drag",
  /** Choose options in a `<select>` by value or label, as `click` checks and consents it. */
  select: "page.select",
  /** Bring a checkbox, radio or switch to a state by clicking it, unless it is there already, as `click` checks and consents it. */
  check: "page.check",
  /**
   * Scroll the page, or inside an element, up or down, or scroll an element
   * into view. Only in the Session's agent tabs, under Interact consent, as `click`.
   */
  scroll: "page.scroll",
  /** Wait a time, or until text or an element shows on the page. Needs Read consent for its Site, but for a plain time. */
  wait: "page.wait",
  /**
   * Replace a text field's or contenteditable editor's text, as `click` checks
   * and consents it, then maybe submit its form as Enter would. The text is
   * typed text: it never appears in an error or in the audit log.
   */
  fill: "page.fill",
  /** Type text key by key into a field, as `fill` checks and consents it. The text is typed text, never echoed. */
  type: "page.type",
  /** Press a key, with modifiers, on an element or on the focused one, as `click` consents it; the engine does the key's default action. */
  press: "page.press",
  /**
   * Click what a target names and catch the download it starts, or download a
   * URL, and wait for it to finish. Only from the Session's agent tabs, under
   * Interact consent for the page's Site, or for a URL its own Site.
   */
  download: "tab.download",
  /** Attach files the Daemon read to a file input, firing input and change, as `click` consents it. Its params are `UploadParams`. */
  upload: "page.upload",
  /**
   * An image of the visible part of a tab, of one element, or of the whole
   * page, taken without bringing the tab to the front. Needs Read consent for its Site.
   */
  screenshot: "page.screenshot",
  /** Every tab an agent may know of, user tabs without Read consent cut to their Site. With `tabId`, that tab only. */
  tabList: "tab.list",
  /** Close one of the Session's agent tabs. */
  tabClose: "tab.close",
  /** The requests a tab made since capture of it started, or one in full. Needs Read consent; works on user tabs. */
  requests: "tab.requests",
  /** Queue the answer for the next dialog in one of the Session's agent tabs, under Interact consent. A prompt's text is typed text, never echoed. */
  dialog: "page.dialog",
  /**
   * Run a script in the page's own context in one of the Session's agent tabs,
   * and give its result as JSON. Only while the user has turned `eval` on in
   * the popup, and under Interact consent. The audit log keeps a hash of the script, never the script.
   */
  evaluate: "page.eval",
  /** The console messages and uncaught errors of an agent tab's page, or empty its buffer. Needs Read consent; agent tabs only. */
  console: "page.console",
  /** The Daemon's notice that a Session has ended, so its agent tab group may be adopted. */
  sessionEnded: "session.ended",
} as const;

export interface PingParams {
  /** The Daemon's version. One older than 0.3.0 doesn't say it. */
  daemonVersion?: string;
}

export interface PingResult {
  extensionVersion: string;
  browserVersion: string;
  /** Every method the extension answers. One older than 0.3.0 doesn't say. */
  methods?: string[];
  /** Whether the user has given data consent. One older than 0.3 doesn't say. */
  dataConsent?: boolean;
}

/** Who is asking: every tab method carries it, so the extension can apply its policy and log the call. */
export interface SessionRef {
  /** The Session's id, unique while the Daemon runs. */
  id: string;
  /** The App's name, as it reported it when it connected. */
  app: string;
}

export interface SessionEndedParams {
  session: SessionRef;
}

export interface NavigateParams {
  session: SessionRef;
  /** The Session's current tab, if it has one. A closed tab is replaced by a new agent tab. */
  tabId?: number;
  url: string;
}

export type HistoryAction = "back" | "forward" | "reload";

export interface HistoryParams {
  session: SessionRef;
  tabId: number;
  action: HistoryAction;
}

export interface TabParams {
  session: SessionRef;
  tabId: number;
}

export interface TabInfoParams extends TabParams {
  /** Which the agent asked for, so the audit log names the right command. The result holds both. */
  what?: "url" | "title";
}

/** A tab after a navigation, or as `tab.info` reads it. */
export interface TabInfo {
  tabId: number;
  url: string;
  title: string;
  /** After a navigation: the dialogs the page opened while it loaded, if any. */
  dialogs?: DialogReport[];
}

export interface TabListParams {
  session: SessionRef;
  /** List only this tab: the Daemon checks a tab exists this way before selecting it. */
  tabId?: number;
}

/**
 * A tab as `tab.list` shows it: in full when it is one of the Session's agent
 * tabs or its Site has Read consent, otherwise only its Site.
 */
export type ListedTab =
  | {
      kind: "full";
      tabId: number;
      /** One of the Session's own agent tabs. */
      agent: boolean;
      /** The tab the user is looking at: the selected tab of the window they used last. */
      inFront: boolean;
      url: string;
      title: string;
    }
  | { kind: "site"; tabId: number; site: string };

export interface TabListResult {
  tabs: ListedTab[];
}

export interface SnapshotParams extends TabParams {
  /** Only interactive elements and their labelled ancestors (`-i`). */
  interactive?: boolean;
  /** How many levels of the outline to show (`--depth`), at least 1, counted from the target if there is one. */
  depth?: number;
  /** Show only this element's subtree, starting with its own line. */
  target?: Target;
}

/** A valid `--depth` for a Snapshot: a whole number of levels, at least 1. */
export function isSnapshotDepth(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1;
}

/** Page text or a Snapshot, as capped by the extension. */
export interface TextResult {
  text: string;
  /** How many characters were cut from the end, 0 if none. */
  cut: number;
}

/** A part of a text, from an offset on. */
export interface TextPart extends TextResult, PartResult {}

/** A Snapshot, and the documents its Refs belong to. */
export interface SnapshotResult extends TextResult {
  /** The id of the top frame's document, which gave out its Refs: a Ref is good only in that document. */
  document: string;
  /**
   * For each frame the Snapshot showed the content of, by its prefix (`f1`),
   * the id of its document: Refs such as `f1e3` are good only in that one.
   */
  frames: Record<string, string>;
}

/**
 * An element named by Ref. `document` is the id of the document the Session
 * got the Ref from, if it took a Snapshot of the tab: in any other document
 * the Ref is gone, even if that document gave out the same name. Without it,
 * the Session has no Refs for the tab. A frame's Ref (`f1e3`) carries its
 * frame's document, not the top frame's.
 */
export interface RefTarget {
  kind: "ref";
  ref: string;
  document?: string;
}

/**
 * Elements named the way a person would: by ARIA role and accessible name, by
 * label, by text, by placeholder, or by CSS selector. Names and text match as a
 * case-insensitive substring, or whole and case-sensitive with `exact`.
 */
export type LocatorTarget =
  | { kind: "role"; role: string; name?: string; exact?: boolean }
  | { kind: "label" | "text" | "placeholder"; text: string; exact?: boolean }
  | { kind: "css"; selector: string };

export type Target = RefTarget | LocatorTarget;

/** A well-formed target, as the extension checks one whatever the Daemon sends. */
export function isTarget(value: unknown): value is Target {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  const optional = (v: unknown, type: string) => v === undefined || typeof v === type;
  const text = (v: unknown) => typeof v === "string" && v !== "";
  switch (t.kind) {
    case "ref":
      return typeof t.ref === "string" && isRef(t.ref) && optional(t.document, "string");
    case "role":
      return text(t.role) && optional(t.name, "string") && optional(t.exact, "boolean");
    case "label":
    case "text":
    case "placeholder":
      return text(t.text) && optional(t.exact, "boolean");
    case "css":
      return text(t.selector);
    default:
      return false;
  }
}

/** A target as the agent writes it, such as `e12` or `getByRole('button', {name: 'Go'})`. */
export function describeTarget(target: Target): string {
  const options = (entries: [string, string | boolean | undefined][]) => {
    const written = entries.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${typeof v === "string" ? quoted(v) : v}`);
    return written.length === 0 ? "" : `, {${written.join(", ")}}`;
  };
  switch (target.kind) {
    case "ref":
      return target.ref;
    case "css":
      return target.selector;
    case "role":
      return `getByRole(${quoted(target.role)}${options([["name", target.name], ["exact", target.exact]])})`;
    default: {
      const name = { label: "getByLabel", text: "getByText", placeholder: "getByPlaceholder" }[target.kind];
      return `${name}(${quoted(target.text)}${options([["exact", target.exact]])})`;
    }
  }
}

/** A string in single quotes, as a locator writes it. */
function quoted(text: string): string {
  return `'${text.replace(/[\\']/g, (c) => `\\${c}`)}'`;
}

/** A Ref as the Snapshot shows it: `e12` in the top frame, or `f1e3` in a frame. */
export function isRef(word: string): boolean {
  return /^(?:f[1-9]\d*)?e[1-9]\d*$/.test(word);
}

export interface FindParams extends TabParams {
  /** The text to look for, case and runs of white space ignored. */
  query: string;
}

/** The longest text `find` looks for. */
export const MAX_FIND_QUERY_CHARS = 1_000;

/** A text `find` can look for: some text that is not only white space, at most MAX_FIND_QUERY_CHARS long. */
export function isFindQuery(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= MAX_FIND_QUERY_CHARS;
}

/** What `find` found: the first matches as outline lines, as capped by the extension. */
export interface FindResult {
  /** One outline line per match shown, in page order, each with its Ref. */
  lines: string[];
  /** How many matches there are in all, shown or not. */
  total: number;
  /** The id of the top frame's document, which gave out its Refs, as for a Snapshot. */
  document: string;
  /** Each frame with matches shown, by its prefix (`f1`): the id of its document. */
  frames?: Record<string, string>;
}

export interface TextParams extends TabParams, PartParams {
  /** One element's text; the whole page's if left out. */
  target?: Target;
}

export interface MarkdownParams extends TabParams, PartParams {
  /** One element as Markdown; the page's main part, or else the whole page, if left out. */
  target?: Target;
}

export interface ValueParams extends TabParams, PartParams {
  target: Target;
}

/** `click`, `dblclick` or `hover` on an element. */
export interface ClickParams extends TabParams {
  target: Target;
}

/**
 * What an action on a page set off, as the agent may know it. Every action
 * method (click, and those after it) returns one.
 */
export interface ActionResult {
  /** A navigation the action started in the tab's top frame, if any. */
  navigation?: ActionNavigation;
  /** The tabs the page opened, as `tab.list` would show them. */
  opened: ListedTab[];
  /** The new tabs and windows the page asked for that did not open, if any. */
  blockedPopups?: BlockedPopup[];
  /** The dialogs the page opened, in order, if any. */
  dialogs?: DialogReport[];
}

/** A new tab or window a page asked for, and did not get. */
export interface BlockedPopup {
  /** The URL it was for, if it is known and the policy lets the agent open it. */
  url?: string;
  /** Why QuickBrownFox would not open it. Left out if Firefox's popup blocker stopped it. */
  refused?: string;
  /** The page asked for it after the tab's last action had ended. */
  late?: true;
}

/** A page dialog: what `alert`, `confirm` and `prompt` open. */
export type DialogKind = "alert" | "confirm" | "prompt";

/**
 * A dialog a page opened in an agent tab, and how QuickBrownFox answered it.
 * A prompt's answer is typed text: it is never reported.
 */
export interface DialogReport {
  kind: DialogKind;
  /** Its message, cut at MAX_DIALOG_MESSAGE_CHARS. Left out where the agent may not read the frame that opened it. */
  message?: string;
  /** With no message: the Site of the frame that opened it, if it has one. */
  site?: string;
  answer: "accepted" | "dismissed";
  /** The answer was the one `page.dialog` queued, not the default. */
  queued: boolean;
}

/** The longest dialog message a report keeps. */
export const MAX_DIALOG_MESSAGE_CHARS = 1_000;

/** `page.dialog`: how to answer the next dialog in the tab. */
export interface DialogParams extends TabParams {
  accept: boolean;
  /** A prompt's answer when accepting; the prompt's own default if left out. Typed text: never echoed. */
  text?: string;
}

/** `page.eval`: the script to run in the tab's top frame, as one expression or statements; its completion value is the result. */
export interface EvalParams extends TabParams {
  script: string;
}

/** The longest script `eval` runs. */
export const MAX_EVAL_SCRIPT_CHARS = 100_000;

/** A script `eval` can run: some text, at most MAX_EVAL_SCRIPT_CHARS long. */
export function isEvalScript(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= MAX_EVAL_SCRIPT_CHARS;
}

/** How long `eval` waits for the promise a script returns to settle. */
export const MAX_EVAL_WAIT_MS = 20_000;

/** The longest result `eval` gives, in characters: a longer one is cut. */
export const MAX_EVAL_RESULT_CHARS = 20_000;

/**
 * What a script gave, once any promise settled: its result as JSON, or, for a
 * value JSON can't hold (undefined, a function, an element, a cycle), a short
 * description of it. `cutFrom` is the full length when the text was cut at MAX_EVAL_RESULT_CHARS.
 */
export type EvalResult = ({ json: string } | { described: string }) & { cutFrom?: number };

/** A navigation an action started, as far as it got within ACTION_LOAD_WAIT_MS. */
export type ActionNavigation =
  | { state: "loaded" | "loading"; url: string }
  | { state: "failed"; url: string; error: string }
  /** The policy will not let the agent know where the tab went, such as to a Blocked site: only its Site, if it has one. */
  | { state: "hidden"; site?: string };

/** `drag`: `target` is the element dragged, `to` the one it is dropped on. */
export interface DragParams extends ClickParams {
  to: Target;
}

export interface SelectParams extends ClickParams {
  /** The options to choose, each by its value or label: one for a single select. */
  options: string[];
}

/** The most options one `select` names, and the longest each may be. */
export const MAX_SELECT_OPTIONS = 100;
export const MAX_SELECT_OPTION_CHARS = 1_000;

/** Options `select` can choose: 1 to MAX_SELECT_OPTIONS strings, each at most MAX_SELECT_OPTION_CHARS long. */
export function isSelectOptions(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_SELECT_OPTIONS &&
    value.every((o) => typeof o === "string" && o.length <= MAX_SELECT_OPTION_CHARS)
  );
}

export interface CheckParams extends ClickParams {
  /** True to check, false to uncheck. */
  checked: boolean;
}

export type ScrollDirection = "up" | "down";

/**
 * `scroll`: with a direction, scrolls the page, or inside the target, by
 * `pixels` or by a page (most of the view's height); without one, scrolls
 * the target into view.
 */
export interface ScrollParams extends TabParams {
  target?: Target;
  direction?: ScrollDirection;
  pixels?: number;
}

/** The most pixels one `scroll` moves. */
export const MAX_SCROLL_PIXELS = 1_000_000;

/** A valid `scroll` distance: a whole number of pixels, 1 to MAX_SCROLL_PIXELS. */
export function isScrollPixels(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_SCROLL_PIXELS;
}

/**
 * What a scroll did: brought its target into view, or moved the page or an
 * element, and where that left it.
 */
export type ScrollResult =
  | { kind: "into-view" }
  | {
      kind: "moved";
      /** How many pixels it moved: less than asked at the top or the bottom, 0 if already there. */
      moved: number;
      /** How far down it is now, in pixels. */
      top: number;
      /** How far down it can go, in pixels: `top` equals it at the bottom. */
      max: number;
    };

/**
 * `wait`: for `ms` milliseconds; or until the page's visible text holds
 * `text` (case and runs of white space ignored); or until the target names a
 * visible element. Fails with TIMEOUT after `timeoutMs`.
 */
export type WaitParams =
  | { session: SessionRef; ms: number }
  | (TabParams & { text: string; timeoutMs?: number })
  | (TabParams & { target: Target; timeoutMs?: number });

/** How long a wait for text or an element lasts unless the agent says otherwise. */
export const DEFAULT_WAIT_MS = 10_000;
/**
 * The longest wait. A whole call to the `browser` tool stops starting steps
 * after MAX_CALL_MS, so one wait stays well under that.
 */
export const MAX_WAIT_MS = 20_000;

/** A valid wait: a whole number of milliseconds, 0 to MAX_WAIT_MS. */
export function isWaitMs(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_WAIT_MS;
}

/** What a wait for text or an element waited: how long, in milliseconds. */
export interface WaitResult {
  waitedMs: number;
}

export interface FillParams extends ClickParams {
  /** The text to put in the field, in place of what it holds. Typed text: never echoed. */
  text: string;
  /** Submit the field's form afterwards, as pressing Enter in it would. */
  submit?: boolean;
}

export interface TypeParams extends ClickParams {
  /** The text to type, one key per character. Typed text: never echoed. */
  text: string;
}

export interface PressParams extends TabParams {
  /** The element to press the key on; the focused element if left out. */
  target?: Target;
  /** The key, as `parseKey` reads it, such as `Enter` or `Shift+Tab`. */
  key: string;
}

/** The longest text one `fill` or `type` puts in a field. */
export const MAX_TYPED_CHARS = 100_000;

/** Text an action can type: a string of at most MAX_TYPED_CHARS characters, empty included. */
export function isTypedText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TYPED_CHARS;
}

export interface CountParams extends TabParams {
  target: Target;
}

export interface CountResult {
  count: number;
}

/** What an `AMBIGUOUS_TARGET` error carries: the document the Refs it lists belong to. */
export interface AmbiguousTargetData {
  /** The top frame's document, which gave out the listed Refs. */
  document: string;
  /** Each frame with listed Refs, by its prefix (`f1`): its document. */
  frames?: Record<string, string>;
}

/** A form field's value: a textbox's text, a checkbox's or radio's state, or a select's chosen options. */
export type ValueResult =
  | ({ kind: "text" } & TextPart)
  | { kind: "checked"; checked: boolean }
  | ({ kind: "options"; selected: string[]; /** How many chosen options are left after these, 0 if none. */ cut: number } & PartResult);

/**
 * `download`: click the target and catch the download the click starts, or
 * download `url`, from the agent tab `tabId`. Waits for it to finish, and
 * fails with TIMEOUT after `timeoutMs`.
 */
export type DownloadParams = TabParams & ({ target: Target } | { url: string }) & { timeoutMs?: number };

/** How long a download may take unless the agent says otherwise… */
export const DEFAULT_DOWNLOAD_MS = 30_000;
/** …and at most: under MAX_CALL_MS, so that one download fits in a call. */
export const MAX_DOWNLOAD_MS = 100_000;
/** How long a click has to start a download, within the download's limit. */
export const DOWNLOAD_START_MS = 10_000;

/** A valid download limit: a whole number of milliseconds, 1 to MAX_DOWNLOAD_MS. */
export function isDownloadMs(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_DOWNLOAD_MS;
}

/** A finished download. */
export interface DownloadResult {
  /** The URL the file came from. */
  url: string;
  /** Where Firefox saved it: in its downloads folder unless the user chose another place. */
  path: string;
  /** Its size in bytes. */
  bytes: number;
  /** Its MIME type, if the server gave one. */
  mime?: string;
}

export interface ScreenshotParams extends TabParams {
  /** Just this element; the visible part of the tab if left out. */
  target?: Target;
  /** The whole page, not only the visible part. Not with a target. */
  full?: boolean;
}

/** An image the extension took, within the size caps, and how it was reduced to fit them. */
export interface ScreenshotResult {
  /** The image, base64-encoded. */
  data: string;
  mimeType: "image/png" | "image/jpeg";
  /** The image's size, in pixels. */
  width: number;
  height: number;
  /** The size of what was asked for, in CSS pixels: the view, the element or the page. */
  asked: { width: number; height: number };
  /** The share of each CSS pixel the image keeps: 1 at full size, less if scaled down to fit. */
  scale: number;
  /** How many CSS pixels from the top the image shows, if it was cut: less than `asked.height`. */
  cutAt?: number;
}

/** The longest side of a screenshot, in pixels: a larger one is scaled down. */
export const MAX_SCREENSHOT_SIDE = 4_000;
/** The least a screenshot is scaled to fit MAX_SCREENSHOT_SIDE: anything taller is cut instead. */
export const MIN_SCREENSHOT_SCALE = 0.5;
/** The most base64 characters a screenshot takes: larger ones are sent as JPEG, then scaled down. */
export const MAX_SCREENSHOT_CHARS = 5_000_000;

/** Error codes the extension's policy and primitives use. */
export const ErrorCodes = {
  /** The extension never does this, whatever the Daemon asks. */
  refused: "REFUSED",
  /** The tab is not one of the Session's agent tabs. */
  notAgentTab: "NOT_AGENT_TAB",
  /** The tab was one of the Session's agent tabs until the user moved it out of the group. */
  takenOver: "TAKEN_OVER",
  /** The tab is gone. */
  tabClosed: "TAB_CLOSED",
  /** The user has not given the consent this needs for the page's Site. */
  noConsent: "NO_CONSENT",
  /** The user pressed Deny while the step waited for their consent. */
  denied: "DENIED",
  /** The user has blocked the page's Site: consent for it can never be granted. */
  blocked: "BLOCKED",
  /** The page failed to load. */
  navigationFailed: "NAVIGATION_FAILED",
  /** There is no page to go back or forward to. */
  noHistory: "NO_HISTORY",
  /** It took too long. */
  timeout: "TIMEOUT",
  /** The Ref's element was removed, or the Ref came from an earlier document. */
  staleRef: "STALE_REF",
  /** The document never gave out that Ref. */
  unknownRef: "UNKNOWN_REF",
  /** The element holds no value to read. */
  noValue: "NO_VALUE",
  /** No element matches the target. */
  noMatch: "NO_MATCH",
  /** Several elements match a target that must name one. Its data is `AmbiguousTargetData`. */
  ambiguousTarget: "AMBIGUOUS_TARGET",
  /** The page could not use the target, such as a CSS selector Firefox rejects. */
  badTarget: "BAD_TARGET",
  /** The element an action names is not visible, even after a short wait. */
  notVisible: "NOT_VISIBLE",
  /** The element an action names is disabled, even after a short wait. */
  disabled: "DISABLED",
  /** Another element covers the point an action would aim at, even after a short wait. */
  covered: "COVERED",
  /** The element is the wrong kind for the action, such as `select` on a button, or lacks what it names, such as an option. */
  wrongElement: "WRONG_ELEMENT",
  /** A download failed, or the user cancelled it. */
  downloadFailed: "DOWNLOAD_FAILED",
  /** The user pressed Stop: every call fails until they press Resume. */
  stopped: "STOPPED",
  /** `eval` is off: only the user can turn it on, in the popup. */
  evalOff: "EVAL_OFF",
  /** The user turned Interaction off: nothing that needs Interact consent runs until they turn it on, in the popup. */
  interactionOff: "INTERACTION_OFF",
  /** The user made the Site read-only: nothing that needs Interact consent runs there until they lift it, in the popup. */
  readOnly: "READ_ONLY",
  /** The script `eval` ran threw, or its promise rejected. */
  scriptError: "SCRIPT_ERROR",
} as const;

/** How a call refused or cut short by Stop fails. It starts "Stopped by the user", so the agent can tell the user why. */
export const STOPPED_MESSAGE =
  "Stopped by the user. They pressed Stop in QuickBrownFox, and every call fails until they press Resume. Tell the user, and don't retry until they say so.";

/** Methods the Daemon answers for a thin forwarder, and for `doctor`. */
export const DaemonMethods = {
  listTools: "tools.list",
  callTool: "tools.call",
  /** What `doctor` asks: who is at the other end of the extension's link. */
  inspect: "daemon.inspect",
} as const;

export interface InspectResult {
  /** How many Apps are connected. */
  apps: number;
  extension: ExtensionState;
}

/** Who is at the other end of the extension's link. It names no Site, Pairing key or Pairing code. */
export type ExtensionState =
  | { state: "absent" }
  /** Turned away a moment ago, with the reason its popup shows. */
  | { state: "refused"; reason: string }
  /** It says it is the paired profile, but the two hold different Pairing keys. */
  | { state: "different-key" }
  /**
   * Connected, and not paired. `anotherPaired`: another Firefox profile is.
   * `otherRefused`: another one was turned away a moment ago, as this one has the link.
   */
  | { state: "unpaired"; anotherPaired: boolean; otherRefused: boolean }
  /** Paired, but it doesn't answer. */
  | { state: "silent" }
  | ({ state: "paired"; otherRefused: boolean } & VersionCheck);

/** The two halves of QuickBrownFox on this computer. */
export type Half = "extension" | "daemon";

/** What the paired extension says of itself, and whether it fits the Daemon. */
export interface VersionCheck {
  extensionVersion: string;
  browserVersion: string;
  /** Whether the user lets it share data with Apps. One older than 0.3 doesn't say. */
  dataConsent?: boolean;
  /** The half to update, when the extension lacks a method the Daemon calls. */
  older?: Half;
}

/** How long the extension waits for a page to load. */
export const PAGE_LOAD_TIMEOUT_MS = 30_000;

/** How long an action waits for a navigation it started to load before it says the page is still loading. */
export const ACTION_LOAD_WAIT_MS = 10_000;

/**
 * How long a step waits for the user to answer a consent request (ADR 0011).
 * Counted from when the `browser` call began, so that all its steps' waits end
 * by then: some Apps give up on a tool call after 60 s.
 */
export const CONSENT_WAIT_MS = 45_000;

/**
 * The methods that wait for the user when they lack consent. Each asks the
 * policy before it changes anything, so it can be run again from its start
 * once the user has answered. `navigate` and `history` need no consent for a
 * Site, and may fail only after the page has moved: they never wait.
 */
export const WAITS_FOR_CONSENT: ReadonlySet<string> = new Set([
  ExtensionMethods.tabInfo,
  ExtensionMethods.text,
  ExtensionMethods.links,
  ExtensionMethods.markdown,
  ExtensionMethods.value,
  ExtensionMethods.count,
  ExtensionMethods.snapshot,
  ExtensionMethods.find,
  ExtensionMethods.click,
  ExtensionMethods.dblclick,
  ExtensionMethods.hover,
  ExtensionMethods.drag,
  ExtensionMethods.select,
  ExtensionMethods.check,
  ExtensionMethods.scroll,
  ExtensionMethods.wait,
  ExtensionMethods.fill,
  ExtensionMethods.type,
  ExtensionMethods.press,
  ExtensionMethods.download,
  ExtensionMethods.upload,
  ExtensionMethods.screenshot,
  ExtensionMethods.requests,
  ExtensionMethods.dialog,
  ExtensionMethods.evaluate,
  ExtensionMethods.console,
]);

/** What the params of a WAITS_FOR_CONSENT method also hold. */
export interface ConsentWaitParams {
  /**
   * How long the step may wait for the user, at most CONSENT_WAIT_MS. Without
   * it the step fails at once: a Daemon older than 0.3 sends none, and would
   * time out before the wait is over.
   */
  consentWaitMs?: number;
}

/** How long each method may work, without any wait for the user; anything not listed has the 30 s default. */
const WORK_LIMITS: Record<string, number> = {
  [ExtensionMethods.ping]: 5_000,
  // Longer than the extension's own wait, so its clearer error arrives first.
  [ExtensionMethods.navigate]: PAGE_LOAD_TIMEOUT_MS + 5_000,
  [ExtensionMethods.history]: PAGE_LOAD_TIMEOUT_MS + 5_000,
  // Finding the target, then the wait for the page it loads.
  [ExtensionMethods.click]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  [ExtensionMethods.dblclick]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  [ExtensionMethods.hover]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  [ExtensionMethods.drag]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  [ExtensionMethods.select]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  [ExtensionMethods.check]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  // Finding the target, which may wait for it to show.
  [ExtensionMethods.scroll]: DEFAULT_TIMEOUT_MS,
  // Longer than the longest wait, so the extension's clearer TIMEOUT arrives first.
  [ExtensionMethods.wait]: MAX_WAIT_MS + 5_000,
  [ExtensionMethods.fill]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  [ExtensionMethods.type]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  [ExtensionMethods.press]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  // Finding the target, then the longest download, so the extension's clearer TIMEOUT arrives first.
  [ExtensionMethods.download]: DEFAULT_TIMEOUT_MS + MAX_DOWNLOAD_MS + 5_000,
  [ExtensionMethods.upload]: DEFAULT_TIMEOUT_MS + ACTION_LOAD_WAIT_MS,
  // Finding the target, then drawing and encoding a page up to the size cap, maybe more than once.
  [ExtensionMethods.screenshot]: DEFAULT_TIMEOUT_MS * 2,
  // Waiting for the page to be ready, then for the script's promise, so the extension's clearer TIMEOUT arrives first.
  [ExtensionMethods.evaluate]: DEFAULT_TIMEOUT_MS + MAX_EVAL_WAIT_MS,
};

/** How long `method` may work, without any wait for the user. */
export const workLimit = (method: string): number => WORK_LIMITS[method] ?? DEFAULT_TIMEOUT_MS;

/**
 * Per-method timeouts of the Daemon's calls; anything not listed uses the 30 s
 * default. A method that waits for the user keeps its whole work limit after
 * the wait, and a little more, so that the extension's clearer error arrives first.
 */
export const METHOD_TIMEOUTS: Record<string, number> = {
  ...WORK_LIMITS,
  ...Object.fromEntries([...WAITS_FOR_CONSENT].map((method) => [method, CONSENT_WAIT_MS + workLimit(method) + 5_000])),
};

/**
 * How long a `browser` call may run before the Daemon starts no more of its
 * steps. A step already running when the cap passes still runs to its own limit.
 */
export const MAX_CALL_MS = 120_000;

/**
 * The thin forwarder's timeouts for its calls to the Daemon. The Daemon owns a
 * `browser` call's limits: each step's, and the call's overall cap. So the
 * forwarder waits as long as the Daemon can be working, the cap plus its
 * longest step plus a margin, and gives up only on a Daemon that hangs.
 */
export const DAEMON_METHOD_TIMEOUTS: Record<string, number> = {
  [DaemonMethods.callTool]: MAX_CALL_MS + Math.max(DEFAULT_TIMEOUT_MS, ...Object.values(METHOD_TIMEOUTS)) + 30_000,
};
