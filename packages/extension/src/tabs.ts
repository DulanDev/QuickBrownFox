/**
 * Tab primitives: agent tabs in each Session's agent tab group, navigation
 * that waits for the page to load, and reading a tab's URL and title.
 *
 * Every primitive asks the policy first and acts only on an `allow`.
 */
import {
  ErrorCodes,
  PAGE_LOAD_TIMEOUT_MS,
  RpcError,
  type FindParams,
  type FindResult,
  type AmbiguousTargetData,
  type CountParams,
  type CountResult,
  type HistoryParams,
  isFindQuery,
  type ListedTab,
  type NavigateParams,
  isSnapshotDepth,
  isTarget,
  type SessionRef,
  type SnapshotParams,
  type SnapshotResult,
  type TabInfo,
  type TabInfoParams,
  type TabListParams,
  type TabListResult,
  type TabParams,
  type TextParams,
  type TextResult,
  type ValueParams,
  type ValueResult,
} from "@quickbrownfox/protocol";
import type { Consent } from "./consent.ts";
import type { PageAnswer, PageEngine } from "./snapshot/content.ts";
import { groupTitle } from "./group-title.ts";
import { decide, isAgentTab, type Decision, type PolicyRequest, type SessionFacts, type TabFacts } from "./policy.ts";

/** The most page text one `page.text` call returns. */
export const MAX_TEXT_CHARS = 20_000;
/** The most Snapshot text one `page.snapshot` call returns. */
export const MAX_SNAPSHOT_CHARS = 20_000;
/** The most matches one `page.find` call shows… */
export const MAX_FIND_MATCHES = 100;
/** …and the most characters of outline lines. */
export const MAX_FIND_CHARS = 20_000;
/** The most of a field's text one `page.value` call returns. */
export const MAX_VALUE_CHARS = 20_000;

/** How long `back` and `forward` wait for a navigation to start before saying there is none. */
const HISTORY_START_MS = 2_000;

/** A policy request, with the tab as the WebExtension API gives it; `check` fills in the facts. */
type PolicyCheck =
  | Extract<PolicyRequest, { action: "navigate" }>
  | { action: Exclude<PolicyRequest["action"], "navigate">; tab: browser.tabs.Tab };

export class AgentTabs {
  /** Each live Session's agent tab group. Sessions live only as long as the Daemon's link. */
  private readonly groups = new Map<string, number>();
  /**
   * Every agent tab group this extension made since it started, and the App it was made for.
   * Only these are ever adopted: never a group the user made, whatever its title.
   */
  private readonly made = new Map<number, string>();
  /** Settles when the agent tab being opened, if any, is in its group. */
  private opening: Promise<unknown> = Promise.resolve();

  constructor(private readonly consent: Consent) {}

  /**
   * The Session has ended: a later Session of its App may adopt its group.
   * Queued after any agent tab being opened, so that opening cannot claim the group again.
   */
  endSession(session: SessionRef): Promise<void> {
    const ended = this.opening.then(() => void this.groups.delete(session.id));
    this.opening = ended;
    return ended;
  }

  /** The Daemon's link dropped, and every Session with it. */
  endAllSessions(): void {
    this.groups.clear();
  }

  async navigate({ session, tabId, url }: NavigateParams): Promise<TabInfo> {
    enforce(await this.check(session, { action: "navigate", url }));
    // Reuse the current tab only while it is still one of this Session's agent tabs: once the
    // user drags it out of the group, or the extension restarts, goto opens a new one.
    // Leaving a page is not acting on it, so an agent tab on a Blocked site is reused too.
    const existing = tabId === undefined ? undefined : await getTab(tabId);
    const reusable = existing && isAgentTab(await this.sessionFacts(session), tabFacts(existing));
    const tab = reusable ? existing : await this.openAgentTab(session);
    await loadAfter(tab.id!, () => browser.tabs.update(tab.id!, { url }));
    return this.landedOn(session, tab.id!);
  }

