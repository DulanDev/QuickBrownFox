/**
 * What an action's page asked to open in a new tab or window, when Firefox's
 * popup blocker stopped it (see `page-hooks/popups.ts`).
 *
 * A user's click lets a page open one window. Firefox gives an extension no
 * way to pass that on for a synthetic one, so `PopupWatch` stands in for it:
 * the first window that the page asks for because of an agent's action may be
 * opened by the extension instead. Everything else stays blocked.
 */
import { RpcError, type BlockedPopup } from "@quickbrownfox/protocol";
import { effectiveUrl, type FrameFacts } from "./frames.ts";
import type { HookedFrame } from "./page-hooks.ts";
import type { PopupEvent } from "./page-hooks/popups.ts";
import { siteOf } from "./policy.ts";
import type { OpenedTab } from "./side-effects.ts";

/** What became of a window the page asked for. */
export type PopupOutcome = { opened: OpenedTab } | { blocked: BlockedPopup };

/** A blocked window that a tab can stand in for, and the frame that asked for it. */
export interface Replaceable extends PopupEvent {
  url: string;
  frame: HookedFrame;
}

/** How long after a user's click Firefox lets the page open its window, as when it asks its server first. */
const ACTIVATION_MS = 5_000;

/**
 * The windows the page in one tab asks for because of an agent's action: from
 * when the action is done until ACTIVATION_MS later, or the tab's next action.
 */
export class PopupWatch {
  /** The frame the action is in, once it is known. */
  private actedFrame: number | undefined;
  /** What arrived while the action was still under way: it counts only if the action succeeds. Undefined once it has. */
  private held: { frame: HookedFrame; popup: PopupEvent }[] | undefined = [];
  /** Frames that loaded a new page since the action: that page was not acted on. */
  private readonly left = new Set<number>();
  private outcomes: Promise<PopupOutcome | undefined>[] = [];
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * `mayOpen` is whether a user's action of this kind lets the page open a
   * window: a click does, hovering does not. `open` opens a tab in its place.
   */
  constructor(
    private readonly tabId: number,
    private mayOpen: boolean,
    private readonly open: (popup: Replaceable) => Promise<PopupOutcome>,
  ) {
    browser.webNavigation.onCommitted.addListener(this.onCommitted);
  }

  /** The action is about to be tried in this frame. */
  actsIn(frameId: number): void {
    this.actedFrame = frameId;
    this.held = [];
    this.left.clear();
  }

  /** The action is done: what the page asked for meanwhile, and asks for from now on, is its doing. */
  acted(): void {
    const held = this.held ?? [];
    this.held = undefined;
    for (const { frame, popup } of held) this.take(frame, popup);
    this.timer = setTimeout(() => this.stop(), ACTIVATION_MS);
  }

  /** Takes a blocked window that a frame of the tab reports. */
  add(frame: HookedFrame, popup: PopupEvent): void {
    if (this.stopped || this.actedFrame === undefined || this.left.has(frame.frameId) || this.left.has(0)) return;
    if (this.held !== undefined) this.held.push({ frame, popup });
    else this.take(frame, popup);
  }

  /** What became of every window reported since the last call. */
  async newOutcomes(): Promise<PopupOutcome[]> {
    return (await Promise.all(this.outcomes.splice(0))).filter((o) => o !== undefined);
  }

  /** Takes no more windows. Those already taken still have their outcomes. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    browser.webNavigation.onCommitted.removeListener(this.onCommitted);
  }

  private readonly onCommitted = ({ tabId, frameId }: { tabId: number; frameId: number }) => {
    if (tabId === this.tabId) this.left.add(frameId);
  };

  private take(frame: HookedFrame, popup: PopupEvent): void {
    // The action itself is done: a window that fails to open must not make it fail, or the agent would do it again.
    this.outcomes.push(
      this.outcome(frame, popup).catch((error: unknown) => ({
        blocked: { refused: error instanceof RpcError ? error.message : `the new tab could not be opened (${String(error)}).` },
      })),
    );
  }

  private async outcome(frame: HookedFrame, popup: PopupEvent): Promise<PopupOutcome | undefined> {
    if (!(await this.reaches(frame.frameId))) return undefined;
    const { url } = popup;
    if (popup.replaceable && url !== undefined && this.mayOpen) {
      // One window for one action, as for one click.
      this.mayOpen = false;
      return this.open({ ...popup, url, frame });
    }
    return { blocked: { ...(url !== undefined ? { url } : {}) } };
  }

  /**
   * Whether the action counts for the frame, as a click does: for the frame it
   * is in, each one around it, and those of its own origin inside it. Never for another site's ad.
   */
  private async reaches(frameId: number): Promise<boolean> {
    const acted = this.actedFrame!;
    if (frameId === acted) return true;
    const list = (await browser.webNavigation.getAllFrames({ tabId: this.tabId }).catch(() => undefined)) ?? [];
    const frames = new Map(list.map((f) => [f.frameId, { url: f.url, parentFrameId: f.parentFrameId }]));
    if (isAround(frames, frameId, acted)) return true;
    const [own, inner] = [effectiveUrl(frames, acted), effectiveUrl(frames, frameId)];
    return isAround(frames, acted, frameId) && own !== undefined && inner !== undefined && isOwnOrigin(own, inner);
  }
}

