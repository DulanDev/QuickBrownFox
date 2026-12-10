/** Methods the extension answers for the Daemon. */
export const ExtensionMethods = {
  /** Round trip that proves the extension is alive. */
  ping: "extension.ping",
  /** Load a URL in the Session's agent tab, opening one if needed, and wait for the page to load. */
  navigate: "tab.navigate",
  /** Go back, forward or reload in an agent tab, and wait for the page to load. */
  history: "tab.history",
  /** A tab's URL and title. */
  tabInfo: "tab.info",
  /** A page's visible text, capped. Needs Read consent for its Site. */
  text: "page.text",
  /** A Snapshot of the page, capped. Needs Read consent for its Site. */
  snapshot: "page.snapshot",
  /** Every tab an agent may know of, user tabs without Read consent cut to their Site. With `tabId`, that tab only. */
  tabList: "tab.list",
  /** Close one of the Session's agent tabs. */
  tabClose: "tab.close",
  /** The Daemon's notice that a Session has ended, so its agent tab group may be adopted. */
  sessionEnded: "session.ended",
} as const;

export interface PingResult {
  extensionVersion: string;
  browserVersion: string;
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
  /** How many levels of the outline to show (`--depth`), at least 1. */
  depth?: number;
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

/** Error codes the extension's policy and primitives use. */
export const ErrorCodes = {
  /** The extension never does this, whatever the Daemon asks. */
  refused: "REFUSED",
  /** The tab is not one of the Session's agent tabs. */
  notAgentTab: "NOT_AGENT_TAB",
  /** The tab is gone. */
  tabClosed: "TAB_CLOSED",
  /** The user has not given the consent this needs for the page's Site. */
  noConsent: "NO_CONSENT",
  /** The user has blocked the page's Site: consent for it can never be granted. */
  blocked: "BLOCKED",
  /** The page failed to load. */
  navigationFailed: "NAVIGATION_FAILED",
  /** There is no page to go back or forward to. */
  noHistory: "NO_HISTORY",
  /** It took too long. */
  timeout: "TIMEOUT",
} as const;

/** Methods the Daemon answers for a thin forwarder. */
export const DaemonMethods = {
  listTools: "tools.list",
  callTool: "tools.call",
} as const;

/** How long the extension waits for a page to load. */
export const PAGE_LOAD_TIMEOUT_MS = 30_000;

/** Per-method timeouts; anything not listed uses the 30 s default. */
export const METHOD_TIMEOUTS: Record<string, number> = {
  [ExtensionMethods.ping]: 5_000,
  // Longer than the extension's own wait, so its clearer error arrives first.
  [ExtensionMethods.navigate]: PAGE_LOAD_TIMEOUT_MS + 5_000,
  [ExtensionMethods.history]: PAGE_LOAD_TIMEOUT_MS + 5_000,
};

/** Loopback port the extension connects to unless the user picks another. */
export const DEFAULT_EXTENSION_PORT = 8089;