  async history({ session, tabId, action }: HistoryParams): Promise<TabInfo> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "act", tab }));
    try {
      await loadAfter(
        tabId,
        () =>
          action === "back"
            ? browser.tabs.goBack(tabId)
            : action === "forward"
              ? browser.tabs.goForward(tabId)
              : browser.tabs.reload(tabId),
        action === "reload" ? undefined : HISTORY_START_MS,
      );
    } catch (error) {
      if (error instanceof NotStarted) {
        throw new RpcError(ErrorCodes.noHistory, `there is no page to go ${action} to.`);
      }
      throw error;
    }
    return this.landedOn(session, tabId);
  }

  /**
   * The page a navigation ended on, if the policy lets the agent read its URL and title.
   * A redirect, or a step back or forward, may land on a Site the user blocked.
   */
  private async landedOn(session: SessionRef, tabId: number): Promise<TabInfo> {
    enforce(await this.check(session, { action: "read-tab-info", tab: await requireTab(tabId) }));
    return readTabInfo(tabId);
  }

  async tabInfo({ session, tabId }: TabInfoParams): Promise<TabInfo> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "read-tab-info", tab }));
    return readTabInfo(tabId);
  }

  /**
   * Every tab an agent may know of, in tab strip order. A user tab without Read
   * consent shows only its Site, and one on a page QuickBrownFox never reads
   * is left out. Listing asks the user for nothing.
   */
  async list({ session, tabId }: TabListParams): Promise<TabListResult> {
    const candidates =
      tabId === undefined ? await browser.tabs.query({}) : [await getTab(tabId)].filter((t) => t !== undefined);
    // Asks `decide` directly, not through `check`: a refusal here must not become a consent request.
    const state = await this.consent.state();
    const sessionFacts = await this.sessionFacts(session);
    const frontWindow = (await browser.windows.getLastFocused()).id;
    const tabs: ListedTab[] = [];
    for (const tab of candidates) {
      const facts = tabFacts(tab);
      const decision = decide(state, { action: "read-tab-info", session: sessionFacts, tab: facts });
      if (decision.allow) {
        tabs.push({
          kind: "full",
          tabId: tab.id!,
          agent: isAgentTab(sessionFacts, facts),
          inFront: tab.active && tab.windowId === frontWindow,
          url: tab.url ?? "",
          title: tab.title ?? "",
        });
      } else if (decision.site !== undefined) {
        tabs.push({ kind: "site", tabId: tab.id!, site: decision.site });
      }
    }
    return { tabs };
  }

  /** Close one of the Session's agent tabs. Firefox removes the group with its last tab. */
  async close({ session, tabId }: TabParams): Promise<void> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "close", tab }));
    await browser.tabs.remove(tabId);
  }

  /** The visible text of the page or of one element, under Read consent for its Site, cut at MAX_TEXT_CHARS. */
  async text({ session, tabId, target }: TextParams): Promise<TextResult> {
    if (target !== undefined) checkTarget(target);
    const text = answered(await this.readPage(session, tabId, "text", target));
    return capText(text, MAX_TEXT_CHARS);
  }

  /** How many elements a target matches, under Read consent for its Site. */
  async count({ session, tabId, target }: CountParams): Promise<CountResult> {
    checkTarget(target);
    return { count: answered(await this.readPage(session, tabId, "count", target)) };
  }

  /** A form field's value, under Read consent for its Site, its text cut at MAX_VALUE_CHARS. */
  async value({ session, tabId, target }: ValueParams): Promise<ValueResult> {
    checkTarget(target);
    const value = answered(await this.readPage(session, tabId, "value", target));
    if (value.kind === "text") return { kind: "text", ...capText(value.text, MAX_VALUE_CHARS) };
    if (value.kind === "options") return capOptions(value.selected, MAX_VALUE_CHARS);
    return value;
  }

  /**
   * A Snapshot of the page's top frame, under Read consent for its Site, cut at
   * MAX_SNAPSHOT_CHARS. The engine and its Ref registry live in the page.
   */
  async snapshot({ session, tabId, interactive, depth }: SnapshotParams): Promise<SnapshotResult> {
    const options = { interactive: interactive === true, ...(isSnapshotDepth(depth) ? { depth } : {}) };
    const { text, document } = await this.readPage(session, tabId, "snapshot", options);
    return { ...capText(text, MAX_SNAPSHOT_CHARS), document };
  }

  /**
   * The visible elements whose accessible name or text holds the query, as
   * outline lines with Refs, under Read consent for its Site. At most
   * MAX_FIND_MATCHES lines and MAX_FIND_CHARS characters are shown.
   */
  async find({ session, tabId, query }: FindParams): Promise<FindResult> {
    if (!isFindQuery(query)) throw new RpcError(ErrorCodes.refused, "find needs some text to look for, at most 1,000 characters.");
    const found = await this.readPage(session, tabId, "find", { query, max: MAX_FIND_MATCHES });
    const lines: string[] = [];
    let length = 0;
    for (const line of found.lines) {
      length += line.length + 1;
      if (length > MAX_FIND_CHARS) break;
      lines.push(line);
    }
    return { lines, total: found.total, document: found.document };
  }

  /**
   * Calls the page engine's `method` with `arg` in the tab's top frame, under
   * Read consent for its Site, and returns its answer. Reads only the document
   * the policy allowed: if the tab moved on since, it refuses rather than read the new page.
   */
  private async readPage<M extends keyof PageEngine>(
    session: SessionRef,
    tabId: number,
    method: M,
    arg: Parameters<PageEngine[M]>[0],
  ): Promise<ReturnType<PageEngine[M]>> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "read", tab }));
    await browser.tabs.executeScript(tabId, { file: "/snapshot.js", runAt: "document_idle" });
    const [result] = await browser.tabs.executeScript(tabId, {
      code: `location.href === ${JSON.stringify(tab.url)} && typeof qbfPage === "object" ? { answer: qbfPage[${JSON.stringify(method)}](${arg === undefined ? "" : JSON.stringify(arg)}) } : null`,
      runAt: "document_idle",
    });
    if (typeof result !== "object" || result === null) {
      throw new RpcError(ErrorCodes.navigationFailed, "the page changed while it was being read. Try again.");
    }
    return (result as { answer: ReturnType<PageEngine[M]> }).answer;
  }

  /**
   * Ask the policy, from the current consent and the Session's agent tab group.
   * A refusal for want of consent is shown to the user as a request.
   */
  private async check(session: SessionRef, request: PolicyCheck): Promise<Decision> {
    const facts = await this.sessionFacts(session);
    const decision = decide(
      await this.consent.state(),
      "tab" in request ? { ...request, session: facts, tab: tabFacts(request.tab) } : request,
    );
    // Only a Site the user could allow becomes a request: never a Blocked one.
    if (!decision.allow && decision.code === ErrorCodes.noConsent && decision.site !== undefined) {
      await this.consent.request(decision.site, session.app);
    }
    return decision;
  }

  private async sessionFacts(session: SessionRef): Promise<SessionFacts> {
    const groupId = await this.liveGroup(session);
    return groupId === undefined ? {} : { groupId };
  }

  /** The Session's group, if the user hasn't closed it. */
  private async liveGroup(session: SessionRef): Promise<number | undefined> {
    const groupId = this.groups.get(session.id);
    if (groupId === undefined) return undefined;
    try {
      await browser.tabGroups.get(groupId);
      return groupId;
    } catch {
      this.groups.delete(session.id);
      this.made.delete(groupId);
      return undefined;
    }
  }

  /**
   * A group this extension made for the Session's App that no live Session owns
   * and the user hasn't closed, oldest first, for the Session to adopt.
   */
  private async adoptableGroup(session: SessionRef): Promise<number | undefined> {
    const owned = new Set(this.groups.values());
    for (const [groupId, app] of this.made) {
      if (app !== session.app || owned.has(groupId)) continue;
      try {
        await browser.tabGroups.get(groupId);
        return groupId;
      } catch {
        this.made.delete(groupId);
      }
    }
    return undefined;
  }

  /**
   * A new background tab in the Session's agent tab group. A Session without one
   * adopts a group its App left behind, or else a new group is made.
   * One at a time: two Sessions of one App must not both take the same group title,
   * and two calls of one Session must not each make a group.
   */
  private openAgentTab(session: SessionRef): Promise<browser.tabs.Tab> {
    const opened = this.opening.then(() => this.openAgentTabNow(session));
    this.opening = opened.catch(() => {});
    return opened;
  }

  private async openAgentTabNow(session: SessionRef): Promise<browser.tabs.Tab> {
    let groupId = await this.liveGroup(session);
    if (groupId === undefined) {
      groupId = await this.adoptableGroup(session);
      if (groupId !== undefined) this.groups.set(session.id, groupId);
    }
    const windowId = groupId === undefined ? undefined : (await browser.tabGroups.get(groupId)).windowId;
    const tab = await browser.tabs.create({ url: "about:blank", active: false, ...(windowId ? { windowId } : {}) });
    if (groupId !== undefined) {
      await browser.tabs.group({ tabIds: [tab.id!], groupId });
    } else {
      const created = await browser.tabs.group({ tabIds: [tab.id!], createProperties: { windowId: tab.windowId } });
      const titles = (await browser.tabGroups.query({})).map((g) => g.title ?? "");
      await browser.tabGroups.update(created, { title: groupTitle(session.app, titles) });
      this.groups.set(session.id, created);
      this.made.set(created, session.app);
    }
    return browser.tabs.get(tab.id!);
  }
}

