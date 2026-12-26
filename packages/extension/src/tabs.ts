/**
 * Tab primitives: agent tabs in each Session's agent tab group, navigation
 * that waits for the page to load, and reading a tab's URL and title.
 *
 * Every primitive asks the policy first and acts only on an `allow`. Closing
 * leftover groups is no agent's call but the user's, from the popup, and has
 * its own check: see `closeLeftovers`.
 */
import {
  ErrorCodes,
  PAGE_LOAD_TIMEOUT_MS,
  RpcError,
  type FindParams,
  type FindResult,
  type AmbiguousTargetData,
  type ActionResult,
  type BlockedPopup,
  type CheckParams,
  type ClickParams,
  type DragParams,
  isSelectOptions,
  isTypedText,
  MAX_TYPED_CHARS,
  type FillParams,
  type UploadParams,
  isUploadFiles,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_FILES,
  type TypeParams,
  type PressParams,
  parseKey,
  MAX_SELECT_OPTION_CHARS,
  MAX_SELECT_OPTIONS,
  type SelectParams,
  DEFAULT_WAIT_MS,
  isScrollPixels,
  isWaitMs,
  MAX_SCROLL_PIXELS,
  MAX_WAIT_MS,
  type ScrollParams,
  type ScrollResult,
  type ScreenshotParams,
  type ScreenshotResult,
  type WaitParams,
  type WaitResult,
  type CountParams,
  describeTarget,
  type LocatorTarget,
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
  type Target,
  type TabInfoParams,
  type TabListParams,
  type TabListResult,
  type TabParams,
  type TextParams,
  type TextPart,
  isReadOffset,
  type LinksParams,
  type LinksResult,
  type MarkdownParams,
  type MarkdownResult,
  type ValueParams,
  type ValueResult,
  DEFAULT_DOWNLOAD_MS,
  DOWNLOAD_START_MS,
  isDownloadMs,
  MAX_DOWNLOAD_MS,
  type DownloadParams,
  type DownloadResult,
  type EvalParams,
  type EvalResult,
  isEvalScript,
  MAX_EVAL_SCRIPT_CHARS,
  MAX_EVAL_RESULT_CHARS,
  MAX_EVAL_WAIT_MS,
} from "@quickbrownfox/protocol";
import { fromPage, startDownload, untilFinished, watchNewDownloads } from "./downloads.ts";
import type { AskedConsent, Consent } from "./consent.ts";
import { NoConsentError } from "./consent-wait.ts";
import {
  effectiveUrl,
  frameChain,
  MAX_FRAMES,
  nestFrameSnapshots,
  PageChanged,
  snapshotFrames,
  splitRef,
  type FrameFacts,
  type FrameIO,
  type FrameSnapshotOptions,
} from "./frames.ts";
import type { ActionSpec } from "./snapshot/actions.ts";
import type { FrameMatches, PageAnswer, PageEngine } from "./snapshot/content.ts";
import { groupTitle } from "./group-title.ts";
import { linksPart } from "./links.ts";
import { markdownPart } from "./markdown.ts";
import { capText, optionsPart, textPart } from "./parts.ts";
import { captureWithinCap, planCapture, type Region } from "./screenshot.ts";
import { decide, isAgentTab, siteOf, type Decision, type PolicyRequest, type PolicyState, type SessionFacts, type TabFacts } from "./policy.ts";
import type { FrameAccess, HookedFrame } from "./page-hooks.ts";
import { closeIfDownload, isOwnOrigin, isPopupEvent, loadAsLink, PopupWatch, type PopupOutcome, type Replaceable } from "./popups.ts";
import { ReferrerHeaders, referrerFor, sendReferrer } from "./referrer.ts";
import { ABORTED, onTabOpened, watchAction, type ActionWatch, type Observed, type OpenedTab } from "./side-effects.ts";

/** The most page text one `page.text` call returns. */
export const MAX_TEXT_CHARS = 20_000;
/** The most characters of links one `page.links` call returns, each written on its line. */
export const MAX_LINKS_CHARS = 20_000;
/** The most Markdown one `page.markdown` call returns. */
export const MAX_MARKDOWN_CHARS = 20_000;
/** The most Snapshot text one `page.snapshot` call returns. */
export const MAX_SNAPSHOT_CHARS = 20_000;
/** The most matches one `page.find` call shows… */
export const MAX_FIND_MATCHES = 100;
/** …and the most characters of outline lines. */
export const MAX_FIND_CHARS = 20_000;
/** The most of a field's text one `page.value` call returns. */
export const MAX_VALUE_CHARS = 20_000;

/**
 * How many matches a several-matches failure lists, across frames: the page
 * engine's MAX_MATCHES_LISTED. Not imported, as importing the engine would run it here.
 */
const MAX_MATCHES_LISTED = 10;
/** How long a frame other than the top one has to answer: one that is still loading is shown as its line alone. */
const FRAME_ANSWER_MS = 3_000;

/** How long an action waits for its element to become actionable, or for a locator to match, before it fails. */
export const ACTIONABLE_WAIT_MS = 3_000;
/** The pauses between an action's attempts, the last repeated until the wait is over. */
const ACTIONABLE_RETRY_MS = [20, 50, 100, 250, 500];
/** The failures an action waits out: the page may still be showing, enabling or uncovering the element. */
const WAITED_FOR = new Set(["hidden", "disabled", "covered", "outside", "no-match"]);
/** How long `back` and `forward` wait for a navigation to start before saying there is none. */
const HISTORY_START_MS = 2_000;

/** A policy request, with the tab as the WebExtension API gives it; `check` fills in the facts. */
type PolicyCheck =
  | Extract<PolicyRequest, { action: "navigate" }>
  | { action: Exclude<PolicyRequest["action"], "navigate" | "read-frame" | "interact-frame" | "download">; tab: browser.tabs.Tab }
  | { action: "download"; tab: browser.tabs.Tab; url: string }
  | { action: "read-frame" | "interact-frame"; tab: browser.tabs.Tab; frame: { url: string } };

/** What the policy decided. A refusal for want of consent has the request it became, and the URL of the page it was about. */
type Checked = Decision & { request?: { asked: AskedConsent; pageUrl: string } };

/** What a target is used for: reading it needs Read consent, acting on it Interact consent and an agent tab. */
type TargetUse = "read" | "interact";

interface OpenAgentTabOptions {
  /** The tab whose page asked for the new one, if one did: closing the new tab goes back to it. */
  opener?: browser.tabs.Tab | undefined;
  /** Gets the tab as soon as it is open, before it is in the group: that may still fail. */
  onOpened?: (tab: browser.tabs.Tab) => void;
}

/** An agent tab group that no live Session owns, as the popup lists it. */
export interface LeftoverGroup {
  id: number;
  /** The App whose Session left it. */
  app: string;
  /** What the tab strip calls the group. Only shown: a group is never recognized by it. */
  title: string;
  /** The tabs in it that agents opened: those Close closes. */
  tabIds: number[];
  /** The tabs the user put in it. Close moves them out of the group and leaves them open. */
  keptTabIds: number[];
}

/** An agent tab group this extension made. */
interface MadeGroup {
  /** The App it was made for. */
  app: string;
  /**
   * The tabs that agents, or pages in those tabs, opened in it, and that never left it since.
   * Any other tab in the group is there because the user put it there, or opened it from such a tab.
   */
  opened: Set<number>;
  /**
   * The Session that had the group when the Daemon's link dropped. It may live on in the
   * Daemon, so the group is no leftover until it is known to have ended.
   */
  maybeOwner?: string;
}

export class AgentTabs {
  /** Each live Session's agent tab group. Sessions live only as long as the Daemon's link. */
  private readonly groups = new Map<string, number>();
  /**
   * Every agent tab group this extension made since it started.
   * Only these are ever adopted, or closed as leftovers: never a group the user made, whatever its title.
   */
  private readonly made = new Map<number, MadeGroup>();
  /**
   * Each live Session's agent tabs: every open tab that has been in its group.
   * One that has left the group was taken over by the user.
   */
  private readonly agentTabIds = new Map<string, Set<number>>();
  /** Each live Session's tabs in popup windows that its agent tabs opened: they cannot join a group. */
  private readonly popupTabIds = new Map<string, Set<number>>();
  /** Tabs a page opened from an agent tab, until they are in their group. */
  private readonly joining = new Map<number, Promise<void>>();
  /** The ids of the Sessions that have ended: none of them gets another tab, even from a call still running. */
  private readonly ended = new Set<string>();
  /** Settles when the agent tab being opened, if any, is in its group. */
  private opening: Promise<unknown> = Promise.resolve();
  /** The windows each tab's page asks for because of the agent's last action in it. */
  private readonly popups = new Map<number, PopupWatch>();
  /** The tabs opened for each tab's links that name their window, by that name: the next such link reuses its tab. */
  private readonly named = new Map<number, Map<string, number>>();
  private readonly referrerHeaders = new ReferrerHeaders((tabId) => [...this.agentTabIds.values()].some((tabs) => tabs.has(tabId)));
  /** The tab each goto uses, by the goto's params, from the moment it has one: known even once it has failed. */
  private readonly gotoTabs = new WeakMap<NavigateParams, browser.tabs.Tab>();
  /** The frame of each tab that the last action that moves focus was sent to. */
  private readonly focusSentTo = new Map<number, number>();

  /**
   * `hooksSettled` resolves once the page events that have arrived are handled.
   * `leftoversChanged` is called when `leftovers` may give another answer.
   * `adopted` is called with the tabs a Session takes over with a group: agent tabs again, though none changed its group.
   */
  constructor(
    private readonly consent: Consent,
    private readonly hooksSettled: () => Promise<void>,
    private readonly leftoversChanged: () => void,
    private readonly adopted: (tabIds: number[]) => void,
  ) {
    onTabOpened((opened) => this.joinOpenerGroup(opened));
    browser.tabs.onRemoved.addListener((tabId) => {
      for (const tabs of [...this.agentTabIds.values(), ...this.popupTabIds.values()]) tabs.delete(tabId);
      this.named.delete(tabId);
      this.focusSentTo.delete(tabId);
      this.forgetPopups(tabId);
      for (const { opened } of this.made.values()) opened.delete(tabId);
      if (this.made.size > 0) this.leftoversChanged();
    });
    browser.tabs.onUpdated.addListener((tabId) => void this.forgetTakenOver(tabId), { properties: ["groupId"] });
  }

  /** A tab joined or left a group. One the user took out of an agent tab group is theirs, even if they put it back. */
  private async forgetTakenOver(tabId: number): Promise<void> {
    // Where the tab is now, not where the event says: a group that moves to another window leaves and joins again.
    const tab = await getTab(tabId);
    for (const [groupId, { opened }] of this.made) if (tab?.groupId !== groupId) opened.delete(tabId);
    this.leftoversChanged();
  }

