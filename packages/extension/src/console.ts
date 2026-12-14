/**
 * Console capture: the background's side of the console hook (see
 * `page-hooks/console.ts`). It keeps each agent tab's messages, for its
 * current page, in a `ConsoleLog`, and answers `page.console`.
 *
 * Capture runs in agent tabs only, from the start of each page they load:
 * the page hooks never record in the user's own tabs. A page that loaded
 * without the hooks, such as one that is not http(s), has no messages.
 */
import {
  CONSOLE_LEVELS,
  ErrorCodes,
  MAX_CONSOLE_PER_TAB,
  MAX_CONSOLE_SOURCE_CHARS,
  MAX_CONSOLE_TEXT_CHARS,
  RpcError,
  type ConsoleParams,
  type ConsoleResult,
} from "@quickbrownfox/protocol";
import { ConsoleLog } from "./console-log.ts";
import type { HookedFrame, PageHooks } from "./page-hooks.ts";
import { CONSOLE_HOOK, CONSOLE_QUERY, type ConsoleEvent, type FrameEntry } from "./page-hooks/console.ts";
import { cut } from "./page-hooks/console-format.ts";

export class ConsoleCapture {
  private readonly logs = new Map<number, ConsoleLog>();

  constructor(private readonly hooks: PageHooks) {
    hooks.listen(CONSOLE_HOOK, (frame, event) => this.record(frame, event));
    browser.tabs.onRemoved.addListener((tabId) => this.logs.delete(tabId));
  }

  /**
   * `page.console`: the tab's messages, or empty its log. The caller has checked
   * the tab is an agent tab whose page the Session may read; `mayReadFrame`
   * says whether it may read a frame at a URL.
   */
  async console({ errors, clear }: ConsoleParams, tab: browser.tabs.Tab, mayReadFrame: (url: string) => Promise<boolean>): Promise<ConsoleResult> {
    if ((errors !== undefined && typeof errors !== "boolean") || (clear !== undefined && typeof clear !== "boolean") || (errors && clear)) {
      throw new RpcError(ErrorCodes.refused, "console takes errors or clear: true, not both.");
    }
    const tabId = tab.id!;
    // The page the tab shows now, with what its top frame has queued: no frame answers on a page without the hooks.
    const answer = await browser.tabs.sendMessage(tabId, { type: CONSOLE_QUERY }, { frameId: 0 }).catch(() => undefined);
    const batch = consoleEvent(answer);
    await this.hooks.settled();
    let log = this.logs.get(tabId);
    if (batch !== undefined) {
      log = this.logOf(tabId);
      log.add(0, tab.url ?? "", batch);
    }
    log?.showing(batch?.document);
    if (clear) return { kind: "cleared", cleared: log?.clear() ?? 0 };
    if (log === undefined) return { kind: "list", entries: [], matched: 0, dropped: 0, hidden: 0 };
    const readable = new Set<string>();
    for (const url of log.frameUrls()) if (await mayReadFrame(url)) readable.add(url);
    return log.list({ errors: errors === true }, (url) => readable.has(url));
  }

  /** No Session is left: no agent will ask for these messages. */
  forgetAll(): void {
    this.logs.clear();
  }

  private logOf(tabId: number): ConsoleLog {
    let log = this.logs.get(tabId);
    if (log === undefined) this.logs.set(tabId, (log = new ConsoleLog()));
    return log;
  }

  private record(frame: HookedFrame, event: unknown): void {
    const batch = consoleEvent(event);
    if (batch === undefined) return;
    this.logOf(frame.tabId).add(frame.frameId, frame.url, batch);
  }
}

/** A well-formed batch, its texts cut, or undefined. */
function consoleEvent(event: unknown): ConsoleEvent | undefined {
  const e = event as Partial<ConsoleEvent> | null;
  if (typeof e !== "object" || e === null || typeof e.document !== "string" || !Array.isArray(e.entries)) return undefined;
  const entries: FrameEntry[] = [];
  for (const item of e.entries.slice(-MAX_CONSOLE_PER_TAB) as Partial<FrameEntry>[]) {
    if (typeof item !== "object" || item === null) continue;
    const { level, text, source, at } = item;
    if (!CONSOLE_LEVELS.includes(level!) || typeof text !== "string" || typeof at !== "number") continue;
    entries.push({
      level: level!,
      text: cut(text, MAX_CONSOLE_TEXT_CHARS),
      ...(typeof source === "string" ? { source: cut(source, MAX_CONSOLE_SOURCE_CHARS) } : {}),
      at,
    });
  }
  const dropped = typeof e.dropped === "number" && Number.isInteger(e.dropped) && e.dropped >= 0 ? e.dropped : 0;
  return { document: e.document, entries, dropped: dropped + Math.max(0, e.entries.length - MAX_CONSOLE_PER_TAB) };
}