/** The page engine's answer, or the error for a target it could not use. */
function answered<T>(answer: PageAnswer<T>): T {
  if ("ok" in answer) return answer.ok;
  const { target } = answer;
  switch (answer.failed) {
    case "gone":
      throw new RpcError(ErrorCodes.staleRef, `${target} is gone; take a new snapshot.`);
    case "unknown":
      throw new RpcError(ErrorCodes.unknownRef, `${target} is not a Ref on this page. Run \`snapshot\` to see the elements and their Refs.`);
    case "no-match":
      throw new RpcError(ErrorCodes.noMatch, `nothing matches ${target}. Run \`snapshot\` to see the elements on the page.`);
    case "bad-selector":
      throw new RpcError(ErrorCodes.badTarget, `Firefox rejects ${target} as a CSS selector. Run \`help targets\` for the ways to name an element.`);
    case "several": {
      const left = answer.count - answer.matches.length;
      const lines = [
        `${target} matches ${answer.count.toLocaleString("en-US")} elements. Name the one you mean by its Ref, or make the target more precise:`,
        ...answer.matches,
        ...(left > 0 ? [`[${left.toLocaleString("en-US")} more not shown]`] : []),
      ];
      const data: AmbiguousTargetData = { document: answer.document };
      throw new RpcError(ErrorCodes.ambiguousTarget, lines.join("\n"), data);
    }
    case "secret":
      throw new RpcError(ErrorCodes.refused, `${target} is ${answer.what}: QuickBrownFox never reads its value. Don't ask the user for it.`);
    case "no-value":
      throw new RpcError(
        ErrorCodes.noValue,
        `${target} holds no value: get value reads textboxes, textareas, selects, checkboxes and radios. Use \`get text ${target}\` for its text.`,
      );
  }
}