  /** A frame reports that Firefox blocked a window its page asked for: it counts only if an agent's action there set it off. */
  popupBlocked(frame: HookedFrame, event: unknown): void {
    if (isPopupEvent(event)) this.popups.get(frame.tabId)?.add(frame, event);
  }

  /**
   * A tab that a page opened from an agent tab (a link with a target,
   * `window.open`, a sign-in popup) joins that tab's group, so the agent can
   * finish what it started there. A tab opened from any other tab stays the user's.
   * Queued like opening an agent tab, so an ending Session cannot lose it.
   */
  private joinOpenerGroup({ sourceTabId, tabId }: OpenedTab): void {
    const joined = (async () => {
      // Most tabs are opened from the user's own tabs: those need no wait in the queue.
      if (this.openerSession(await getTab(sourceTabId)) === undefined) return;
      const join = this.opening.then(async () => {
        // Asked again in the queue: the Session may have ended while this waited.
        const sessionId = this.openerSession(await getTab(sourceTabId));
        const groupId = sessionId === undefined ? undefined : this.groups.get(sessionId);
        const opened = await getTab(tabId);
        if (sessionId === undefined || groupId === undefined || opened === undefined) return;
        const made = this.made.get(groupId);
        // A tab opened from one that the user put in the group is the user's too.
        const byAgent = made?.opened.has(sourceTabId) || this.popupTabIds.get(sessionId)?.has(sourceTabId);
        if ((await browser.windows.get(opened.windowId!)).type === "popup") {
          // Moving it to the group's window would end the popup, and with it the flow it is for.
          this.popupTabIds.set(sessionId, (this.popupTabIds.get(sessionId) ?? new Set()).add(tabId));
        } else {
          // Firefox moves the tab into the group's window, if it opened in another.
          await browser.tabs.group({ tabIds: [tabId], groupId });
          if (byAgent) made?.opened.add(tabId);
        }
        this.agentTabIds.get(sessionId)?.add(tabId);
      });
      this.opening = join.catch(() => {});
      await join;
    })().catch((error: unknown) => console.warn("QuickBrownFox could not make an opened tab an agent tab", error));
    // Set before any action's watch hears of the tab: this listener was added first, when AgentTabs was made.
    this.joining.set(tabId, joined);
    void joined.then(() => this.joining.delete(tabId));
  }

  /** The live Session whose agent tab `source` is, if it is one: in its group, or a popup one of them opened. */
  private openerSession(source: browser.tabs.Tab | undefined): string | undefined {
    if (source === undefined) return undefined;
    for (const [sessionId, groupId] of this.groups) {
      if (source.groupId === groupId || this.popupTabIds.get(sessionId)?.has(source.id!)) return sessionId;
    }
    return undefined;
  }

  /**
   * The Session has ended: a later Session of its App may adopt its group.
   * Queued after any agent tab being opened, so that opening cannot claim the group again.
   */
  endSession(session: SessionRef): Promise<void> {
    this.ended.add(session.id);
    const ended = this.opening.then(async () => {
      for (const tabId of this.agentTabIds.get(session.id) ?? []) this.forgetPopups(tabId);
      this.groups.delete(session.id);
      this.agentTabIds.delete(session.id);
      this.popupTabIds.delete(session.id);
      for (const made of this.made.values()) if (made.maybeOwner === session.id) delete made.maybeOwner;
      this.leftoversChanged();
      await this.consent.endSession(session.id);
    });
    this.opening = ended;
    return ended;
  }

  /** The Daemon's link dropped, and every Session with it, as far as this extension can tell. */
  endAllSessions(): void {
    for (const tabId of [...this.popups.keys()]) this.forgetPopups(tabId);
    const forget = () => {
      for (const [sessionId, groupId] of this.groups) {
        const made = this.made.get(groupId);
        if (made !== undefined) made.maybeOwner = sessionId;
      }
      this.groups.clear();
      this.agentTabIds.clear();
      this.popupTabIds.clear();
      this.leftoversChanged();
    };
    forget();
    // Again after any agent tab being opened, which may have claimed a group meanwhile.
    this.opening = this.opening.then(forget);
    void this.consent.endAllSessions();
  }

  /** The groups that no live Session owns, of those this extension made since it started: never one the user made. */
  async leftovers(): Promise<LeftoverGroup[]> {
    const unowned = () => {
      const owned = new Set(this.groups.values());
      return [...this.made].filter(([id, { maybeOwner }]) => !owned.has(id) && maybeOwner === undefined);
    };
    // Mostly there is none, and the popup waits for this answer before it shows anything.
    if (unowned().length === 0) return [];
    const [open, groups] = await Promise.all([browser.tabs.query({}), browser.tabGroups.query({})]);
    return unowned()
      .map(([id, { app, opened }]) => {
        const inGroup = open.filter((t) => t.groupId === id).map((t) => t.id!);
        return {
          id,
          app,
          title: groups.find((g) => g.id === id)?.title ?? "",
          tabIds: inGroup.filter((tabId) => opened.has(tabId)),
          keptTabIds: inGroup.filter((tabId) => !opened.has(tabId)),
        };
      })
      .filter(({ tabIds }) => tabIds.length > 0);
  }

  /**
   * The user closes these tabs, which the popup listed. Only those that are in
   * a leftover group now: a Session may have adopted the group since. The tabs
   * the user put in the group are moved out first, and stay open.
   * Queued like opening an agent tab, so no Session adopts a group while it closes.
   */
  closeLeftovers(shown: number[]): Promise<void> {
    const closed = this.opening.then(async () => {
      for (const { id } of await this.leftovers()) {
        // Looked up afresh for each group: the user may move a tab while another group closes.
        const group = (await this.leftovers()).find((g) => g.id === id);
        const closing = group?.tabIds.filter((tabId) => shown.includes(tabId)) ?? [];
        if (group === undefined || closing.length === 0) continue;
        try {
          if (group.keptTabIds.length > 0) await browser.tabs.ungroup(group.keptTabIds);
          await browser.tabs.remove(closing);
        } catch (error) {
          // As when the user closed one of the tabs just now. What is left stays in the list.
          console.warn("QuickBrownFox could not close a leftover tab group", error);
        }
      }
    });
    this.opening = closed.catch(() => {});
    return closed;
  }

  /** Whether any live Session has agent tabs. */
  hasSessions(): boolean {
    return this.groups.size > 0;
  }

  /** Fails unless the Session may act on the tab: one of its agent tabs, under Interact consent for its Site. */
  async requireInteract({ session, tabId }: TabParams): Promise<void> {
    enforce(await this.check(session, { action: "interact", tab: await requireTab(tabId) }));
  }

  /**
   * What the policy lets the Session that owns the tab do in one of its
   * frames, at `url`, and so in every frame it sits in, asking the user for
   * nothing; undefined if the tab is no live Session's agent tab. For the page
   * hooks, whose frames say themselves what they show.
   */
  async frameAccess(tabId: number, frameId: number, url: string): Promise<FrameAccess | undefined> {
    const tab = await getTab(tabId);
    const sessionId = this.openerSession(tab);
    if (tab === undefined || sessionId === undefined) return undefined;
    const urls = frameId === 0 ? [] : await this.urlsAround(tabId, frameId, url);
    const session = await this.sessionFacts({ id: sessionId, app: "" });
    // Last, so that it is the user's latest word.
    const state = await this.consent.state();
    const facts = tabFacts(tab);
    const allowed = (action: "read" | "interact") =>
      frameId === 0
        ? decide(state, { action, session, tab: { ...facts, url } }).allow
        : urls !== undefined && urls.every((frameUrl) => decide(state, { action: `${action}-frame`, session, tab: facts, frame: { url: frameUrl } }).allow);
    return {
      session: sessionId,
      read: allowed("read"),
      interact: allowed("interact"),
      ...(siteOf(url) !== undefined ? { site: siteOf(url)! } : {}),
    };
  }

  /** `url`, which the frame shows, and those of the frames it sits in, below the top one. Undefined if one, or the tab, is gone. */
  private async urlsAround(tabId: number, frameId: number, url: string): Promise<string[] | undefined> {
    const frames = await allFrames(tabId).catch(() => undefined);
    const frame = frames?.get(frameId);
    const around = frames && frame && frameChain(frames, frame.parentFrameId);
    return around && [url, ...around];
  }

  async navigate(params: NavigateParams): Promise<TabInfo> {
    const { session, tabId, url } = params;
    enforce(await this.check(session, { action: "navigate", url }));
    // Reuse the current tab only while it is still one of this Session's agent tabs: once the
    // user drags it out of the group, or the extension restarts, goto opens a new one.
    // Leaving a page is not acting on it, so an agent tab on a Blocked site is reused too.
    const existing = tabId === undefined ? undefined : await getTab(tabId);
    const reusable = existing && isAgentTab(await this.sessionFacts(session), tabFacts(existing));
    if (reusable) this.gotoTabs.set(params, existing);
    const tab = reusable ? existing : await this.openAgentTab(session, { onOpened: (opened) => this.gotoTabs.set(params, opened) });
    // Ask again before loading: the user may have pressed Stop, or blocked the Site, meanwhile.
    enforce(await this.check(session, { action: "navigate", url }));
    await loadAfter(tab.id!, () => browser.tabs.update(tab.id!, { url }));
    return this.landedOn(session, tab.id!);
  }

  /**
   * Whether a goto, ended or failed, was in a private window: by the tab it
   * used or, if it failed before it had one, by where that tab would have been.
   * Undefined if that is no window of the Session's: a tab opens in Firefox's current one.
   */
  async gotoIsPrivate(params: NavigateParams): Promise<boolean | undefined> {
    // Stop fails a goto at once, while its tab may still be opening.
    await this.opening;
    const used = this.gotoTabs.get(params);
    if (used !== undefined) return used.incognito;
    const named = params.tabId === undefined ? undefined : await getTab(params.tabId);
    if (named?.incognito) return true;
    const groupId = (await this.liveGroup(params.session)) ?? (await this.adoptableGroup(params.session));
    if (groupId === undefined) return undefined;
    return (await browser.windows.get((await browser.tabGroups.get(groupId)).windowId)).incognito;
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
    const tabs = candidates.map((tab) => listedTab(state, sessionFacts, tab, frontWindow)).filter((t) => t !== undefined);
    return { tabs };
  }

