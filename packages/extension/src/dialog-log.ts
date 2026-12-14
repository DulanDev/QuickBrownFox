/**
 * The dialogs pages opened in agent tabs, kept per tab so that a step can
 * report the ones it set off: it takes a `mark` before it acts, and asks for
 * the tab's dialogs `since` that mark after. Makes no WebExtension calls.
 */
import type { DialogReport } from "@quickbrownfox/protocol";

/** How many of a tab's newest dialogs the log keeps: a page that opens dialogs in a loop can't grow it. */
const MAX_PER_TAB = 20;

export class DialogLog {
  private seq = 0;
  private readonly tabs = new Map<number, { seq: number; report: DialogReport }[]>();

  constructor(private readonly maxPerTab = MAX_PER_TAB) {}

  /** A point in the log: `since` gives what was added after it. */
  mark(): number {
    return this.seq;
  }

  add(tabId: number, report: DialogReport): void {
    const entries = this.tabs.get(tabId) ?? [];
    entries.push({ seq: ++this.seq, report });
    if (entries.length > this.maxPerTab) entries.splice(0, entries.length - this.maxPerTab);
    this.tabs.set(tabId, entries);
  }

  /** The tab's dialogs added after `mark`, oldest first. */
  since(tabId: number, mark: number): DialogReport[] {
    return (this.tabs.get(tabId) ?? []).filter((e) => e.seq > mark).map((e) => e.report);
  }

  /** The tab is closed. */
  forget(tabId: number): void {
    this.tabs.delete(tabId);
  }
}