function enforce(decision: Decision): void {
  if (!decision.allow) throw new RpcError(decision.code, decision.message);
}

function tabFacts(tab: browser.tabs.Tab): TabFacts {
  return { url: tab.url ?? "about:blank", ...(tab.groupId !== undefined && tab.groupId !== -1 ? { groupId: tab.groupId } : {}) };
}

async function getTab(tabId: number): Promise<browser.tabs.Tab | undefined> {
  try {
    return await browser.tabs.get(tabId);
  } catch {
    return undefined;
  }
}

async function requireTab(tabId: number): Promise<browser.tabs.Tab> {
  const tab = await getTab(tabId);
  if (!tab) throw new RpcError(ErrorCodes.tabClosed, "the tab was closed. Run `goto <url>` to open a new agent tab.");
  return tab;
}

async function readTabInfo(tabId: number): Promise<TabInfo> {
  const tab = await requireTab(tabId);
  return { tabId, url: tab.url ?? "", title: tab.title ?? "" };
}

/** A select's chosen options, as many as fit in `max` characters, and how many were left out. */
function capOptions(selected: string[], max: number): ValueResult {
  const kept: string[] = [];
  let length = 0;
  for (const option of selected) {
    length += option.length + 1;
    if (length > max) break;
    kept.push(option);
  }
  return { kind: "options", selected: kept, cut: selected.length - kept.length };
}

/** Refuses a target that is not well formed, before the page is asked. */
function checkTarget(target: unknown): void {
  if (!isTarget(target)) throw new RpcError(ErrorCodes.refused, "the target is not well formed. Run `help targets` for the ways to name an element.");
}

