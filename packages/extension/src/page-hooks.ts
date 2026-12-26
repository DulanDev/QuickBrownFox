/**
 * The background's side of the page hooks (see `page-hooks/frame.ts`): it
 * registers the content script while it is needed, tells each frame its role
 * and what each hook needs to know there, and passes the events frames report
 * to the hook that listens for them.
 *
 * The content script runs only while some Session has agent tabs: with none,
 * the user's pages are not touched at all. In a user tab it leaves the page alone.
 *
 * A hook plugs in with `provide` (its state for a frame, such as a queued
 * dialog answer) and `listen` (its events). Only frames in agent tabs get
 * state, and only their events reach a hook.
 */
import { siteOf } from "./policy.ts";
import { HOOKS_MESSAGE, isHooksMessage, type FrameState, type HooksUpdate } from "./page-hooks/messages.ts";

/** What the policy lets the Session that owns a tab do in one of its frames, as `AgentTabs.frameAccess` gives it. */
export interface FrameAccess {
  /** The Session whose agent tab it is. */
  session: string;
  /** The agent may read the frame's content: its Site has Read consent. */
  read: boolean;
  /** The agent may act in the frame: its Site, and the page's, have Interact consent. */
  interact: boolean;
  /** The frame's Site, if it has one. */
  site?: string;
}

/** A frame in an agent tab, as a hook sees it. */
export interface HookedFrame {
  tabId: number;
  frameId: number;
  url: string;
  access: FrameAccess;
}

/** Finds what the policy lets the agent do in a frame: undefined if its tab is no live Session's agent tab. */
export type AccessOf = (tabId: number, frameId: number, url: string) => Promise<FrameAccess | undefined>;

/** The content script, as the build names it. */
const SCRIPT = { file: "/page-hooks.js" };

export class PageHooks {
  private registration: Promise<browser.contentScripts.RegisteredContentScript> | undefined;
  /** Tabs with frames that said hello: those an update may need to reach. */
  private readonly hookedTabs = new Set<number>();
  private readonly providers = new Map<string, (frame: HookedFrame) => unknown>();
  private readonly listeners = new Map<string, (frame: HookedFrame, event: unknown) => void>();
  /** How many calls that need the hooks are running: `deactivate` waits for none. */
  private inUse = 0;
  /** Events being handled: `settled` waits for them. */
  private readonly handling = new Set<Promise<void>>();

  constructor(private readonly accessOf: AccessOf) {
    browser.runtime.onMessage.addListener((message: unknown, sender: browser.runtime.MessageSender) => {
      // Only our own content scripts, in a tab: pages can't send runtime messages, and other extensions arrive elsewhere.
      if (!isHooksMessage(message) || sender.id !== browser.runtime.id || sender.tab?.id === undefined) return undefined;
      const frame = { tabId: sender.tab.id, frameId: sender.frameId ?? 0, url: sender.url ?? "" };
      if (message.kind === "hello") {
        this.hookedTabs.add(frame.tabId);
        return this.stateOf(frame);
      }
      if (message.kind === "event") this.handle(frame, message.hook, message.event);
      return undefined;
    });
    browser.tabs.onRemoved.addListener((tabId) => this.hookedTabs.delete(tabId));
    // A tab that joins or leaves an agent tab group changes role.
    browser.tabs.onUpdated.addListener((tabId, change) => {
      if ((change as { groupId?: number }).groupId !== undefined) void this.refresh(tabId);
    });
  }

  /** Registers the content script, if it isn't: pages that start loading once this settles get the hooks. */
  async activate(): Promise<void> {
    this.registration ??= browser.contentScripts.register({
      matches: ["http://*/*", "https://*/*"],
      js: [SCRIPT],
      runAt: "document_start",
      allFrames: true,
      matchAboutBlank: true,
    });
    try {
      await this.registration;
    } catch (error) {
      this.registration = undefined;
      throw error;
    }
  }

