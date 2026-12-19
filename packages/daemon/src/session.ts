/**
 * A Session: one connection from an App. It has its own current tab, and
 * the extension keeps its agent tab group.
 */
import type { SessionRef } from "@quickbrownfox/protocol";
import { randomBytes } from "node:crypto";

export class Session {
  readonly ref: SessionRef;
  /** The tab the Session's commands act on, once it has one. */
  currentTab: number | undefined;
  /** The App disconnected: a call still running starts no more steps. */
  ended = false;
  /**
   * For each tab, the documents its latest Snapshot came from: the top frame's,
   * and each shown frame's by its prefix (`f1`). The Session's Refs belong to them.
   */
  private readonly snapshotDocuments = new Map<number, { top: string; frames: Record<string, string> }>();

  constructor(app: string) {
    this.ref = { id: `s-${randomBytes(8).toString("hex")}`, app };
  }

  /** The current tab, or an error telling the agent to open one. */
  requireTab(): number {
    if (this.currentTab === undefined) throw new Error("this Session has no tab yet. Run `goto <url>` first.");
    return this.currentTab;
  }

  /** The Session took a Snapshot of the tab, in these documents. */
  tookSnapshot(tabId: number, document: string, frames: Record<string, string> = {}): void {
    this.snapshotDocuments.set(tabId, { top: document, frames });
  }

  /**
   * The Session got Refs from these documents without a full Snapshot: from
   * a scoped Snapshot, `find`, or an ambiguous target's list. They join the
   * Refs it has from the same top document; from another, they replace them.
   */
  gotRefs(tabId: number, document: string, frames: Record<string, string>): void {
    const known = this.snapshotDocuments.get(tabId);
    const kept = known?.top === document ? known.frames : {};
    this.snapshotDocuments.set(tabId, { top: document, frames: { ...kept, ...frames } });
  }

  /** The tab is closed: its Refs are gone. */
  forgetTab(tabId: number): void {
    this.snapshotDocuments.delete(tabId);
  }

  /**
   * The document of the Session's latest Snapshot of the tab, if it took one:
   * the top frame's, or with `frame` (`f1`), that frame's, if the Snapshot showed it.
   */
  snapshotDocument(tabId: number, frame?: string): string | undefined {
    const documents = this.snapshotDocuments.get(tabId);
    if (frame === undefined) return documents?.top;
    return Object.hasOwn(documents?.frames ?? {}, frame) ? documents!.frames[frame] : undefined;
  }
}