/** `text`, cut at `max` characters if longer, and how much was cut. */
function capText(text: string, max: number): TextResult {
  const kept = text.length > max ? cutText(text, max) : text;
  return { text: kept, cut: text.length - kept.length };
}

/** The start of `text`, ending at a line break if one is near, and never inside a surrogate pair. */
function cutText(text: string, max: number): string {
  let end = max;
  const lineEnd = text.lastIndexOf("\n", max);
  if (lineEnd > max / 2) end = lineEnd;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end--;
  return text.slice(0, end);
}

class NotStarted extends Error {}

/** Start a navigation with `start` and wait for the page it loads. */
async function loadAfter(tabId: number, start: () => Promise<unknown>, startWithinMs?: number): Promise<void> {
  const loaded = waitForLoad(tabId, startWithinMs);
  try {
    await start();
  } catch (error) {
    loaded.cancel();
    throw error;
  }
  await loaded.done;
}

/** NS_BINDING_ABORTED, as webNavigation reports it. */
const ABORTED = ["Error code 2152398850", "NS_BINDING_ABORTED"];

/**
 * Waits for the next page load in a tab's top frame: a full load, or a
 * same-document navigation (a `#fragment` or `history.pushState`).
 * Listen before starting the navigation, so no event is missed.
 * With `startWithinMs`, fails with NotStarted if no navigation begins in time.
 */
function waitForLoad(tabId: number, startWithinMs?: number): { done: Promise<void>; cancel(): void } {
  const nav = browser.webNavigation;
  let settle!: (error?: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    settle = (error) => (error ? reject(error) : resolve());
  });
  done.catch(() => {});

  // Only this tab's top frame counts. A new agent tab starts on about:blank,
  // and that page's own load is not the one we wait for.
  const isOurLoad = (d: { tabId: number; frameId: number; url: string }) =>
    d.tabId === tabId && d.frameId === 0 && d.url !== "about:blank";
  const onStart = (d: { tabId: number; frameId: number; url: string }) => {
    if (isOurLoad(d)) clearTimeout(startTimer);
  };
  const onDone = (d: { tabId: number; frameId: number; url: string }) => {
    if (isOurLoad(d)) finish();
  };
  const onError = (d: { tabId: number; frameId: number; url: string; error?: string }) => {
    // An aborted load is often restarted at once, for example in another content
    // process. If it really stopped, the load timeout reports it.
    if (isOurLoad(d) && !ABORTED.includes(d.error ?? "")) {
      finish(new RpcError(ErrorCodes.navigationFailed, `the page failed to load (${d.error ?? "unknown error"}): ${d.url}`));
    }
  };
  const onRemoved = (removed: number) => {
    if (removed === tabId) finish(new RpcError(ErrorCodes.tabClosed, "the tab was closed while its page was loading."));
  };

  const loadTimer = setTimeout(
    () =>
      finish(
        new RpcError(
          ErrorCodes.timeout,
          `the page did not finish loading within ${PAGE_LOAD_TIMEOUT_MS / 1000} s. It may still be loading.`,
        ),
      ),
    PAGE_LOAD_TIMEOUT_MS,
  );
  const startTimer =
    startWithinMs === undefined ? undefined : setTimeout(() => finish(new NotStarted()), startWithinMs);

  nav.onBeforeNavigate.addListener(onStart);
  nav.onCommitted.addListener(onStart);
  nav.onCompleted.addListener(onDone);
  nav.onReferenceFragmentUpdated.addListener(onDone);
  nav.onHistoryStateUpdated.addListener(onDone);
  nav.onErrorOccurred.addListener(onError);
  browser.tabs.onRemoved.addListener(onRemoved);

  function finish(error?: Error): void {
    clearTimeout(loadTimer);
    clearTimeout(startTimer);
    nav.onBeforeNavigate.removeListener(onStart);
    nav.onCommitted.removeListener(onStart);
    nav.onCompleted.removeListener(onDone);
    nav.onReferenceFragmentUpdated.removeListener(onDone);
    nav.onHistoryStateUpdated.removeListener(onDone);
    nav.onErrorOccurred.removeListener(onError);
    browser.tabs.onRemoved.removeListener(onRemoved);
    settle(error);
  }

  return { done, cancel: () => finish() };
}
