/**
 * What an action on a page set off: a navigation in the tab's top frame, and
 * tabs the page opened. Watching starts before the action, so no event is
 * missed, and settles after it: it waits for a navigation the action started
 * to load, for at most ACTION_LOAD_WAIT_MS.
 */
import { ACTION_LOAD_WAIT_MS, type ActionNavigation } from "@quickbrownfox/protocol";

/**
 * How long after an action a navigation or a new tab may still start and
 * count as the action's. A click that sets off neither costs this much.
 */
const ACTION_START_MS = 400;

/** NS_BINDING_ABORTED, as webNavigation reports it. */
export const ABORTED = ["Error code 2152398850", "NS_BINDING_ABORTED"];

/** A tab that a page opened, as `webNavigation.onCreatedNavigationTarget` reports it. */
export interface OpenedTab {
  /** The tab the page that opened it is in. */
  sourceTabId: number;
  tabId: number;
  /** The URL it was opened to load. */
  url: string;
}

/**
 * Calls `listener` for each tab a page opens, by a link with a target, by
 * `window.open` or by a form with a target. Returns the call that stops it.
 */
export function onTabOpened(listener: (opened: OpenedTab) => void): () => void {
  const onCreated = ({ sourceTabId, tabId, url }: OpenedTab) => listener({ sourceTabId, tabId, url });
  browser.webNavigation.onCreatedNavigationTarget.addListener(onCreated);
  return () => browser.webNavigation.onCreatedNavigationTarget.removeListener(onCreated);
}

/** A navigation in the tab's top frame, as far as it got: never hidden, as the policy has not been asked yet. */
export type Navigation = Exclude<ActionNavigation, { state: "hidden" }>;

/** What an action set off. */
export interface Observed {
  navigation?: Navigation;
  /** The tabs the page opened, in the order it opened them. */
  opened: OpenedTab[];
}

export interface ActionWatch {
  /** Waits for what the action set off to settle, then stops watching. */
  settle(): Promise<Observed>;
  /** Stops watching: the action failed. */
  cancel(): void;
}

type NavDetails = { tabId: number; frameId: number; url: string };

/** A navigation the action started: where it is going, and how it ended, once it has. */
interface Started {
  url: string;
  done?: Navigation;
  /**
   * Set when the load was aborted: until when it may go on. An aborted load
   * is often carried on at once, for example in another content process; if
   * it is not by then, it never happened.
   */
  abortedUntil?: number;
}

/**
 * Starts watching `tabId` for what an action is about to set off. Call
 * `settle` once the action is done, or `cancel` if it failed.
 */
export function watchAction(tabId: number): ActionWatch {
  const nav = browser.webNavigation;
  const opened: OpenedTab[] = [];
  let started: Started | undefined;
  /** Something `settle` waits for happened since it last looked. */
  let changed = false;
  let wakeWaiter: (() => void) | undefined;
  const wake = () => {
    changed = true;
    wakeWaiter?.();
  };

  const ours = (d: NavDetails) => d.tabId === tabId && d.frameId === 0;
  const onStart = (d: NavDetails) => {
    if (!ours(d)) return;
    started = { url: d.url };
    wake();
  };
  const onCommitted = (d: NavDetails) => {
    // Only a load that started after the watch began is the action's: not one left over from earlier.
    if (!ours(d) || started === undefined || started.done !== undefined) return;
    // A redirect lands somewhere else than the navigation set out for.
    started = { url: d.url };
    wake();
  };
  const onLoaded = (d: NavDetails) => {
    if (!ours(d) || started === undefined) return;
    started = { url: d.url, done: { state: "loaded", url: d.url } };
    wake();
  };
  const onMovedInDocument = (d: NavDetails) => {
    // A move within the document, by a #fragment or `history.pushState`, loads nothing.
    if (!ours(d) || (started !== undefined && started.done === undefined)) return;
    started = { url: d.url, done: { state: "loaded", url: d.url } };
    wake();
  };
  const onError = (d: NavDetails & { error?: string }) => {
    if (!ours(d) || started === undefined || started.done !== undefined) return;
    if (ABORTED.includes(d.error ?? "")) {
      started = { url: started.url, abortedUntil: Date.now() + ACTION_START_MS };
    } else {
      started = { url: d.url, done: { state: "failed", url: d.url, error: d.error ?? "unknown error" } };
    }
    wake();
  };
  const onRemoved = (removed: number) => {
    if (removed === tabId) wake();
  };
  const stopOpened = onTabOpened((t) => {
    if (t.sourceTabId === tabId) opened.push(t);
  });

  nav.onBeforeNavigate.addListener(onStart);
  nav.onCommitted.addListener(onCommitted);
  nav.onCompleted.addListener(onLoaded);
  nav.onReferenceFragmentUpdated.addListener(onMovedInDocument);
  nav.onHistoryStateUpdated.addListener(onMovedInDocument);
  nav.onErrorOccurred.addListener(onError);
  browser.tabs.onRemoved.addListener(onRemoved);

  const stop = () => {
    stopOpened();
    nav.onBeforeNavigate.removeListener(onStart);
    nav.onCommitted.removeListener(onCommitted);
    nav.onCompleted.removeListener(onLoaded);
    nav.onReferenceFragmentUpdated.removeListener(onMovedInDocument);
    nav.onHistoryStateUpdated.removeListener(onMovedInDocument);
    nav.onErrorOccurred.removeListener(onError);
    browser.tabs.onRemoved.removeListener(onRemoved);
  };

  /** Resolves when something changes, at once if it did since the last look, or when `until` passes. */
  const nextChange = (until: number) =>
    new Promise<void>((resolve) => {
      if (changed) {
        changed = false;
        resolve();
        return;
      }
      const timer = setTimeout(done, Math.max(0, until - Date.now()));
      function done() {
        clearTimeout(timer);
        wakeWaiter = undefined;
        changed = false;
        resolve();
      }
      wakeWaiter = done;
    });

  return {
    async settle() {
      try {
        const startBy = Date.now() + ACTION_START_MS;
        const loadBy = Date.now() + ACTION_LOAD_WAIT_MS;
        for (;;) {
          const now = Date.now();
          if (started?.abortedUntil !== undefined && now >= started.abortedUntil) started = undefined;
          if (started === undefined ? now >= startBy : started.done !== undefined || now >= loadBy) break;
          if (!(await tabExists(tabId))) break;
          await nextChange(started === undefined ? startBy : Math.min(loadBy, started.abortedUntil ?? loadBy));
        }
        const navigation: Navigation | undefined = started && (started.done ?? { state: "loading", url: started.url });
        return { ...(navigation ? { navigation } : {}), opened: [...opened] };
      } finally {
        stop();
      }
    },
    cancel: stop,
  };
}

async function tabExists(tabId: number): Promise<boolean> {
  try {
    await browser.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}