  /** The tab, once the policy lets the Session read its page: under Read consent for its Site, user tabs included. */
  async requireRead(session: SessionRef, tabId: number): Promise<browser.tabs.Tab> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "read", tab }));
    return tab;
  }

  /**
   * For `console`: the tab, once it is some live Session's agent tab, where the page hooks
   * capture, and the policy lets this Session read its page. A user tab fails
   * before any consent is asked for.
   */
  async requireHookedRead(session: SessionRef, tabId: number): Promise<browser.tabs.Tab> {
    if (this.openerSession(await requireTab(tabId)) === undefined) {
      throw new RpcError(
        ErrorCodes.notAgentTab,
        `console works only in agent tabs: QuickBrownFox never hooks the user's own pages. Run \`goto <url>\` to open the page in an agent tab.`,
      );
    }
    return this.requireRead(session, tabId);
  }

  /**
   * Whether the Session may read a frame at `url` in the tab, under its own
   * Site's Read consent (ADR 0006). Asks the user for nothing: a frame's
   * requests are left out rather than turned into a consent request.
   */
  async mayReadFrame(session: SessionRef, tab: browser.tabs.Tab, url: string): Promise<boolean> {
    const request: PolicyRequest = { action: "read-frame", session: await this.sessionFacts(session), tab: tabFacts(tab), frame: { url } };
    return decide(await this.consent.state(), request).allow;
  }

  /** Close one of the Session's agent tabs. Firefox removes the group with its last tab. */
  async close({ session, tabId }: TabParams): Promise<void> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "close", tab }));
    await browser.tabs.remove(tabId);
  }

  /** The visible text of the page or of one element, from `offset` on, under Read consent for its Site, cut at MAX_TEXT_CHARS. */
  async text({ session, tabId, target, offset = 0 }: TextParams): Promise<TextPart> {
    if (target !== undefined) checkTarget(target);
    checkOffset(offset);
    const text = answered(
      target === undefined ? await this.readPage(session, tabId, "text", target) : await this.readTarget(session, tabId, target, "read", askFrame(tabId, "text")),
    );
    return textPart(text, offset, MAX_TEXT_CHARS);
  }

  /**
   * The links the page or one element shows, under Read consent for its Site,
   * from the same frames as `text`: from the `offset`th on, cut at
   * MAX_LINKS_CHARS, the secrets in URLs redacted.
   */
  async links({ session, tabId, target, offset = 0 }: LinksParams): Promise<LinksResult> {
    if (target !== undefined) checkTarget(target);
    checkOffset(offset);
    const read = answered(
      target === undefined ? await this.readPage(session, tabId, "links", target) : await this.readTarget(session, tabId, target, "read", askFrame(tabId, "links")),
    );
    return linksPart(read, offset, MAX_LINKS_CHARS);
  }

  /**
   * One element as Markdown, or the page's main part, or else the whole page,
   * under Read consent for its Site, from the same frames as `text`: from
   * `offset` on, cut at MAX_MARKDOWN_CHARS.
   */
  async markdown({ session, tabId, target, offset = 0 }: MarkdownParams): Promise<MarkdownResult> {
    if (target !== undefined) checkTarget(target);
    checkOffset(offset);
    const { text, ...about } = answered(
      target === undefined ? await this.readPage(session, tabId, "markdown", target) : await this.readTarget(session, tabId, target, "read", askFrame(tabId, "markdown")),
    );
    return { ...markdownPart(text, offset, MAX_MARKDOWN_CHARS), ...about };
  }

  /**
   * `page.eval`: runs the script in the page's own context in the tab's top
   * frame, and gives its result. Only while the user has `eval` on, as
   * `evalOn` says, then only in the Session's agent tabs under Interact consent.
   */
  async evaluate({ session, tabId, script }: EvalParams, evalOn: boolean): Promise<EvalResult> {
    if (!isEvalScript(script)) {
      throw new RpcError(ErrorCodes.refused, `eval takes a script of 1 to ${MAX_EVAL_SCRIPT_CHARS.toLocaleString("en-US")} characters.`);
    }
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "eval", tab }, evalOn));
    const arg = { script, waitMs: MAX_EVAL_WAIT_MS, max: MAX_EVAL_RESULT_CHARS };
    const answer = await runInFrame(tabId, 0, tab.url ?? "", "evaluate", arg, () => this.mayStillAct(session, tabId));
    // The page changed since the policy allowed it: the script never ran.
    if (answer === undefined) throw new RpcError(ErrorCodes.navigationFailed, new PageChanged().message);
    if ("ok" in answer) return answer.ok;
    if ("timedOut" in answer) {
      throw new RpcError(ErrorCodes.timeout, `the script's promise did not settle within ${MAX_EVAL_WAIT_MS / 1000} s.`);
    }
    if (/^EvalError: .*\bCSP\b/.test(answer.threw)) {
      throw new RpcError(ErrorCodes.scriptError, "the page's Content Security Policy forbids eval, so the script can't run on this page. Use the other commands here.");
    }
    throw new RpcError(ErrorCodes.scriptError, `the script threw ${answer.threw}`);
  }

  /**
   * An image of the tab's view, its whole page, or one element, under Read
   * consent for its Site, within the size caps. `tabs.captureTab` draws a
   * background tab without bringing it to the front, and draws parts of the
   * page out of view, so nothing scrolls. An element must be in the top frame.
   */
  async screenshot({ session, tabId, target, full }: ScreenshotParams): Promise<ScreenshotResult> {
    if (target !== undefined) checkTarget(target);
    const inFrame = () =>
      new RpcError(
        ErrorCodes.wrongElement,
        `${describeTarget(target!)} is inside a frame, and screenshot draws elements of the top frame only. Take a screenshot of the frame's iframe element instead.`,
      );
    // A frame's Ref is refused before its frame's consent is asked for: it could not be used.
    if (target?.kind === "ref" && splitRef(target.ref).frame !== undefined) throw inFrame();
    const { url } = await requireTab(tabId);
    const answer =
      target === undefined
        ? await this.readPage(session, tabId, "region", { full: full === true })
        : await this.readTarget(session, tabId, target, "read", (frame, t) => {
            if (frame.frameId !== 0) throw inFrame();
            return runInFrame(tabId, 0, frame.url, "region", { target: t });
          });
    if ("failed" in answer && answer.failed === "hidden") {
      throw new RpcError(ErrorCodes.notVisible, `${answer.target} is not visible, so there is nothing to draw. Run \`snapshot\` to see what the page shows now.`);
    }
    const region: Region = answered(answer);
    const plan = planCapture(region);
    const image = await captureWithinCap((options) => browser.tabs.captureTab(tabId, options), plan);
    // Never send an image of a page other than the one measured, or one the agent may not read now.
    const after = await requireTab(tabId);
    if (after.url !== url) throw pageChanged();
    enforce(await this.check(session, { action: "read", tab: after }));
    const askedHeight = Math.ceil(region.y + region.height) - plan.rect.y;
    return { ...image, asked: { width: plan.rect.width, height: askedHeight }, ...(plan.cutAt !== undefined ? { cutAt: plan.cutAt } : {}) };
  }

  /** How many elements a target matches, under Read consent for its Site. */
  async count({ session, tabId, target }: CountParams): Promise<CountResult> {
    checkTarget(target);
    if (target.kind === "ref") return { count: answered(await this.readTarget(session, tabId, target, "read", askFrame(tabId, "count"))) };
    // A locator's matches add up across the frames.
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "read", tab }));
    const matched = await this.matchLocator(session, tab, target);
    if ("failed" in matched) return { count: answered<number>(matched) };
    return { count: matched.found.reduce((sum, f) => sum + f.count, 0) };
  }

  /** A form field's value, under Read consent for its Site, its text or chosen options from `offset` on, cut at MAX_VALUE_CHARS. */
  async value({ session, tabId, target, offset = 0 }: ValueParams): Promise<ValueResult> {
    checkTarget(target);
    checkOffset(offset);
    const value = answered(await this.readTarget(session, tabId, target, "read", askFrame(tabId, "value")));
    if (value.kind === "text") return { kind: "text", ...textPart(value.text, offset, MAX_VALUE_CHARS) };
    if (value.kind === "options") return { kind: "options", ...optionsPart(value.selected, offset, MAX_VALUE_CHARS) };
    return value;
  }

  /**
   * A Snapshot of the page, under Read consent for its Site, with each
   * readable frame's own Snapshot under its iframe's line, cut at
   * MAX_SNAPSHOT_CHARS. The engine and its Ref registries live in the frames.
   */
  async snapshot({ session, tabId, interactive, depth, target }: SnapshotParams): Promise<SnapshotResult> {
    const options = { interactive: interactive === true, ...(isSnapshotDepth(depth) ? { depth } : {}) };
    if (target !== undefined) checkTarget(target);
    try {
      if (target !== undefined) return await this.scopedSnapshot(session, tabId, target, options);
      const tab = await requireTab(tabId);
      enforce(await this.check(session, { action: "read", tab }));
      const topUrl = tab.url ?? "";
      const page = await snapshotFrames(this.frameIO(session, tab), topUrl, options);
      return { ...capText(page.text, MAX_SNAPSHOT_CHARS), document: page.document, frames: page.frames };
    } catch (error) {
      if (error instanceof PageChanged) throw new RpcError(ErrorCodes.navigationFailed, error.message);
      throw error;
    }
  }

  /**
   * A Snapshot of the target's subtree, starting with its own line, in
   * whichever frame holds it, with the frames inside it nested as in a full
   * Snapshot, each under its own consent. Its Refs are the frames' own, the
   * same as a full Snapshot's.
   */
  private async scopedSnapshot(
    session: SessionRef,
    tabId: number,
    target: Target,
    options: FrameSnapshotOptions,
  ): Promise<SnapshotResult> {
    const { frame, snapshot } = answered(
      await this.readTarget(session, tabId, target, "read", async (frame, t) => {
        const own = await runInFrame(tabId, frame.frameId, frame.url, "scopedSnapshot", { ...options, target: t, prefix: frame.prefix });
        return own === undefined || !("ok" in own) ? own : { ok: { frame, snapshot: own.ok } };
      }),
    );
    const { tab } = frame;
    const topUrl = tab.url ?? "";
    const siteUrl = frame.frameId === 0 ? topUrl : (effectiveUrl(await allFrames(tabId), frame.frameId) ?? frame.url);
    const nested = await nestFrameSnapshots(this.frameIO(session, tab), topUrl, snapshot, siteUrl, options);
    const document = frame.frameId === 0 ? snapshot.document : await runInFrame(tabId, 0, topUrl, "documentId", undefined);
    if (document === undefined) throw new PageChanged();
    const frames = frame.prefix === "" ? nested.frames : { [frame.prefix]: snapshot.document, ...nested.frames };
    return { ...capText(nested.text, MAX_SNAPSHOT_CHARS), document, frames };
  }

  /** How `snapshotFrames` reads the tab's frames for the Session. */
  private frameIO(session: SessionRef, tab: browser.tabs.Tab): FrameIO {
    const tabId = tab.id!;
    const topUrl = tab.url ?? "";
    return {
      // The Snapshot shows a refused frame's line, so a frame the user could allow becomes a request.
      decide: (frameUrl) => this.check(session, { action: "read-frame", tab, frame: { url: frameUrl } }),
      frames: () => allFrames(tabId),
      snapshot: (frameId, url, frameOptions) => runInFrame(tabId, frameId, url, "snapshot", frameOptions),
      prefixes: async (frameIds) => {
        const numbers = await runInFrame(tabId, 0, topUrl, "frameNumbers", frameIds);
        if (numbers === undefined) throw new PageChanged();
        return numbers;
      },
    };
  }

  /**
   * The visible elements whose accessible name or text holds the query, as
   * outline lines with Refs, under Read consent for its Site. At most
   * MAX_FIND_MATCHES lines and MAX_FIND_CHARS characters are shown.
   */
  async find({ session, tabId, query }: FindParams): Promise<FindResult> {
    if (!isFindQuery(query)) throw new RpcError(ErrorCodes.refused, "find needs some text to look for, at most 1,000 characters.");
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "read", tab }));
    const topUrl = tab.url ?? "";
    const top = await runInFrame(tabId, 0, topUrl, "find", { query, max: MAX_FIND_MATCHES });
    if (top === undefined) throw new RpcError(ErrorCodes.navigationFailed, new PageChanged().message);
    // Then every frame the Snapshot would read, each with its own Refs.
    const inFrames = await Promise.all(
      (await this.readableFrames(session, tab)).map(async ({ frameId, url, prefix }) => {
        const found = await runInFrame(tabId, frameId, url, "find", { query, max: MAX_FIND_MATCHES, prefix });
        return found === undefined ? undefined : { prefix, ...found };
      }),
    );
    const lines: string[] = [];
    const frames: Record<string, string> = {};
    let total = top.total;
    let length = 0;
    let full = false;
    const show = (found: { lines: string[] }, prefix: string, document: string) => {
      for (const line of found.lines) {
        length += line.length + 1;
        if (full || lines.length >= MAX_FIND_MATCHES || length > MAX_FIND_CHARS) {
          full = true;
          return;
        }
        lines.push(line);
        if (prefix !== "") frames[prefix] = document;
      }
    };
    show(top, "", top.document);
    for (const found of inFrames) {
      if (found === undefined) continue;
      total += found.total;
      show(found, found.prefix, found.document);
    }
    return { lines, total, document: top.document, frames };
  }

  /**
   * Does a pointer action on what the target names, in one of the Session's
   * agent tabs, under Interact consent for the page's Site and, in a frame,
   * for the frame's Site and every frame it sits in (ADR 0002, ADR 0006).
   * While the element is hidden, disabled or covered, or a locator matches
   * nothing yet, it tries again until ACTIONABLE_WAIT_MS have passed.
   */
  async act({ session, tabId, target }: ClickParams, spec: ActionSpec): Promise<ActionResult> {
    checkTarget(target);
    return this.withSideEffects(session, tabId, spec.action !== "hover", async (watch) => {
      await this.onTarget(session, tabId, target, async (frame, t) => {
        // Neither of these moves focus.
        if (spec.action !== "hover" && spec.action !== "upload") await this.leaveLastFrame(session, tabId, frame.frameId);
        watch(frame.frameId);
        return runInFrame(tabId, frame.frameId, frame.url, "act", { ...spec, target: t }, () => this.mayStillAct(session, tabId, frame.frameId));
      });
    });
  }

  /**
   * Drags what `target` names onto what `to` names, as `act` does a click:
   * in one of the Session's agent tabs, under Interact consent for both ends,
   * waiting while either is hidden, disabled or covered. Both must be in one frame.
   */
  async drag({ session, tabId, target, to }: DragParams): Promise<ActionResult> {
    checkTarget(target);
    checkTarget(to);
    return this.withSideEffects(session, tabId, true, async (watch) => {
      const started = Date.now();
      const { answer, waitedMs } = await this.untilActionable(async (): Promise<PageAnswer<true>> => {
        const dragged = await this.readTarget(session, tabId, target, "interact", async (frame, source): Promise<PageAnswer<true> | undefined> => {
          const found = await this.readTarget(session, tabId, to, "interact", async (dropFrame, t) => ({ ok: { frameId: dropFrame.frameId, target: t } }));
          if ("failed" in found) return { ...found, end: "target" } as PageAnswer<true>;
          if (found.ok.frameId !== frame.frameId) {
            throw new RpcError(
              ErrorCodes.badTarget,
              `${describeTarget(target)} and ${describeTarget(to)} are in different frames: drag works only within one frame.`,
            );
          }
          watch(frame.frameId);
          const ends = { target: source, to: found.ok.target };
          const acted = await runInFrame(tabId, frame.frameId, frame.url, "drag", ends, () => this.mayStillAct(session, tabId, frame.frameId));
          if (acted === undefined && frame.frameId !== 0) throw frameSilent(describeTarget(target));
          return acted;
        });
        // `readTarget` names the source in a failure: one about the drop target names that.
        const named = "end" in dragged && dragged.end === "target" ? { ...dragged, target: describeTarget(to) } : dragged;
        // A drag that failed once begun is not tried again: the page saw it start.
        if ("late" in named && named.late === true) answered(named, Date.now() - started);
        return named;
      });
      answered(answer, waitedMs);
    });
  }

  /**
   * Runs `run` on what the target names, as `act` does: in one of the
   * Session's agent tabs, under Interact consent, asked again right before
   * `run`, and tried again while the element is hidden or a locator matches
   * nothing yet, until ACTIONABLE_WAIT_MS have passed. Its answer, or the error for its failure.
   */
  private async onTarget<T>(
    session: SessionRef,
    tabId: number,
    target: Target,
    run: (frame: TargetFrame, target: Target) => Promise<PageAnswer<T> | undefined>,
  ): Promise<T> {
    const { answer, waitedMs } = await this.untilActionable(() =>
      this.readTarget(session, tabId, target, "interact", async (frame, t) => {
        // Ask again before anything is sent to the page: the user may have pressed Stop, or revoked consent, while the target was found.
        await this.mayStillAct(session, tabId);
        const acted = await run(frame, t);
        // A frame that answers late may have acted: trying again could act twice.
        if (acted === undefined && frame.frameId !== 0) throw frameSilent(describeTarget(target));
        return acted;
      }),
    );
    return answered(answer, waitedMs);
  }

  /**
   * `runInFrame`'s last check for an action: the page may have been loading for a long time, while the user
   * pressed Stop, ruled out acting or revoked consent. Fails unless the Session may still act on the tab, and in
   * the frame `frameId` and every frame it sits in.
   */
  private async mayStillAct(session: SessionRef, tabId: number, frameId = 0): Promise<void> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "interact", tab }));
    if (frameId === 0) return;
    const chain = frameChain(await allFrames(tabId), frameId);
    // Not an RpcError: `runInFrame` then answers as for any frame that is gone.
    if (chain === undefined) throw new Error("the frame is gone");
    await this.enforceFrameChain(session, tab, chain, "interact");
  }

  /**
   * An action that moves focus is about to be sent to this frame of the tab.
   * If the last one went to another frame, that frame's page is told that it
   * loses focus, as a field in it may be checked or saved then. It is told
   * before the action, as a click may count on it, so even if the action then
   * fails. As that takes a moment, asks again whether the Session may act.
   */
  private async leaveLastFrame(session: SessionRef, tabId: number, frameId: number): Promise<void> {
    const last = this.focusSentTo.get(tabId);
    this.focusSentTo.set(tabId, frameId);
    if (last === undefined || last === frameId) return;
    const frames = await allFrames(tabId);
    const url = frames.get(last)?.url;
    // Asked again once that frame's page has loaded. A refusal there only leaves it untold: the action is for another frame.
    const mayTell = async () => {
      if (!(await this.mayInteract(tabId, last, frames))) throw new Error("the agent may no longer act in that frame");
    };
    if (url !== undefined && (await this.mayInteract(tabId, last, frames))) {
      await runInFrame(tabId, last, url, "leaveFocus", undefined, mayTell).catch(() => undefined);
    }
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "interact", tab }));
    if (frameId !== 0) await this.enforceFrameChain(session, tab, frameChain(frames, frameId) ?? [], "interact");
  }

  /** Whether the Session that owns the tab may act in the frame, and so in every frame it sits in. Asks the user for nothing. */
  private async mayInteract(tabId: number, frameId: number, frames: Map<number, FrameFacts>): Promise<boolean> {
    const url = effectiveUrl(frames, frameId);
    return url !== undefined && (await this.frameAccess(tabId, frameId, url))?.interact === true;
  }

  /**
   * Scrolls the page, or inside what the target names, up or down; or brings
   * the target into view. Scrolling acts on the page: only in the Session's
   * agent tabs, under Interact consent, as `act`. It sets off no navigation to wait for.
   */
  async scroll({ session, tabId, target, direction, pixels }: ScrollParams): Promise<ScrollResult> {
    if (target !== undefined) checkTarget(target);
    if (direction !== undefined && direction !== "up" && direction !== "down") throw new RpcError(ErrorCodes.refused, "scroll goes up or down.");
    if (pixels !== undefined && (direction === undefined || !isScrollPixels(pixels))) {
      throw new RpcError(ErrorCodes.refused, `scroll takes a direction and 1 to ${MAX_SCROLL_PIXELS.toLocaleString("en-US")} pixels.`);
    }
    if (target === undefined && direction === undefined) throw new RpcError(ErrorCodes.refused, "scroll takes a direction, a target, or both.");
    const arg = { ...(direction !== undefined ? { direction } : {}), ...(pixels !== undefined ? { pixels } : {}) };
    if (target !== undefined) {
      return this.onTarget(session, tabId, target, (frame, t) =>
        runInFrame(tabId, frame.frameId, frame.url, "scroll", { ...arg, target: t }, () => this.mayStillAct(session, tabId, frame.frameId)),
      );
    }
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "interact", tab }));
    const answer = await runInFrame(tabId, 0, tab.url ?? "", "scroll", arg, () => this.mayStillAct(session, tabId));
    if (answer === undefined) throw pageChanged();
    return answered(answer);
  }

  /**
   * Waits `ms` milliseconds; or, under Read consent for the page's Site,
   * until the page's visible text holds some text, or until a target names a
   * visible element, looking again every little while, and fails with
   * TIMEOUT after its limit. Each look asks the policy afresh, so a revoked
   * consent ends the looking at once, and the user is asked; Stop ends it too. Frames count, each under its
   * own Site's Read consent, as for `find`.
   */
  async wait(params: WaitParams): Promise<WaitResult> {
    if ("ms" in params) {
      if (!isWaitMs(params.ms)) throw new RpcError(ErrorCodes.refused, `wait takes 0 to ${MAX_WAIT_MS.toLocaleString("en-US")} ms.`);
      await new Promise((resolve) => setTimeout(resolve, params.ms));
      return { waitedMs: params.ms };
    }
    const { session, tabId } = params;
    const timeoutMs = params.timeoutMs ?? DEFAULT_WAIT_MS;
    if (!isWaitMs(timeoutMs)) throw new RpcError(ErrorCodes.refused, `wait takes a limit of 0 to ${MAX_WAIT_MS.toLocaleString("en-US")} ms.`);
    let look: () => Promise<boolean>;
    let what: string;
    if ("text" in params) {
      const { text } = params;
      if (!isFindQuery(text)) throw new RpcError(ErrorCodes.refused, "wait --text takes some text, at most 1,000 characters long.");
      look = () => this.pageHasText(session, tabId, text);
      what = `the text ${JSON.stringify(text)}`;
    } else {
      const { target } = params;
      checkTarget(target);
      look = () => this.targetShows(session, tabId, target);
      what = describeTarget(target);
    }
    const started = Date.now();
    const deadline = started + timeoutMs;
    for (let tries = 0; ; tries++) {
      if (await look()) return { waitedMs: Date.now() - started };
      if (Date.now() >= deadline) break;
      const pause = WAIT_RETRY_MS[Math.min(tries, WAIT_RETRY_MS.length - 1)]!;
      await new Promise((resolve) => setTimeout(resolve, Math.min(pause, Math.max(deadline - Date.now(), 0))));
    }
    throw new RpcError(
      ErrorCodes.timeout,
      `waited ${(timeoutMs / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })} s, but ${what} did not show on the page. Run \`snapshot\` to see what it shows now. ` +
        "A background tab loads lazy content slowly: `scroll down` first may help.",
    );
  }

  /** Whether the visible text of the tab's page, or of a frame the agent may read, holds `text`. False while the page is changing. */
  private async pageHasText(session: SessionRef, tabId: number, text: string): Promise<boolean> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "read", tab }));
    try {
      if ((await runInFrame(tabId, 0, tab.url ?? "", "hasText", text)) === true) return true;
      // All at once: each frame may take up to FRAME_ANSWER_MS, and a look must stay short.
      const frames = await this.readableFrames(session, tab);
      const found = await Promise.all(frames.map(({ frameId, url }) => runInFrame(tabId, frameId, url, "hasText", text)));
      return found.includes(true);
    } catch (error) {
      if (isPassing(error)) return false;
      throw error;
    }
  }

  /**
   * Whether the target names a visible element: a Ref's element is attached and
   * shown, or a locator matches at least one element, which it does only for
   * shown ones. A Ref that is gone or unknown fails at once: it never comes back.
   */
  private async targetShows(session: SessionRef, tabId: number, target: Target): Promise<boolean> {
    try {
      if (target.kind === "ref") return answered(await this.readTarget(session, tabId, target, "read", askFrame(tabId, "shows")));
      const tab = await requireTab(tabId);
      enforce(await this.check(session, { action: "read", tab }));
      const matched = await this.matchLocator(session, tab, target);
      if ("failed" in matched) return answered<boolean>(matched);
      return matched.found.length > 0;
    } catch (error) {
      if (isPassing(error)) return false;
      throw error;
    }
  }

  /** Chooses options in a `<select>`: `act` with the options, once they are checked to be well formed. */
  async select(params: SelectParams): Promise<ActionResult> {
    if (!isSelectOptions(params.options)) {
      throw new RpcError(
        ErrorCodes.refused,
        `select takes 1 to ${MAX_SELECT_OPTIONS} options, each at most ${MAX_SELECT_OPTION_CHARS.toLocaleString("en-US")} characters long.`,
      );
    }
    return this.act(params, { action: "select", options: params.options });
  }

  /** Replaces a field's text: `act` with the text, once it is checked to be well formed. The text is never echoed. */
  async fill(params: FillParams): Promise<ActionResult> {
    if (!isTypedText(params.text)) {
      throw new RpcError(ErrorCodes.refused, `fill takes text of at most ${MAX_TYPED_CHARS.toLocaleString("en-US")} characters.`);
    }
    if (params.submit !== undefined && typeof params.submit !== "boolean") throw new RpcError(ErrorCodes.refused, "fill takes submit: true or false.");
    return this.act(params, { action: "fill", text: params.text, submit: params.submit === true });
  }

  /** Attaches files to a file input: `act` with the files, once they are checked to be well formed, names with no leading dot. */
  async upload(params: UploadParams): Promise<ActionResult> {
    if (!isUploadFiles(params.files)) {
      throw new RpcError(
        ErrorCodes.refused,
        `upload takes 1 to ${MAX_UPLOAD_FILES} files, at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB in all, each with a plain name that doesn't start with a dot.`,
      );
    }
    return this.act(params, { action: "upload", files: params.files });
  }

  /** Types text into a field key by key: `act` with the text, once it is checked to be well formed. Never echoed. */
  async type(params: TypeParams): Promise<ActionResult> {
    if (!isTypedText(params.text)) {
      throw new RpcError(ErrorCodes.refused, `type takes text of at most ${MAX_TYPED_CHARS.toLocaleString("en-US")} characters.`);
    }
    return this.act(params, { action: "type", text: params.text });
  }

  /**
   * Presses a key on what the target names, as `act` does, or with no target
   * on the element that has focus in the top frame, under the same policy.
   */
  async press(params: PressParams): Promise<ActionResult> {
    if (typeof params.key !== "string" || parseKey(params.key) === undefined) {
      throw new RpcError(ErrorCodes.refused, "that is not a key name. Run `help press` for the key names.");
    }
    if (params.target !== undefined) return this.act({ ...params, target: params.target }, { action: "press", key: params.key });
    const { session, tabId, key } = params;
    return this.withSideEffects(session, tabId, true, async (watch) => {
      const tab = await requireTab(tabId);
      enforce(await this.check(session, { action: "interact", tab }));
      watch(0);
      const answer = await runInFrame(tabId, 0, tab.url ?? "", "pressFocused", key, () => this.mayStillAct(session, tabId));
      if (answer === undefined) throw pageChanged();
      answered(answer);
      this.focusSentTo.set(tabId, 0);
    });
  }

  /**
   * Downloads a URL, or clicks what a target names and catches the download
   * the click starts, from one of the Session's agent tabs, and waits for it
   * to finish. A URL needs Interact consent for its own Site; a click needs
   * it for the page's, as `act`. The click has DOWNLOAD_START_MS to start
   * one; then the download has until its limit to finish.
   */
  async download(params: DownloadParams): Promise<DownloadResult> {
    const { session, tabId } = params;
    const timeoutMs = params.timeoutMs ?? DEFAULT_DOWNLOAD_MS;
    if (!isDownloadMs(timeoutMs)) throw new RpcError(ErrorCodes.refused, `download takes a limit of 1 to ${MAX_DOWNLOAD_MS.toLocaleString("en-US")} ms.`);
    const stopped = async () => (await this.consent.state()).stopped === true;
    if ("url" in params) {
      const { url } = params;
      if (typeof url !== "string" || "target" in params) throw new RpcError(ErrorCodes.refused, "download takes a URL or a target, not both.");
      const tab = await requireTab(tabId);
      enforce(await this.check(session, { action: "download", tab, url }));
      const deadline = Date.now() + timeoutMs;
      return untilFinished(await startDownload(url, tab, deadline), deadline, stopped);
    }
    checkTarget(params.target);
    const page = await requireTab(tabId);
    // The page the click is in: the top page's, or a frame's, which a download's referrer may name instead.
    const clickedIn = [page.url ?? ""];
    // Firefox does not say which tab a download came from: watching starts right before the click, so a
    // download the user starts meanwhile is unlikely to be taken for the click's.
    let watch: ReturnType<typeof watchNewDownloads> | undefined;
    const { target } = params;
    // A link to a file may ask for a new tab, which closes once the download starts.
    const { popups } = await this.watchPopups(session, tabId, true);
    try {
      await this.onTarget(session, tabId, target, async (frame, t) => {
        await this.leaveLastFrame(session, tabId, frame.frameId);
        popups.actsIn(frame.frameId);
        clickedIn.push(frame.url);
        watch ??= watchNewDownloads((item) => clickedIn.some((url) => fromPage(item, { url, incognito: page.incognito })));
        return runInFrame(tabId, frame.frameId, frame.url, "act", { action: "click", target: t }, () => this.mayStillAct(session, tabId, frame.frameId));
      });
      popups.acted();
      const deadline = Date.now() + timeoutMs;
      const startMs = Math.min(DOWNLOAD_START_MS, timeoutMs);
      const item = await watch?.next(startMs);
      if (item === undefined) {
        const blocked = (await popups.newOutcomes()).some((p) => "blocked" in p && p.blocked.refused === undefined);
        throw new RpcError(
          ErrorCodes.timeout,
          `clicked ${describeTarget(target)}, but it started no download within ${(startMs / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })} s. ` +
            (blocked
              ? "Firefox's popup blocker stopped a new window the page asked for. Ask the user to allow pop-ups for this site in Firefox, in the bar it shows in this tab, then try again."
              : "Run `snapshot` to see what the click did: a link to a page opens the page instead."),
        );
      }
      return await untilFinished(item.id, deadline, stopped);
    } finally {
      popups.stop();
      watch?.stop();
    }
  }

  /** Checks or unchecks a checkbox, radio or switch: `act` with the state wanted. */
  async setChecked(params: CheckParams): Promise<ActionResult> {
    if (typeof params.checked !== "boolean") throw new RpcError(ErrorCodes.refused, "check takes checked: true or false.");
    return this.act(params, { action: "check", checked: params.checked });
  }

  /**
   * Asks with `attempt` until its answer is not a failure that time may cure:
   * the element hidden, disabled or covered, or nothing matching yet. Gives up
   * with the last answer after ACTIONABLE_WAIT_MS. Each attempt checks the
   * policy afresh, so Stop or a revoked consent ends these tries at once.
   */
  private async untilActionable<T>(attempt: () => Promise<PageAnswer<T>>): Promise<{ answer: PageAnswer<T>; waitedMs: number }> {
    const started = Date.now();
    const deadline = started + ACTIONABLE_WAIT_MS;
    for (let tries = 0; ; tries++) {
      const answer = await attempt();
      if (!("failed" in answer) || !WAITED_FOR.has(answer.failed) || Date.now() >= deadline) return { answer, waitedMs: Date.now() - started };
      const pause = ACTIONABLE_RETRY_MS[Math.min(tries, ACTIONABLE_RETRY_MS.length - 1)]!;
      await new Promise((resolve) => setTimeout(resolve, Math.min(pause, Math.max(deadline - Date.now(), 0))));
    }
  }

  /**
   * Runs an action on the tab's page, and reports what it set off: a
   * navigation, which it waits for (see `watchAction`), and tabs the page
   * opened, or asked for (see `PopupWatch`). `act` calls `watch` right before
   * it acts, with the frame it acts in, so that nothing before the action
   * counts as its doing. `mayOpen` is whether such an action lets a page open a window.
   */
  private async withSideEffects(
    session: SessionRef,
    tabId: number,
    mayOpen: boolean,
    act: (watch: (frameId: number) => void) => Promise<unknown>,
  ): Promise<ActionResult> {
    const { popups, late } = await this.watchPopups(session, tabId, mayOpen);
    let watching: ActionWatch | undefined;
    try {
      await act((frameId) => {
        watching ??= watchAction(tabId);
        popups.actsIn(frameId);
      });
    } catch (error) {
      watching?.cancel();
      popups.stop();
      throw error;
    }
    popups.acted();
    if (watching === undefined) return { opened: [] };
    const observed = await watching.settle();
    await this.hooksSettled();
    return this.describeObserved(session, tabId, observed, [...late, ...(await popups.newOutcomes())]);
  }

  /**
   * Starts watching for the windows that an action about to be done in the
   * tab makes its page ask for. `late` are those blocked after the last action's
   * step had ended, which no step has told of yet.
   */
  private async watchPopups(session: SessionRef, tabId: number, mayOpen: boolean): Promise<{ popups: PopupWatch; late: PopupOutcome[] }> {
    const last = this.popups.get(tabId);
    last?.stop();
    const popups = new PopupWatch(tabId, mayOpen, (popup) => this.openInstead(session, popup));
    this.popups.set(tabId, popups);
    const late = ((await last?.newOutcomes()) ?? []).flatMap((p) => ("blocked" in p ? [{ blocked: { ...p.blocked, late: true as const } }] : []));
    return { popups, late };
  }

  private forgetPopups(tabId: number): void {
    this.popups.get(tabId)?.stop();
    this.popups.delete(tabId);
  }

  /**
   * Opens an agent tab in place of a window that Firefox blocked, as `goto`
   * does, under the same policy. A link that names its window gets the tab
   * opened for that name before, while it is still the Session's. The new page has no
   * `window.opener`: no extension can give it one.
   */
  private async openInstead(session: SessionRef, { url, name, referrerPolicy, frame }: Replaceable): Promise<PopupOutcome> {
    enforce(await this.check(session, { action: "navigate", url }));
    const names = this.named.get(frame.tabId) ?? new Map<string, number>();
    const known = names.has(name) ? await getTab(names.get(name)!) : undefined;
    const held = known !== undefined && isAgentTab(await this.sessionFacts(session), tabFacts(known)) ? known : undefined;
    // Another origin's page loads only from a blank tab (see `loadAsLink`): a new one takes the place of the old.
    const reused = held !== undefined && isOwnOrigin(frame.url, url) ? held : undefined;
    const tab = reused ?? (await this.openAgentTab(session, { opener: await getTab(frame.tabId) }));
    if (held !== undefined && reused === undefined) await browser.tabs.remove(held.id!).catch(() => {});
    if (name !== "" && name.toLowerCase() !== "_blank") this.named.set(frame.tabId, names.set(name, tab.id!));
    // Ask again before loading: the user may have pressed Stop, or blocked the Site, meanwhile.
    const decision = await this.check(session, { action: "navigate", url });
    if (!decision.allow) {
      if (reused === undefined) await browser.tabs.remove(tab.id!).catch(() => {});
      enforce(decision);
    }
    const header = this.referrerHeaders.of(frame.tabId, frame.url);
    const referrer = referrerFor(frame.url, url, {
      ...(referrerPolicy !== undefined ? { markup: referrerPolicy } : {}),
      ...(header !== undefined ? { header } : {}),
    });
    if (referrer !== undefined) sendReferrer(tab.id!, url, referrer);
    if (reused === undefined) closeIfDownload(tab.id!);
    await loadAsLink(tab.id!, frame.url, url);
    return { opened: { sourceTabId: frame.tabId, tabId: tab.id!, url } };
  }

  /**
   * What an action set off, as far as the policy lets the agent know it:
   * the new page's URL unless its Site is blocked, and each opened tab as
   * `tab list` would show it. Asks the user for nothing.
   */
  private async describeObserved(session: SessionRef, tabId: number, observed: Observed, popups: PopupOutcome[]): Promise<ActionResult> {
    // Opened tabs first join their group, so that they show as agent tabs.
    await Promise.all(observed.opened.map(({ tabId: openedId }) => this.joining.get(openedId)));
    const state = await this.consent.state();
    const sessionFacts = await this.sessionFacts(session);
    const result: ActionResult = { opened: [] };
    const tab = await getTab(tabId);
    if (observed.navigation !== undefined && tab !== undefined) {
      const { navigation } = observed;
      const decision = decide(state, { action: "read-tab-info", session: sessionFacts, tab: { ...tabFacts(tab), url: navigation.url } });
      // A redirect may land on a Site the user blocked, or a page QuickBrownFox never reads: only its Site, if any, is told.
      result.navigation = decision.allow ? navigation : { state: "hidden", ...(decision.site !== undefined ? { site: decision.site } : {}) };
    }
    const frontWindow = (await browser.windows.getLastFocused()).id;
    for (const { tabId: openedId, url } of [...observed.opened, ...popups.flatMap((p) => ("opened" in p ? [p.opened] : []))]) {
      const opened = await getTab(openedId);
      if (opened === undefined) continue;
      // Until it commits, a new tab shows about:blank: the page it set out for is what it is about.
      const listed = listedTab(state, sessionFacts, opened.url === "about:blank" ? { ...opened, url } : opened, frontWindow);
      if (listed !== undefined) result.opened.push(listed);
    }
    const blocked = popups.flatMap((p) => ("blocked" in p ? [this.shownPopup(state, p.blocked)] : []));
    if (blocked.length > 0) result.blockedPopups = blocked;
    return result;
  }

  /** A blocked window as the agent may know it: without its URL if the policy would not let the agent open that. */
  private shownPopup(state: PolicyState, { url, ...popup }: BlockedPopup): BlockedPopup {
    if (url === undefined) return popup;
    const decision = decide(state, { action: "navigate", url });
    return decision.allow ? { ...popup, url } : { ...popup, refused: decision.message };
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
  ): Promise<Awaited<ReturnType<PageEngine[M]>>> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: "read", tab }));
    const answer = await runInFrame(tabId, 0, tab.url ?? "", method, arg);
    if (answer === undefined) throw new RpcError(ErrorCodes.navigationFailed, new PageChanged().message);
    return answer;
  }

  /**
   * Finds the frame that holds what a target names, under the consent `use`
   * needs for the page's Site, and asks that frame with `ask`, passing the target as
   * that frame knows it. A Ref is looked up in whichever frame gave it out: a
   * frame's Ref is gone once its frame is gone or has loaded another
   * document, and fails for want of consent if the user no longer lets the
   * agent read that frame or one it sits in. A locator is matched in the top
   * frame and in every frame the Snapshot would read, and must match exactly
   * one element; with several, the failure lists the first few, each with a
   * Ref from its own frame. To act on an element in a frame, that frame and
   * every frame it sits in need Interact consent for their own Sites.
   */
  private async readTarget<T>(
    session: SessionRef,
    tabId: number,
    target: Target,
    use: TargetUse,
    ask: (frame: TargetFrame, target: Target) => Promise<PageAnswer<T> | undefined>,
  ): Promise<PageAnswer<T>> {
    const tab = await requireTab(tabId);
    enforce(await this.check(session, { action: use, tab }));
    const topUrl = tab.url ?? "";
    if (target.kind !== "ref") return this.readLocator(session, tab, target, use, ask);

    const { frame, ref } = splitRef(target.ref);
    if (frame === undefined) {
      const answer = await ask({ frameId: 0, url: topUrl, prefix: "", tab }, target);
      if (answer === undefined) throw pageChanged();
      return answer;
    }
    const failed = (why: "gone" | "unknown"): PageAnswer<T> => ({ failed: why, target: target.ref });
    if (target.document === undefined) return failed("unknown");
    const frameId = await runInFrame(tabId, 0, topUrl, "frameId", frame);
    if (frameId === undefined) throw pageChanged();
    if (frameId === null) return failed("gone");
    const frames = await allFrames(tabId);
    const url = frames.get(frameId)?.url;
    const chain = frameChain(frames, frameId);
    if (url === undefined || chain === undefined) return failed("gone");
    // Reading a frame needs its own Site's consent, and that of every frame it sits in (ADR 0006).
    await this.enforceFrameChain(session, tab, chain, use);
    const answer = await ask({ frameId, url, prefix: frame, tab }, { ...target, ref });
    if (answer === undefined) return failed("gone");
    // The frame's engine knows only its own Ref: errors name the Ref the agent used.
    return "failed" in answer ? { ...answer, target: target.ref } : answer;
  }

  /**
   * The consent a frame needs for `use`, checked for each frame in its
   * `chain`; a refusal for want of consent becomes a request.
   */
  private async enforceFrameChain(session: SessionRef, tab: browser.tabs.Tab, chain: string[], use: TargetUse): Promise<void> {
    const action = use === "read" ? "read-frame" : "interact-frame";
    for (const frameUrl of chain) enforce(await this.check(session, { action, tab, frame: { url: frameUrl } }));
  }

  /** `readTarget` for a locator: it must match exactly one element, in the top frame or a frame the agent may read. */
  private async readLocator<T>(
    session: SessionRef,
    tab: browser.tabs.Tab,
    target: LocatorTarget,
    use: TargetUse,
    ask: (frame: TargetFrame, target: Target) => Promise<PageAnswer<T> | undefined>,
  ): Promise<PageAnswer<T>> {
    const matched = await this.matchLocator(session, tab, target);
    if ("failed" in matched) return matched;
    const { found, document } = matched;
    const count = found.reduce((sum, f) => sum + f.count, 0);
    const written = describeTarget(target);
    if (count === 0) return { failed: "no-match", target: written };
    if (count > 1) {
      const frameDocuments = Object.fromEntries(found.filter((f) => f.prefix !== "").map((f) => [f.prefix, f.document]));
      return {
        failed: "several",
        target: written,
        count,
        matches: found.flatMap((f) => f.matches).slice(0, MAX_MATCHES_LISTED),
        document,
        frames: frameDocuments,
      };
    }
    const [only] = found;
    if (use === "interact" && only!.frameId !== 0) {
      // Found under Read consent: acting there needs the frame's own Interact consent.
      const chain = frameChain(await allFrames(tab.id!), only!.frameId);
      if (chain === undefined) return { failed: "no-match", target: written };
      await this.enforceFrameChain(session, tab, chain, use);
    }
    const answer = await ask({ frameId: only!.frameId, url: only!.url, prefix: only!.prefix, tab }, target);
    return answer ?? { failed: "no-match", target: written };
  }

  /**
   * A locator's matches in the top frame and in every frame the agent may
   * read: each frame with at least one, and the top frame's document. Throws
   * if the top frame no longer shows the tab's URL.
   */
  private async matchLocator(
    session: SessionRef,
    tab: browser.tabs.Tab,
    target: LocatorTarget,
  ): Promise<LocatorMatches | { failed: "bad-selector"; target: string }> {
    const tabId = tab.id!;
    const topUrl = tab.url ?? "";
    const top = await runInFrame(tabId, 0, topUrl, "matchAll", { target, prefix: "" });
    if (top === undefined) throw pageChanged();
    if ("failed" in top) return top;
    const inFrames = await Promise.all(
      (await this.readableFrames(session, tab)).map(async ({ frameId, url, prefix }) => {
        const answer = await runInFrame(tabId, frameId, url, "matchAll", { target, prefix });
        return answer !== undefined && "ok" in answer ? { frameId, url, prefix, ...answer.ok } : undefined;
      }),
    );
    const found = [{ frameId: 0, url: topUrl, prefix: "", ...top.ok }, ...inFrames.filter((f) => f !== undefined)].filter((f) => f.count > 0);
    return { found, document: top.ok.document };
  }

  /**
   * The frames other than the top one that the policy lets the agent read in
   * `tab`'s page, at most MAX_FRAMES, each with its number from the top frame.
   * A frame it refuses is skipped without a request: unlike the Snapshot,
   * `find` and locators show nothing of it. Throws if the top frame no longer
   * shows the tab's URL.
   */
  private async readableFrames(session: SessionRef, tab: browser.tabs.Tab): Promise<{ frameId: number; url: string; prefix: string }[]> {
    const tabId = tab.id!;
    const topUrl = tab.url ?? "";
    const frames = await allFrames(tabId);
    // Asks `decide` directly, not through `check`: a refusal here must not become a consent request.
    const state = await this.consent.state();
    const top = tabFacts(tab);
    const facts = await this.sessionFacts(session);
    const readable = [...frames]
      .filter(([frameId]) => {
        // As in the Snapshot, a frame inside a frame the agent may not read is not read either.
        const chain = frameId === 0 ? undefined : frameChain(frames, frameId);
        return chain !== undefined && chain.every((url) => decide(state, { action: "read-frame", session: facts, tab: top, frame: { url } }).allow);
      })
      .slice(0, MAX_FRAMES);
    if (readable.length === 0) return [];
    const prefixes = await runInFrame(tabId, 0, topUrl, "frameNumbers", readable.map(([id]) => id));
    if (prefixes === undefined) throw new RpcError(ErrorCodes.navigationFailed, new PageChanged().message);
    return readable.map(([frameId, { url }], i) => ({ frameId, url, prefix: prefixes[i]! }));
  }

  /**
   * Ask the policy, from the current consent and the Session's agent tab group.
   * A refusal for want of consent is shown to the user as a request, which the
   * step may wait on (see `waitingForConsent`) if the refusal fails it.
   */
  private async check(session: SessionRef, request: PolicyCheck, evalOn?: boolean): Promise<Checked> {
    const facts = await this.sessionFacts(session);
    const tab = "tab" in request ? tabFacts(request.tab) : undefined;
    // A tab the user dragged into the group is an agent tab too: once it leaves, it was taken over.
    if (tab?.id !== undefined && isAgentTab(facts, tab)) this.agentTabIds.get(session.id)?.add(tab.id);
    // `eval` is the user's setting, which only `evaluate` passes on: no other request needs it.
    const state: PolicyState = { ...(await this.consent.state()), ...(evalOn !== undefined ? { evalOn } : {}) };
    const decision = decide(state, "tab" in request ? ({ ...request, session: facts, tab } as PolicyRequest) : request);
    // Only a Site the user could allow becomes a request: never a Blocked one.
    if (!decision.allow && decision.code === ErrorCodes.noConsent && decision.site !== undefined) {
      const asked = await this.consent.request(decision.site, decision.level ?? "read", session);
      if (asked !== undefined) return { ...decision, request: { asked, pageUrl: tab?.url ?? "" } };
      // The user has just blocked the Site or ruled out acting there: that is why it fails, and there is nothing to ask them.
      return this.check(session, request, evalOn);
    }
    return decision;
  }

  private async sessionFacts(session: SessionRef): Promise<SessionFacts> {
    const groupId = await this.liveGroup(session);
    const agentTabIds = [...(this.agentTabIds.get(session.id) ?? [])];
    const popupTabIds = [...(this.popupTabIds.get(session.id) ?? [])];
    return { ...(groupId !== undefined ? { groupId } : {}), id: session.id, agentTabIds, popupTabIds };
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
    for (const [groupId, { app }] of this.made) {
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
  private openAgentTab(session: SessionRef, options: OpenAgentTabOptions = {}): Promise<browser.tabs.Tab> {
    const opened = this.opening.then(() => this.openAgentTabNow(session, options));
    this.opening = opened.catch(() => {});
    return opened;
  }

  private async openAgentTabNow(session: SessionRef, { opener, onOpened }: OpenAgentTabOptions): Promise<browser.tabs.Tab> {
    // Its group would count as a live Session's for good.
    if (this.ended.has(session.id)) throw new RpcError(ErrorCodes.refused, "this Session has ended.");
    // A page may ask for a window after the step: by now the Session may have ended, or the user taken the tab.
    if (opener !== undefined && this.openerSession(await getTab(opener.id!)) !== session.id) {
      throw new RpcError(ErrorCodes.notAgentTab, "the tab that asked for it is no longer this Session's agent tab.");
    }
    let groupId = await this.liveGroup(session);
    if (groupId === undefined) {
      groupId = await this.adoptableGroup(session);
      if (groupId !== undefined) {
        this.groups.set(session.id, groupId);
        delete this.made.get(groupId)?.maybeOwner;
        // The adopted group's tabs are the Session's agent tabs now.
        const inGroup = (await browser.tabs.query({})).filter((t) => t.groupId === groupId).map((t) => t.id!);
        this.agentTabIds.set(session.id, new Set([...(this.agentTabIds.get(session.id) ?? []), ...inGroup]));
        this.adopted(inGroup);
        this.leftoversChanged();
      }
    }
    const windowId = groupId === undefined ? undefined : (await browser.tabGroups.get(groupId)).windowId;
    const tab = await browser.tabs.create({
      url: "about:blank",
      active: false,
      ...(windowId ? { windowId } : {}),
      // Firefox takes an opener only from the same window: not a popup window's tab.
      ...(opener?.id !== undefined && opener.windowId === windowId ? { openerTabId: opener.id } : {}),
    });
    onOpened?.(tab);
    if (groupId !== undefined) {
      await browser.tabs.group({ tabIds: [tab.id!], groupId });
      this.made.get(groupId)?.opened.add(tab.id!);
    } else {
      const created = await browser.tabs.group({ tabIds: [tab.id!], createProperties: { windowId: tab.windowId } });
      const titles = (await browser.tabGroups.query({})).map((g) => g.title ?? "");
      await browser.tabGroups.update(created, { title: groupTitle(session.app, titles) });
      this.groups.set(session.id, created);
      this.made.set(created, { app: session.app, opened: new Set([tab.id!]) });
    }
    const tabs = this.agentTabIds.get(session.id) ?? new Set<number>();
    this.agentTabIds.set(session.id, tabs.add(tab.id!));
    return browser.tabs.get(tab.id!);
  }
}

/** How long `wait` pauses between looks: soon at first, then every quarter second. */
const WAIT_RETRY_MS = [50, 100, 250];

/**
 * Whether an error while waiting is the page changing under the wait, as when
 * it loads a new page or a frame is not ready: the next look may succeed.
 * executeScript fails, too, while the tab is between pages.
 */
function isPassing(error: unknown): boolean {
  if (error instanceof RpcError) return error.code === ErrorCodes.navigationFailed;
  return !(error instanceof RpcError);
}
/** What a formatted input holds, by its type, for the error when it rejects a text. */
const FORMATS: Record<string, { what: string; example: string }> = {
  number: { what: "number", example: "a number, such as 42 or -1.5" },
  date: { what: "date", example: "a date as 2024-12-31" },
  time: { what: "time", example: "a time as 13:45" },
  "datetime-local": { what: "date and time", example: "a date and time as 2024-12-31T13:45" },
  month: { what: "month", example: "a month as 2024-12" },
  week: { what: "week", example: "a week as 2024-W52" },
};

/** A wait as an error message says it, in whole seconds: an action's wait is ACTIONABLE_WAIT_MS or a little more. */
function seconds(ms: number): string {
  return `${Math.max(1, Math.round(ms / 1000))} s`;
}

/** The error for a frame that didn't answer an action in time: it may or may not have acted. */
function frameSilent(target: string): RpcError {
  return new RpcError(
    ErrorCodes.timeout,
    `the frame holding ${target} did not answer in time, so the action may or may not have happened. ` +
      "Run `snapshot` to check before trying again.",
  );
}

/**
 * The page engine's answer, or the error for a target it could not use.
 * `waitedMs` is how long an action waited for its element, for the errors that say so.
 */
function answered<T>(answer: PageAnswer<T>, waitedMs = ACTIONABLE_WAIT_MS): T {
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
      throw new RpcError(ErrorCodes.badTarget, `can't use ${target} as a CSS selector. Run \`help targets\` for the ways to name an element.`);
    case "several": {
      const left = answer.count - answer.matches.length;
      const lines = [
        `${target} matches ${answer.count.toLocaleString("en-US")} elements. Name the one you mean by its Ref, or make the target more precise:`,
        ...answer.matches,
        ...(left > 0 ? [`[${left.toLocaleString("en-US")} more not shown]`] : []),
      ];
      const data: AmbiguousTargetData = { document: answer.document, ...(answer.frames ? { frames: answer.frames } : {}) };
      throw new RpcError(ErrorCodes.ambiguousTarget, lines.join("\n"), data);
    }
    case "hidden":
      throw new RpcError(ErrorCodes.notVisible, `${target} is not visible: waited ${seconds(waitedMs)} for it to show. Run \`snapshot\` to see what the page shows now.`);
    case "disabled":
      throw new RpcError(
        ErrorCodes.disabled,
        `${target} is disabled: waited ${seconds(waitedMs)} for it to be enabled. The page may want something done first, such as a required field filled.`,
      );
    case "outside":
      throw new RpcError(
        ErrorCodes.notVisible,
        `${target} is outside the visible area, even scrolled into view: waited ${seconds(waitedMs)}. It may sit in a box ` +
          "scrolled away from it, such as a carousel: bring it into view with the page's own controls first.",
      );
    case "covered":
      throw new RpcError(
        ErrorCodes.covered,
        `${target} is covered by ${answer.by}, which would get the pointer instead. Close or dismiss it first ` +
          "(run `find` or `snapshot` for its button), then try again.",
      );
    case "not-select":
      throw new RpcError(
        ErrorCodes.wrongElement,
        `${target} is not a <select>. For a custom dropdown, \`click\` it to open it, then \`click\` the option.`,
      );
    case "single-select":
      throw new RpcError(ErrorCodes.wrongElement, `${target} takes only one option: it is not a multi-select.`);
    case "no-option": {
      const left = answer.count - answer.options.length;
      const lines = [
        `${target} has no option ${answer.missing.map((m) => JSON.stringify(m)).join(", ")}. Name options by value or label. Its options:`,
        ...answer.options.map((o) => `  ${JSON.stringify(o)}`),
        ...(left > 0 ? [`  [${left.toLocaleString("en-US")} more not shown]`] : []),
      ];
      throw new RpcError(ErrorCodes.wrongElement, lines.join("\n"));
    }
    case "not-checkable":
      throw new RpcError(
        ErrorCodes.wrongElement,
        `${target} is not a checkbox, radio or switch. check and uncheck set those; use \`click\` for anything else.`,
      );
    case "radio-uncheck":
      throw new RpcError(ErrorCodes.wrongElement, `${target} is a radio button: it can't be unchecked by clicking it. Check another option in its group.`);
    case "unchanged":
      throw new RpcError(
        ErrorCodes.wrongElement,
        `${target} was clicked but is still ${answer.checked ? "checked" : "unchecked"}: the page ignored or undid the click. ` +
          "Run `snapshot` to see why, such as a field it needs first.",
      );
    case "not-scrollable":
      throw new RpcError(
        ErrorCodes.wrongElement,
        `${target} can't be scrolled, and nor can any box around it: its content fits. Use \`scroll down\` or \`scroll up\` for the page.`,
      );
    case "not-editable":
      throw new RpcError(
        ErrorCodes.wrongElement,
        `${target} is not a field you can type into: fill works on text inputs, textareas and contenteditable editors. ` +
          "Use `select` for a <select>, and `check` for a checkbox or radio.",
      );
    case "read-only":
      throw new RpcError(ErrorCodes.wrongElement, `${target} is read-only: the page doesn't let a user type into it.`);
    case "rejected":
      // Says what the field takes, never what it was given.
      throw new RpcError(ErrorCodes.wrongElement, `${target} is a ${FORMATS[answer.type]?.what ?? answer.type} field, and does not take that text. Give it ${FORMATS[answer.type]?.example ?? "a value it holds"}.`);
    case "not-submitted": {
      const head = answer.filled ? `${target} was filled, but` : `${target}:`;
      throw new RpcError(
        ErrorCodes.wrongElement,
        answer.why === "no-button"
          ? `${head} its form has no submit button and more than one field, so pressing Enter in it submits nothing. Click the form's own control to send it.`
          : `${head} its form's submit button is disabled, so pressing Enter in it submits nothing. The page may want another field filled first.`,
      );
    }
    case "type-formatted":
      throw new RpcError(
        ErrorCodes.wrongElement,
        `${target} is a ${FORMATS[answer.type]?.what ?? answer.type} field, which takes its value whole: use \`fill\` to set it.`,
      );
    case "focus-in-frame":
      throw new RpcError(
        ErrorCodes.wrongElement,
        "focus is inside a frame, which press can't follow without a target: name the element, such as `press f1e3 Enter`.",
      );
    case "bad-key":
      throw new RpcError(ErrorCodes.refused, `that is not a key name. Run \`help press\` for the key names.`);
    case "not-file-input":
      throw new RpcError(
        ErrorCodes.wrongElement,
        `${target} is not a file input: upload sets an <input type=file>, or the one a label is for. Run \`find\` or \`snapshot\` for it; a styled upload button often hides one.`,
      );
    case "single-file":
      throw new RpcError(ErrorCodes.wrongElement, `${target} takes only one file: it is not a multiple file input.`);
    case "secret":
      throw new RpcError(ErrorCodes.refused, `${target} is ${answer.what}: QuickBrownFox never reads its value. Don't ask the user for it.`);
    case "no-value":
      throw new RpcError(
        ErrorCodes.noValue,
        `${target} holds no value: get value reads textboxes, textareas, selects, checkboxes and radios. Use \`get text ${target}\` for its text.`,
      );
  }
}

