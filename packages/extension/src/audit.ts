/**
 * The audit log: the extension's record of every call an agent made, with
 * when, which App and Session, what command, which Site, and the result.
 *
 * An entry names the command from a fixed set of the call's fields, never
 * from the whole params, so typed or filled text can never reach the log.
 * The pure parts (describing a call, keeping the log within its limits)
 * make no WebExtension calls, so they can be tested on their own.
 */
import {
  ErrorCodes,
  ExtensionMethods,
  RpcError,
  describeTarget as writeTarget,
  isReadOffset,
  isSnapshotDepth,
  isRequestFilter,
  isTarget,
  isUploadName,
  parseKey,
  redact,
  type ErrorCode,
  type NavigateParams,
  type RpcHandler,
  type SessionRef,
  type TabListParams,
} from "@quickbrownfox/protocol";
import type { AuditEntry, AuditView } from "./audit-view.ts";
import { siteOf } from "./policy.ts";

/** The log keeps at most this many entries… */
export const MAX_ENTRIES = 10_000;
/** …and none older than this. */
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** The longest error message an entry keeps. */
export const MAX_REASON_CHARS = 300;

export type { AuditEntry } from "./audit-view.ts";

/** A call as it arrived: what an entry is made from. */
export interface AuditedCall {
  time: number;
  session: SessionRef;
  method: string;
  params: unknown;
  /** The Site the call is about, if any. */
  site: string | undefined;
}

/**
 * The command a call carries out, in the `browser` tool's words. Each method
 * names only the fields it lists here; an unknown method is named by itself.
 * A goto keeps its whole URL: where an agent went is what the user checks the
 * log for, and a URL is not text typed into a page.
 */
export function describeCall(method: string, params: unknown, result?: unknown): string {
  const p = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  switch (method) {
    case ExtensionMethods.download: {
      // What was downloaded, and where it went: the user checks the log for both.
      const what = typeof p.url === "string" ? p.url : describeTarget(p.target);
      const r = (typeof result === "object" && result !== null ? result : {}) as Record<string, unknown>;
      const from = typeof p.url !== "string" && typeof r.url === "string" ? ` (${r.url})` : "";
      return `download ${what}${from}${typeof r.path === "string" ? ` → ${r.path}` : ""}`;
    }
    case ExtensionMethods.navigate:
      return `goto ${typeof p.url === "string" ? p.url : "?"}`;
    case ExtensionMethods.history:
      return p.action === "back" || p.action === "forward" || p.action === "reload" ? p.action : "history";
    case ExtensionMethods.tabInfo:
      return p.what === "url" || p.what === "title" ? `get ${p.what}` : "get url and title";
    case ExtensionMethods.text:
      return (p.target === undefined ? "get text" : `get text ${describeTarget(p.target)}`) + describeOffset(p.offset);
    case ExtensionMethods.links:
      // Never the URLs: only whose links were read.
      return (p.target === undefined ? "get links" : `get links ${describeTarget(p.target)}`) + describeOffset(p.offset);
    case ExtensionMethods.markdown:
      // Never the text: only whose it is, and from where on.
      return (p.target === undefined ? "get markdown" : `get markdown ${describeTarget(p.target)}`) + describeOffset(p.offset);
    case ExtensionMethods.value:
      return `get value ${describeTarget(p.target)}${describeOffset(p.offset)}`;
    case ExtensionMethods.count:
      return `get count ${describeTarget(p.target)}`;
    case ExtensionMethods.snapshot: {
      const words = ["snapshot"];
      if (p.interactive === true) words.push("-i");
      if (isSnapshotDepth(p.depth)) words.push(`--depth ${p.depth}`);
      return words.join(" ");
    }
    case ExtensionMethods.find:
      return `find ${describeQuery(p.query)}`;
    case ExtensionMethods.click:
      return `click ${describeTarget(p.target)}`;
    case ExtensionMethods.dblclick:
      return `dblclick ${describeTarget(p.target)}`;
    case ExtensionMethods.hover:
      return `hover ${describeTarget(p.target)}`;
    case ExtensionMethods.drag:
      return `drag ${describeTarget(p.target)} ${describeTarget(p.to)}`;
    case ExtensionMethods.select: {
      // The options are the agent's choice among the page's own, not typed text: only how many is kept.
      const count = Array.isArray(p.options) ? p.options.length : 0;
      return `select ${describeTarget(p.target)} (${count} option${count === 1 ? "" : "s"})`;
    }
    case ExtensionMethods.check:
      return `${p.checked === false ? "uncheck" : "check"} ${describeTarget(p.target)}`;
    case ExtensionMethods.scroll: {
      const words = ["scroll"];
      if (p.target !== undefined) words.push(describeTarget(p.target));
      if (p.direction === "up" || p.direction === "down") words.push(p.direction);
      if (typeof p.pixels === "number") words.push(String(p.pixels));
      return words.join(" ");
    }
    case ExtensionMethods.wait:
      // The text waited for is the agent's own, not text typed into a page: kept as find's is.
      if (typeof p.ms === "number") return `wait ${p.ms}`;
      if (p.text !== undefined) return `wait --text ${describeQuery(p.text)}`;
      return `wait ${describeTarget(p.target)}`;
    case ExtensionMethods.fill:
      // Never the text: only where it went.
      return `fill ${describeTarget(p.target)}${p.submit === true ? " --submit" : ""}`;
    case ExtensionMethods.type:
      return `type ${describeTarget(p.target)}`;
    case ExtensionMethods.press: {
      // A key name is not typed text: it is kept, if it is one.
      const key = typeof p.key === "string" && parseKey(p.key) !== undefined ? p.key : "?";
      return p.target === undefined ? `press ${key}` : `press ${describeTarget(p.target)} ${key}`;
    }
    case ExtensionMethods.upload: {
      // The files' names, never their content: a name that is not well formed shows as ?.
      const files = Array.isArray(p.files) ? p.files : [];
      const names = files
        .slice(0, MAX_UPLOAD_NAMES)
        .map((f: { name?: unknown } | null) => (isUploadName(f?.name) ? writeName(f.name) : "?"));
      const more = files.length > MAX_UPLOAD_NAMES ? [`(+${files.length - MAX_UPLOAD_NAMES} more)`] : [];
      return [`upload ${describeTarget(p.target)}`, ...names, ...more].join(" ");
    }
    case ExtensionMethods.screenshot:
      // Never the image: only what was drawn.
      return p.target !== undefined ? `screenshot ${describeTarget(p.target)}` : p.full === true ? "screenshot --full" : "screenshot";
    case ExtensionMethods.tabList:
      return typeof p.tabId === "number" ? `tab select ${p.tabId}` : "tab list";
    case ExtensionMethods.tabClose:
      return `tab close ${typeof p.tabId === "number" ? p.tabId : "?"}`;
    case ExtensionMethods.requests:
      return describeRequests(p);
    case ExtensionMethods.dialog:
      // Never a prompt's text: only that there was one.
      if (p.accept !== true) return "dialog dismiss";
      return p.text === undefined ? "dialog accept" : "dialog accept (with text)";
    case ExtensionMethods.evaluate:
      // Never the script, which may hold secrets: a hash lets the user tell scripts apart.
      return typeof p.script === "string" ? `eval (script ${shortHash(p.script)})` : "eval ?";
    case ExtensionMethods.console:
      return p.clear === true ? "console --clear" : p.errors === true ? "console --errors" : "console";
    default:
      return method;
  }
}