  /**
   * Runs `call` with the content script registered, and kept so until it ends:
   * a Session's first goto has no agent tab yet while its page starts loading.
   */
  async using<T>(call: () => Promise<T>): Promise<T> {
    this.inUse++;
    try {
      await this.activate();
      return await call();
    } finally {
      this.inUse--;
    }
  }

  /**
   * Unregisters the content script: no Session has agent tabs. Frames that
   * have it already are told they are the user's. Not while a call is `using` it.
   */
  async deactivate(): Promise<void> {
    if (this.inUse > 0) return;
    const registration = this.registration;
    this.registration = undefined;
    await (await registration?.catch(() => undefined))?.unregister();
    await this.refresh();
  }

  /** Sets how a hook finds its state for a frame in an agent tab. */
  provide(hook: string, provider: (frame: HookedFrame) => unknown): void {
    this.providers.set(hook, provider);
  }

  /** Sets the listener for a hook's events from frames in agent tabs. */
  listen(hook: string, listener: (frame: HookedFrame, event: unknown) => void): void {
    this.listeners.set(hook, listener);
  }

  /** Tells the frames of one tab, or of every hooked tab, their role and the hooks' state afresh. */
  async refresh(tabId?: number): Promise<void> {
    const tabIds = tabId === undefined ? [...this.hookedTabs] : this.hookedTabs.has(tabId) ? [tabId] : [];
    await Promise.all(
      tabIds.map(async (id) => {
        const frames = (await browser.webNavigation.getAllFrames({ tabId: id }).catch(() => undefined)) ?? [];
        await Promise.all(
          frames.map(async ({ frameId, url }) => {
            const update: HooksUpdate = { type: HOOKS_MESSAGE, kind: "update", ...(await this.stateOf({ tabId: id, frameId, url })) };
            // A frame without the content script, such as one loaded before it was registered, has no one to tell.
            await browser.tabs.sendMessage(id, update, { frameId }).catch(() => {});
          }),
        );
      }),
    );
  }

  /**
   * The tab became an agent tab with its page already open: tells its frames.
   * A page that loaded while the content script was not registered gets it
   * now; what the page did before that goes unseen.
   */
  async adopt(tabId: number): Promise<void> {
    await Promise.all([this.refresh(tabId), this.inject(tabId)]);
  }

  /** Runs the content script in the tab's frames: it does nothing in those that have it. Only in the pages it is registered for. */
  private async inject(tabId: number): Promise<void> {
    const { url } = await browser.tabs.get(tabId);
    if (url === undefined || siteOf(url) === undefined) return;
    await browser.tabs.executeScript(tabId, { ...SCRIPT, runAt: "document_start", allFrames: true, matchAboutBlank: true });
  }

  /** Resolves once the events that have arrived are handled. */
  async settled(): Promise<void> {
    await Promise.all([...this.handling]);
  }

  private async stateOf(frame: { tabId: number; frameId: number; url: string }): Promise<FrameState> {
    const access = await this.accessOf(frame.tabId, frame.frameId, frame.url);
    if (access === undefined) return { role: "user", hooks: {} };
    const hooks: Record<string, unknown> = {};
    for (const [hook, provider] of this.providers) {
      const state = provider({ ...frame, access });
      if (state !== undefined) hooks[hook] = state;
    }
    return { role: "agent", hooks };
  }

  private handle(frame: { tabId: number; frameId: number; url: string }, hook: string, event: unknown): void {
    const listener = this.listeners.get(hook);
    if (listener === undefined) return;
    const handled = (async () => {
      const access = await this.accessOf(frame.tabId, frame.frameId, frame.url);
      // A frame whose tab is no agent tab (any more) reports nothing to an agent.
      if (access !== undefined) listener({ ...frame, access }, event);
    })().catch((error: unknown) => console.warn("QuickBrownFox could not handle a page event", error));
    this.handling.add(handled);
    void handled.finally(() => this.handling.delete(handled));
  }
}