/**
 * A tab as `tab list` shows it to the Session: in full if the policy lets the
 * agent read its URL and title, else only its Site, or nothing at all on a
 * page QuickBrownFox never reads.
 */
function listedTab(state: PolicyState, session: SessionFacts, tab: browser.tabs.Tab, frontWindow: number | undefined): ListedTab | undefined {
  const facts = tabFacts(tab);
  const decision = decide(state, { action: "read-tab-info", session, tab: facts });
  if (decision.allow) {
    return {
      kind: "full",
      tabId: tab.id!,
      agent: isAgentTab(session, facts),
      inFront: tab.active && tab.windowId === frontWindow,
      url: tab.url ?? "",
      title: tab.title ?? "",
    };
  }
  return decision.site === undefined ? undefined : { kind: "site", tabId: tab.id!, site: decision.site };
}

function enforce(decision: Checked): void {
  if (decision.allow) return;
  const { request } = decision;
  throw request ? new NoConsentError(decision.message, request.asked, request.pageUrl) : new RpcError(decision.code, decision.message);
}

function tabFacts(tab: browser.tabs.Tab): TabFacts {
  return {
    ...(tab.id !== undefined ? { id: tab.id } : {}),
    url: tab.url ?? "about:blank",
    ...(tab.groupId !== undefined && tab.groupId !== -1 ? { groupId: tab.groupId } : {}),
  };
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

/** Refuses a target that is not well formed, before the page is asked. */
function checkTarget(target: unknown): void {
  if (!isTarget(target)) throw new RpcError(ErrorCodes.refused, "the target is not well formed. Run `help targets` for the ways to name an element.");
}

/** Refuses an offset that is not a whole number, 0 or more. */
function checkOffset(offset: unknown): void {
  if (!isReadOffset(offset)) throw new RpcError(ErrorCodes.refused, "the offset is not a whole number, 0 or more.");
}

/** The frame that holds what a target names, as `readTarget` found it. */
interface TargetFrame {
  frameId: number;
  /** The frame's URL: it is asked only while it still shows it. */
  url: string;
  /** The frame's number before its Refs, such as `f1`, or "" in the top frame. */
  prefix: string;
  /** The tab, as the policy allowed it. */
  tab: browser.tabs.Tab;
}

/** A locator's matches: each frame with at least one, top frame first, and the top frame's document. */
interface LocatorMatches {
  found: (Omit<TargetFrame, "tab"> & FrameMatches)[];
  document: string;
}

/** `readTarget`'s `ask` for a page-engine method that takes the target alone. */
function askFrame<M extends "text" | "links" | "markdown" | "value" | "count" | "shows">(tabId: number, method: M) {
  return (frame: TargetFrame, target: Target) => runInFrame(tabId, frame.frameId, frame.url, method, target as Parameters<PageEngine[M]>[0]);
}

/** The error for a tab whose top frame moved on since the policy allowed it. */
function pageChanged(): RpcError {
  return new RpcError(ErrorCodes.navigationFailed, new PageChanged().message);
}

/** Every frame in the tab, by frame id. */
async function allFrames(tabId: number): Promise<Map<number, FrameFacts>> {
  const frames = (await browser.webNavigation.getAllFrames({ tabId })) ?? [];
  return new Map(frames.map((f) => [f.frameId, { url: f.url, parentFrameId: f.parentFrameId }]));
}

/**
 * Calls the page engine's `method` with `arg` in one frame, injecting the
 * engine first if the frame has none, and returns its answer. Undefined if
 * the frame no longer shows `url`, so a document the caller did not check is
 * never read. A frame other than the top one is also undefined if it is gone
 * or doesn't answer within FRAME_ANSWER_MS, as one still loading may not.
 * It first waits for the frame's document to be parsed. An action passes
 * `mayAct`, called after that wait and right before the method: if it throws,
 * the method is never called, and this fails with its error.
 */
async function runInFrame<M extends keyof PageEngine>(
  tabId: number,
  frameId: number,
  url: string,
  method: M,
  arg: Parameters<PageEngine[M]>[0],
  mayAct?: () => Promise<void>,
): Promise<Awaited<ReturnType<PageEngine[M]>> | undefined> {
  const where = frameId === 0 ? { frameId } : { frameId, matchAboutBlank: true };
  const run = async (): Promise<Awaited<ReturnType<PageEngine[M]>> | undefined> => {
    await browser.tabs.executeScript(tabId, { file: "/snapshot.js", runAt: "document_idle", ...where });
    await mayAct?.();
    const [result] = await browser.tabs.executeScript(tabId, {
      // An answer may be a promise, as an action's is: executeScript waits for it.
      code:
        `location.href === ${JSON.stringify(url)} && typeof qbfPage === "object" ` +
        `? Promise.resolve(qbfPage[${JSON.stringify(method)}](${arg === undefined ? "" : JSON.stringify(arg)})).then((answer) => ({ answer })) : null`,
      runAt: "document_idle",
      ...where,
    });
    if (typeof result !== "object" || result === null) return undefined;
    return (result as { answer: Awaited<ReturnType<PageEngine[M]>> }).answer;
  };
  if (frameId === 0) return run();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), FRAME_ANSWER_MS)));
  try {
    // Firefox's own errors mean that the frame is gone; an RpcError is `mayAct`'s refusal.
    const answer = run().catch((error: unknown) => {
      if (error instanceof RpcError) throw error;
      return undefined;
    });
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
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