/** Where a read started, as its flag, or nothing if at the start. */
function describeOffset(offset: unknown): string {
  return isReadOffset(offset) ? ` --offset ${offset}` : "";
}

/**
 * A `requests` call: the id, and whether it asked for the body; or the filters. The filters are the agent's own
 * words, not text typed into a page, so they are kept as find's text is.
 */
function describeRequests(p: Record<string, unknown>): string {
  if (typeof p.id === "number") return `requests ${p.id}${p.body === true ? " --body" : ""}`;
  const words = ["requests"];
  const filter = isRequestFilter(p.filter) ? p.filter : {};
  if (filter.failed) words.push("--failed");
  if (filter.type !== undefined) words.push(`--type ${filter.type}`);
  if (filter.method !== undefined) words.push(`--method ${describeQuery(filter.method)}`);
  if (filter.url !== undefined) words.push(`--url ${describeQuery(filter.url)}`);
  return words.join(" ");
}

/**
 * A short, stable hash of `text` (32-bit FNV-1a over its UTF-16 code units),
 * as 8 hex digits: enough to tell one script from another, too short to give
 * a long one away.
 */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The longest find text an entry keeps. */
const MAX_QUERY_CHARS = 100;

/**
 * What `find` looked for, quoted. It is the agent's search, not text typed
 * into a page, so like a goto's URL it is kept: cut short, on one line.
 */
function describeQuery(query: unknown): string {
  if (typeof query !== "string") return "?";
  return JSON.stringify(query.length > MAX_QUERY_CHARS ? `${query.slice(0, MAX_QUERY_CHARS)}…` : query);
}

/** How many of an upload's file names an entry keeps, and the longest each may be. */
const MAX_UPLOAD_NAMES = 5;
const MAX_UPLOAD_NAME_CHARS = 60;