/** Whether the frame `inner` sits inside the frame `outer`, at any depth. */
function isAround(frames: Map<number, FrameFacts>, outer: number, inner: number): boolean {
  for (let at = frames.get(inner)?.parentFrameId; at !== undefined && at !== -1; at = frames.get(at)?.parentFrameId) if (at === outer) return true;
  return false;
}

export function isPopupEvent(event: unknown): event is PopupEvent {
  const e = event as Partial<PopupEvent> | null;
  return (
    typeof e === "object" &&
    e !== null &&
    typeof e.name === "string" &&
    typeof e.replaceable === "boolean" &&
    (e.url === undefined || typeof e.url === "string") &&
    (e.referrerPolicy === undefined || typeof e.referrerPolicy === "string")
  );
}

/** Whether a load the extension starts itself looks as the page's own would: only to the page's own origin. */
export function isOwnOrigin(from: string, to: string): boolean {
  return new URL(from).origin === new URL(to).origin;
}

/**
 * Loads `to` in a new, blank tab as a link on the page at `from` would.
 * Firefox takes a load that the extension starts for the target's own, and
 * sends its `SameSite=Strict` cookies: a hostile page could use an agent's
 * click to act as the user on another site. So only the page's own origin is
 * loaded that way. For the rest, the blank page, which is of no origin, starts the load.
 */
export async function loadAsLink(tabId: number, from: string, to: string): Promise<void> {
  if (isOwnOrigin(from, to)) {
    await browser.tabs.update(tabId, { url: to });
    return;
  }
  const url = JSON.stringify(to);
  const site = siteOf(from);
  const code =
    site !== undefined && site === siteOf(to)
      ? // Another host of the page's Site gets the Strict cookies, as from any page there, but is told the load is cross-site.
        `location.href = ${url};`
      : // The blank page's own link, unlike `location`, carries nothing of the extension.
        `{ const link = document.createElement("a"); link.href = ${url}; document.documentElement.append(link); link.click(); }`;
  await browser.tabs.executeScript(tabId, { code: `if (location.href === "about:blank") ${code}`, matchAboutBlank: true, runAt: "document_start" });
}

/**
 * Closes the new tab again if what it loads turns out to be a download, as
 * Firefox does with a tab that a link opened: it would stay blank.
 */
export function closeIfDownload(tabId: number): void {
  const nav = browser.webNavigation;
  type NavDetails = { tabId: number; frameId: number; url: string };
  const loads = (d: NavDetails) => d.tabId === tabId && d.frameId === 0 && d.url !== "about:blank";
  const onCommitted = (d: NavDetails) => {
    if (loads(d)) stop();
  };
  // A download completes without ever taking the place of the blank page.
  const onCompleted = async (d: NavDetails) => {
    if (!loads(d)) return;
    stop();
    const tab = await browser.tabs.get(tabId).catch(() => undefined);
    if (tab?.url === "about:blank") await browser.tabs.remove(tabId);
  };
  const onRemoved = (removed: number) => {
    if (removed === tabId) stop();
  };
  function stop() {
    nav.onCommitted.removeListener(onCommitted);
    nav.onCompleted.removeListener(onCompleted);
    browser.tabs.onRemoved.removeListener(onRemoved);
  }
  nav.onCommitted.addListener(onCommitted);
  nav.onCompleted.addListener(onCompleted);
  browser.tabs.onRemoved.addListener(onRemoved);
}
