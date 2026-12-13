/**
 * What an action on a page set off: a navigation in the tab's top frame, and
 * tabs the page opened. Watching starts before the action, so no event is
 * missed, and settles after it: it waits for a navigation the action started
 * to load, for at most ACTION_LOAD_WAIT_MS.
 */
import { ACTION_LOAD_WAIT_MS } from "@quickbrownfox/protocol";

/**
 * How long after an action a navigation or a new tab may still start and
 * count as the action's. A click that sets off neither costs this much.
 */
export const ACTION_START_MS = 400;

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
  const onCreated = (d: { sourceTabId: number; tabId: number; url: string }) =>
    listener({ sourceTabId: d.sourceTabId, tabId: d.tabId, url: d.url });
  browser.webNavigation.onCreatedNavigationTarget.addListener(onCreated);
  return () => browser.webNavigation.onCreatedNavigationTarget.removeListener(onCreated);
}

/** A navigation in the tab's top frame, as far as it got. */
export type Navigation =
  | { state: "loaded"; url: string }
  /** Not loaded within ACTION_LOAD_WAIT_MS. */
  | { state: "loading"; url: string }
  | { state: "failed"; url: string; error: string };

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

/** NS_BINDING_ABORTED, as webNavigation reports it. */
const ABORTED = ["Error code 2152398850", "NS_BINDING_ABORTED"];

type NavDetails = { tabId: number; frameId: number; url: string };

/**
 * Starts watching `tabId` for what an action is about to set off. Call
 * `settle` once the action is done, or `cancel` if it failed.
 */
export function watchAction(tabId: number): ActionWatch {
  const nav = browser.webNavigation;
  const opened: OpenedTab[] = [];
  /** The navigation in progress or done, if one started. */
  let navigation: { url: string; done?: Navigation } | undefined;
  /** Wakes `settle` when something it waits for happens. */
  let wake: () => void = () => {};

  const ours = (d: NavDetails) => d.tabId === tabId && d.frameId === 0;
  const onStart = (d: NavDetails) => {
    if (!ours(d)) return;
    navigation = { url: d.url };
    wake();
  };
  const onCommitted = (d: NavDetails) => {
    if (!ours(d)) return;
    // A redirect lands somewhere else than the navigation set out for.
    if (navigation?.done === undefined) navigation = { url: d.url };
    wake();
  };
  const onDone = (d: NavDetails) => {
    if (!ours(d)) return;
    navigation = { url: d.url, done: { state: "loaded", url: d.url } };
    wake();
  };
  const onError = (d: NavDetails & { error?: string }) => {
    if (!ours(d)) return;
    // An aborted load never happened, or is restarted at once; either way it is not the page's answer.
    if (ABORTED.includes(d.error ?? "")) {
      if (navigation?.done === undefined) navigation = undefined;
    } else {
      navigation = { url: d.url, done: { state: "failed", url: d.url, error: d.error ?? "unknown error" } };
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
  nav.onCompleted.addListener(onDone);
  // A move within the document, by a #fragment or `history.pushState`, loads nothing.
  nav.onReferenceFragmentUpdated.addListener(onDone);
  nav.onHistoryStateUpdated.addListener(onDone);
  nav.onErrorOccurred.addListener(onError);
  browser.tabs.onRemoved.addListener(onRemoved);

  const stop = () => {
    stopOpened();
    nav.onBeforeNavigate.removeListener(onStart);
    nav.onCommitted.removeListener(onCommitted);
    nav.onCompleted.removeListener(onDone);
    nav.onReferenceFragmentUpdated.removeListener(onDone);
    nav.onHistoryStateUpdated.removeListener(onDone);
    nav.onErrorOccurred.removeListener(onError);
    browser.tabs.onRemoved.removeListener(onRemoved);
  };

  /** Resolves when `wake` is called or `ms` pass, whichever is first. */
  const until = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  return {
    async settle() {
      try {
        // A navigation or a new tab may start a moment after the action.
        const startBy = Date.now() + ACTION_START_MS;
        while (navigation === undefined && Date.now() < startBy) await until(startBy - Date.now());
        if (navigation !== undefined) {
          const loadBy = Date.now() + ACTION_LOAD_WAIT_MS;
          while (navigation !== undefined && navigation.done === undefined && Date.now() < loadBy) {
            if (!(await tabExists(tabId))) break;
            await until(loadBy - Date.now());
          }
        }
        const current = navigation as { url: string; done?: Navigation } | undefined;
        return {
          ...(current ? { navigation: current.done ?? { state: "loading", url: current.url } } : {}),
          opened: [...opened],
        };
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