/** A file name as a command line writes it, cut short: quoted if it has a space or a quote. */
function writeName(full: string): string {
  const name = full.length > MAX_UPLOAD_NAME_CHARS ? `${full.slice(0, MAX_UPLOAD_NAME_CHARS - 1)}…` : full;
  return /[\s"'\\]/.test(name) ? JSON.stringify(name) : name;
}

/** A target as the agent wrote it, if well formed: never anything else the call holds. */
function describeTarget(target: unknown): string {
  return isTarget(target) ? writeTarget(target) : "?";
}

/** The entry for a call that ended with `error`, or with none if it succeeded and gave `result`. */
export function entryFor(call: AuditedCall, error?: unknown, result?: unknown): AuditEntry {
  return {
    time: call.time,
    app: call.session.app,
    session: call.session.id,
    command: describeCall(call.method, call.params, error === undefined ? result : undefined),
    ...(call.site !== undefined ? { site: call.site } : {}),
    result:
      error === undefined
        ? { ok: true }
        : {
            ok: false,
            code: error instanceof RpcError ? error.code : ("INTERNAL" satisfies ErrorCode),
            reason: reasonFor(call, error),
          },
  };
}

/**
 * `entries` with `entry` added in time order. Calls from several Sessions
 * overlap, so a call can finish after a later one started.
 */
export function insert(entries: readonly AuditEntry[], entry: AuditEntry): AuditEntry[] {
  let at = entries.length;
  while (at > 0 && entries[at - 1]!.time > entry.time) at--;
  return [...entries.slice(0, at), entry, ...entries.slice(at)];
}

/** The entries still kept at `now`: none older than MAX_AGE_MS, and only the newest MAX_ENTRIES. */
export function trim(entries: readonly AuditEntry[], now: number): AuditEntry[] {
  const kept = entries.filter((e) => now - e.time <= MAX_AGE_MS);
  return kept.length > MAX_ENTRIES ? kept.slice(kept.length - MAX_ENTRIES) : kept;
}

/** Why a call failed, as an entry keeps it: never typed text, and never an `eval` script. */
function reasonFor(call: AuditedCall, error: unknown): string {
  // What a script threw is the page's text, and may quote the script: none of it is kept.
  if (call.method === ExtensionMethods.evaluate && error instanceof RpcError && error.code === ErrorCodes.scriptError) {
    return "the script threw an error, whose text the log does not keep.";
  }
  // Errors never repeat typed text or a script; this makes sure, before the log keeps the reason.
  return cap(redact(error instanceof Error ? error.message : String(error), secretParams(call.params)));
}

/** The text a call types into a page, and an `eval` script: no entry may hold them. */
function secretParams(params: unknown): string[] {
  const { text, script } = (params ?? {}) as { text?: unknown; script?: unknown };
  return [text, script].filter((value): value is string => typeof value === "string");
}

function cap(text: string): string {
  return text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS - 1)}…` : text;
}

const STORAGE_KEY = "auditLog";

/**
 * The log, oldest entry first. It is kept in the extension's local storage,
 * except the entries of calls in private windows: Firefox's add-on policies
 * forbid storing those, so they stay in memory until the extension stops.
 */
export class AuditLog {
  /** The entries storage keeps. */
  private entries: AuditEntry[] = [];
  /** The entries of calls in private windows. In a list of their own, so that no save can write them. */
  private privateEntries: AuditEntry[] = [];
  private readonly loaded: Promise<void>;
  /** A save is waiting to run: later entries join it rather than queue their own. */
  private saveQueued = false;
  private saving: Promise<void> = Promise.resolve();
  /** The calls still running, by their params. */
  private readonly running = new WeakMap<object, AuditedCall>();

  constructor(
    private readonly onChange: () => void,
    /** Whether a goto that ended or failed was in a private window; undefined if it goes by Firefox's current one. */
    private readonly gotoIsPrivate: (params: NavigateParams) => Promise<boolean | undefined>,
  ) {
    this.loaded = this.load();
  }

  /** `handler`, with each of its calls recorded. */
  audited(method: string, handler: RpcHandler): RpcHandler {
    return async (params: { session?: SessionRef; url?: unknown; tabId?: unknown }) => {
      const time = Date.now();
      // As the call arrives: the tab may be on another page, or gone, by the end.
      const tab = await tabOfCall(params);
      const call: AuditedCall = {
        time,
        // A call without a Session fails in its handler, and is still logged.
        session: isSessionRef(params?.session) ? params.session : { id: "?", app: "?" },
        method,
        params,
        site: siteOfCall(params, tab),
      };
      if (typeof params === "object" && params !== null) this.running.set(params, call);
      try {
        const result = await handler(params);
        this.add(entryFor(call, undefined, result), this.mayBePrivate(call, tab));
        return result;
      } catch (error) {
        this.add(entryFor(call, error), this.mayBePrivate(call, tab));
        throw error;
      }
    };
  }

  /**
   * A call that waited for the user's consent is about to run again. Its page
   * may be on another Site by now: the entry names the Site it runs on.
   */
  async runsAgain(params: unknown): Promise<void> {
    const call = this.running.get(params as object);
    const tab = await tabOfCall(params as { tabId?: unknown });
    if (call !== undefined && tab !== undefined) call.site = siteOfCall(params as { url?: unknown }, tab);
  }

  /**
   * Whether a call that has ended was in a private window, or may have been.
   * `tab` is the one it named, as it arrived: a goto may have used another.
   */
  private async mayBePrivate({ method, params }: AuditedCall, tab: browser.tabs.Tab | undefined): Promise<boolean> {
    try {
      // Without the user's leave to run in private windows, the extension can't reach one.
      if (!(await browser.extension.isAllowedIncognitoAccess())) return false;
      if (method === ExtensionMethods.navigate) {
        return (await this.gotoIsPrivate(params as NavigateParams)) ?? (await currentWindowMayBePrivate());
      }
      // A list of every tab is about no window, and its entry names no tab.
      if (method === ExtensionMethods.tabList && (params as TabListParams).tabId === undefined) return false;
      return tab?.incognito !== false;
    } catch {
      return true;
    }
  }

  /** The newest `limit` entries, newest first, and how many the log holds. */
  async latest(limit: number): Promise<AuditView> {
    await this.loaded;
    const now = Date.now();
    this.entries = trim(this.entries, now);
    this.privateEntries = trim(this.privateEntries, now);
    const all = trim([...this.entries, ...this.privateEntries].sort((a, b) => a.time - b.time), now);
    return { entries: all.slice(-limit).reverse(), total: all.length };
  }

  /** Add the entry, once it is known whether its call was in a private window. */
  private add(entry: AuditEntry, mayBePrivate: Promise<boolean>): void {
    void Promise.all([mayBePrivate, this.loaded]).then(([isPrivate]) => {
      if (isPrivate) {
        this.privateEntries = trim(insert(this.privateEntries, entry), Date.now());
        this.onChange();
        return;
      }
      this.entries = trim(insert(this.entries, entry), Date.now());
      this.save();
    });
  }

  /** Write the log, once for any number of entries added while the last write ran. */
  private save(): void {
    if (this.saveQueued) return;
    this.saveQueued = true;
    this.saving = this.saving.then(async () => {
      this.saveQueued = false;
      try {
        await browser.storage.local.set({ [STORAGE_KEY]: this.entries });
      } catch (error) {
        console.warn(`QuickBrownFox could not save the audit log: ${String(error)}`);
      }
      this.onChange();
    });
  }

  /** Read the stored log. If it can't be read, start a new one rather than stop logging. */
  private async load(): Promise<void> {
    try {
      const { [STORAGE_KEY]: stored } = await browser.storage.local.get(STORAGE_KEY);
      const entries = Array.isArray(stored) ? stored.filter(isEntry) : [];
      this.entries = trim(entries.sort((a, b) => a.time - b.time), Date.now());
    } catch (error) {
      console.warn(`QuickBrownFox could not read the audit log: ${String(error)}`);
    }
  }
}

/** The tab a call names; undefined if it names none, or the tab is gone. */
async function tabOfCall(params: { tabId?: unknown } | undefined): Promise<browser.tabs.Tab | undefined> {
  if (typeof params?.tabId !== "number") return undefined;
  try {
    return await browser.tabs.get(params.tabId);
  } catch {
    return undefined;
  }
}

/** Whether a tab opened now, in no window by name, may open in a private one. */
async function currentWindowMayBePrivate(): Promise<boolean> {
  const current = await browser.windows.getLastFocused();
  // With a popup window in front, it would open in a window behind it, which may be private.
  return current.incognito || current.type !== "normal";
}

/** The Site a call is about: its URL's, or its tab's page's. */
function siteOfCall(params: { url?: unknown } | undefined, tab: browser.tabs.Tab | undefined): string | undefined {
  if (typeof params?.url === "string") return siteOf(params.url);
  return tab?.url === undefined ? undefined : siteOf(tab.url);
}

function isSessionRef(value: unknown): value is SessionRef {
  const v = value as SessionRef | undefined;
  return typeof v?.id === "string" && typeof v.app === "string";
}

function isEntry(value: unknown): value is AuditEntry {
  const v = value as AuditEntry | undefined;
  return (
    typeof v?.time === "number" &&
    typeof v.app === "string" &&
    typeof v.session === "string" &&
    typeof v.command === "string" &&
    typeof v.result?.ok === "boolean"
  );
}
