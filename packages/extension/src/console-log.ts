/**
 * One agent tab's console messages, for its current page: the pure part of
 * console capture (see `console.ts`), with no WebExtension calls.
 *
 * Each batch from the top frame names its document. A document not seen before,
 * in a batch or as the top frame says it is showing, means the tab loaded a new
 * page: the messages of the page before go, and any that arrive late from it
 * are dropped. Messages are kept in the order they were logged, whatever order
 * their batches arrive in.
 */
import { MAX_CONSOLE_LISTED, MAX_CONSOLE_PER_TAB, type ConsoleEntry, type ConsoleResult } from "@quickbrownfox/protocol";
import type { ConsoleEvent, FrameEntry } from "./page-hooks/console.ts";

interface Stored extends FrameEntry {
  /** The frame's id, 0 for the top frame, and its URL: a frame from another Site needs its own Read consent. */
  frameId: number;
  frameUrl: string;
}

/** How many past documents a log remembers, to drop their late messages. */
const MAX_RETIRED = 20;

export class ConsoleLog {
  private entries: Stored[] = [];
  private dropped = 0;
  /** The top frame's current document, once it has reported. */
  private current: string | undefined;
  private readonly retired: string[] = [];

  constructor(private readonly max = MAX_CONSOLE_PER_TAB) {}

  /** A batch of messages from a frame of the tab. */
  add(frameId: number, frameUrl: string, event: ConsoleEvent): void {
    if (frameId === 0 && event.document !== this.current) {
      if (this.retired.includes(event.document)) return;
      this.showing(event.document);
    }
    for (const entry of event.entries) this.insert({ ...entry, frameId, frameUrl });
    this.dropped += event.dropped;
    const over = this.entries.length - this.max;
    if (over > 0) {
      this.entries.splice(0, over);
      this.dropped += over;
    }
  }

  /**
   * The top frame's document now, as the frame says, or undefined for a page
   * the hooks don't run in. Another page than the one logged: its messages go,
   * and any that arrive late from it are dropped.
   */
  showing(document: string | undefined): void {
    if (document === this.current) return;
    const before = this.current;
    this.current = document;
    // With no page known yet, a frame's messages may have come first: they are this page's.
    if (before === undefined) return;
    this.retired.push(before);
    if (this.retired.length > MAX_RETIRED) this.retired.shift();
    this.entries = [];
    this.dropped = 0;
  }

  /** Empties the log, the page staying the same; says how many messages went. */
  clear(): number {
    const cleared = this.entries.length;
    this.entries = [];
    this.dropped = 0;
    return cleared;
  }

  /** The URLs of the frames, but the top one, that logged messages kept now. */
  frameUrls(): string[] {
    return [...new Set(this.entries.filter((e) => e.frameId !== 0).map((e) => e.frameUrl))];
  }

  /**
   * The newest messages that match, at most MAX_CONSOLE_LISTED, oldest first.
   * A frame's messages show only if `mayReadFrame` says so of its URL; the rest are counted.
   */
  list({ errors }: { errors?: boolean }, mayReadFrame: (url: string) => boolean): Extract<ConsoleResult, { kind: "list" }> {
    let hidden = 0;
    const matching: ConsoleEntry[] = [];
    for (const e of this.entries) {
      if (errors && e.level !== "error") continue;
      if (e.frameId !== 0 && !mayReadFrame(e.frameUrl)) {
        hidden++;
        continue;
      }
      matching.push({ level: e.level, text: e.text, ...(e.source !== undefined ? { source: e.source } : {}) });
    }
    return { kind: "list", entries: matching.slice(-MAX_CONSOLE_LISTED), matched: matching.length, dropped: this.dropped, hidden };
  }

  /** Keeps the entries in the order they were logged; one logged at the same time as another goes after it. */
  private insert(entry: Stored): void {
    let i = this.entries.length;
    while (i > 0 && this.entries[i - 1]!.at > entry.at) i--;
    this.entries.splice(i, 0, entry);
  }
}
